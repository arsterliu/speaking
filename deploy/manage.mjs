import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { Failure, need, unpack } from './archive.mjs';
import { docker, hex, init, load, preflight, probe, save, space } from './operator.mjs';
import { dailyBackup, renderTimer } from './schedule.mjs';

const latest='speaking-test-app:latest';
const upDB=['up','-d','--no-recreate','--wait','--wait-timeout','120','db'];
export class Deployment {
  constructor(here=import.meta.dirname){
    this.here=here;
    this.dir=join(here,'.state');
    this.release=join(this.dir,'release.json');
    this.state=load(this.release);
    this.image=this.state.current?.image||latest;
  }
  persist(next=this.state){
    save(this.release,next);
    this.state=next;
  }
  docker(args,opts){return docker(this.here,this.image,args,opts);}
  compose(args,opts){
    return this.docker(['compose','-p','speaking-test','--env-file','.env','-f','compose.yaml',...args],opts);
  }
  job(args,{interactive=false,env={}}={}){
    return this.compose(['run','--rm','--no-deps',...interactive?[]:['-T'],
      ...Object.keys(env).flatMap(k=>['-e',k]),'app','npm','run',...args],{interactive,env});
  }
  sql(query){
    return this.compose(['exec','-T','db','psql','-XAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','speaking','-c',query]);
  }
  version(){return Number(this.sql('SELECT max(version) FROM speaking.schema_migrations'));}
  check(fresh=false){return preflight(this,fresh);}
  build(root){
    const files=readdirSync(join(root,'db/migrations')).filter(n=>n.endsWith('.sql')).sort();
    need(files.length&&files.every((n,i)=>Number(n.slice(0,3))===i+1),'迁移文件不连续。');
    this.image='speaking-test-app:'+hex(10);
    console.log('构建独立应用镜像，检查新版本存储连接。');
    this.compose(['build','app'],{context:root});
    if(this.provider==='cos') this.job(['cos:check']);
    space(this.disk);
    return {image:this.image,schema:files.length};
  }
  async health(){
    for(let i=0;i<20;i++){
      if(await probe(this))return;
      await wait(1000);
    }
    throw new Failure('HTTPS 就绪检查未通过，请核对证书、访问地址和代理日志。');
  }
  stop(){this.compose(['stop','proxy','app']);}
  async start(release){
    this.image=release.image;
    need(this.version()===release.schema,'数据库版本与应用不匹配，拒绝启动。');
    this.job(['ops:check']);
    // Caddy shares the app network namespace. Release it before replacing app.
    this.compose(['rm','--stop','--force','proxy']);
    this.compose(['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','--wait','--wait-timeout','120','app']);
    this.compose(['up','-d','--no-recreate','--no-build','proxy']);
    await this.health();
    this.docker(['image','tag',this.image,latest]);
  }
  async install(admin){
    need(!this.state.current,'已有安装记录，请使用 upgrade。');
    await this.check(!this.state.installing);
    if(!this.state.installing) need(!this.docker(['volume','ls','-q','--filter','label=com.docker.compose.project=speaking-test']),
      '已有项目卷，请核实旧环境，禁止按空库安装。');
    this.persist({installing:true});
    const release=this.build(join(this.here,'..'));
    this.compose(upDB);
    this.job(['db:migrate']);
    if(this.sql('SELECT count(*) FROM speaking.platform_initialization')==='0')
      this.job(['db:bootstrap','--',admin],{interactive:true});
    try {await this.start(release);} catch(error){this.stop();throw error;}
    this.persist({current:release});
    console.log('安装完成。');
  }
  backupSpace(){
    const size=Number(this.sql("SELECT pg_database_size(current_database()) + "+
      "(SELECT COALESCE(sum(bytes),0) FROM speaking.course_art_assets WHERE resource_id IS NULL) + "+
      "COALESCE(sum(byte_length),0) FROM speaking.course_resources WHERE state='ready'"));
    space(this.disk,size);
  }
  backup(old){
    this.image=old.image;
    this.backupSpace();
    const path='backups/upgrade-'+Date.now()+'-'+hex(4);
    console.log('生成并校验升级前备份。');
    const output=this.job(['resources','--','backup',path,'--confirm-stopped']);
    const hash=output.match(/SPEAKING_BUNDLE_SHA256=([a-f0-9]{64})\b/)?.[1];
    need(hash,'未取得有效备份摘要。');
    this.job(['resources','--','verify',path],{env:{SPEAKING_BUNDLE_SHA256:hash}});
    appendFileSync(join(this.dir,'backups.log'),path+' '+hash+'\n',{mode:0o600});
    console.log('已核验',path,hash);
    space(this.disk);
    return path;
  }
  async recover(){
    const old=this.state.current;
    this.stop();
    need(this.version()===old.schema,'数据库结构已变化，保留停机状态。请修复后执行 resume 或隔离恢复。');
    await this.start(old);
    const {pending,...state}=this.state;
    this.persist(state);
    console.log('已恢复上一个正常版本，未回写数据库。');
  }
  async resume(){
    const {pending,current}=this.state;
    need(pending?.backup && this.version()===pending.target.schema,'没有已备份且匹配当前结构的目标版本。');
    try {await this.start(pending.target);} catch(error){this.stop();throw error;}
    this.persist({current:pending.target,previous:current});
  }
  async switchTo(target,migrate){
    const old=this.state.current;
    need(target.schema>=old.schema && this.version()===old.schema,'请先核对数据库和目标版本。');
    for(const release of [old,target]) this.docker(['image','inspect',release.image,'--format','{{.Id}}']);
    this.backupSpace();
    this.persist({...this.state,pending:{target}});
    try {
      this.stop();
      this.state.pending.backup=this.backup(old);
      this.persist();
      this.image=target.image;
      if(migrate)this.job(['db:migrate']);
      await this.start(target);
      this.persist({current:target,previous:old});
    } catch(error){
      console.error('切换失败，检查能否安全恢复。');
      await this.recover();
      throw error;
    }
    console.log('切换完成，保留旧镜像和升级前备份。');
  }
  async operate([cmd,...args]){
    const valid={init:1,upgrade:3,check:0,start:0,stop:0,status:0,recover:0,resume:0,rollback:0,backup:0,timer:0};
    need(cmd==='install' ? !args.length || (args.length===2&&args[0]==='--admin') :
      Object.hasOwn(valid,cmd)&&valid[cmd]===args.length && (cmd!=='upgrade'||args[1]==='--sha256'),
      '命令参数不正确，请参阅 doc/DEPLOYMENT.md。');
    if(cmd==='init')return init(this.here,args[0]);
    if(cmd==='timer')return renderTimer(this);
    if(cmd==='install')return this.install(args[1]||'platform_admin');
    if(cmd==='check')return this.check(!this.state.current&&!this.state.installing);
    if(cmd==='status'){
      console.log(this.state,load(join(this.dir,'daily.json')),this.compose(['ps','-a']));
      const ids=this.compose(['ps','-q']);
      if(ids)console.log(this.docker(['stats','--no-stream','--format','table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.BlockIO}}',...ids.split(/\s+/)]));
      return;
    }
    need(this.state.current,'没有已完成的安装记录。');
    if(cmd==='stop')return this.stop();
    if(cmd==='backup')return dailyBackup(this);
    await this.check();
    if(cmd==='resume')return this.resume();
    if(cmd==='recover'){
      need(this.state.pending,'没有中断的升级。');
      return this.recover();
    }
    need(!this.state.pending,'上次升级中断，请先执行 recover。');
    if(cmd==='start'){this.compose(upDB);return this.start(this.state.current);}
    if(cmd==='rollback'){
      need(this.state.previous?.schema===this.state.current.schema,'无可直接回滚的同结构版本。');
      return this.switchTo(this.state.previous,false);
    }
    const root=mkdtempSync(join(this.dir,'release-'));
    let target;
    try {
      unpack(resolve(args[0]),args[2],root,this.here);
      target=this.build(root);
    } finally { rmSync(root,{recursive:true,force:true}); }
    return this.switchTo(target,true);
  }
}

async function main(){
  need(process.platform==='linux','请在 Linux 主机执行。');
  process.umask(0o077);
  const dir=join(import.meta.dirname,'.state');
  mkdirSync(dir,{recursive:true,mode:0o700});
  // Linux flock belongs to the open file description retained by this process.
  const fd=openSync(join(dir,'lock'),'a',0o600);
  try {
    need(spawnSync('flock',['-n','3'],{stdio:['ignore','ignore','ignore',fd]}).status===0,
      '另有部署或备份正在执行，或主机缺少 flock。');
    await new Deployment().operate(process.argv.slice(2));
  } finally { closeSync(fd); }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{
    console.error(error instanceof Failure?error.message:'操作未完成，请检查文件、Docker、证书、归档和主机权限。');
    process.exitCode=1;
  });
}
