import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileSync, writeFileSync, mkdirSync, rmSync, mkdtempSync, cpSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gzipSync, gunzipSync } from 'node:zlib';
import { Deployment } from '../deploy/manage.mjs';
import { origin, init, validate, load, read } from '../deploy/operator.mjs';
import { entries, unpack, digest, infrastructure } from '../deploy/archive.mjs';
import { backupConfig, dailyBackup, renderTimer } from '../deploy/schedule.mjs';

const old={image:'old',schema:35}, next={image:'new',schema:35};
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'speaking-deploy-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const here=join(root,'deploy');
  mkdirSync(join(here,'.state'),{recursive:true});
  for(const file of ['.env.example','deploy/compose.env.example',...infrastructure.map(s=>'deploy/'+s)])
    cpSync(file,join(root,file));
  const d=new Deployment(here);
  d.state={current:old};
  d.image='old';
  d.disk=root;
  d.provider='cos';
  d.calls=[];
  d.schema=35;
  d.check=async()=>{};
  d.health=async()=>{d.calls.push('healthy '+d.image);};
  d.docker=(args,options={})=>{
    const rest=args.includes('compose.yaml')?args.slice(args.indexOf('compose.yaml')+1):args;
    let step=rest[0];
    if(step==='run'){
      assert.ok(rest.includes('--no-deps'));
      step=rest[rest.indexOf('npm')+2];
      if(step==='resources') step=rest[rest.indexOf('--')+1];
      if(step==='verify')assert.equal(options.env.SPEAKING_BUNDLE_SHA256,'a'.repeat(64));
    }
    d.calls.push(step+' '+d.image);
    if(step==='exec'){
      if(rest.at(-1).includes('pg_database_size'))return '1024';
      if(rest.at(-1).includes('platform_initialization'))return '0';
      return String(d.schema);
    }
    if(step==='backup')return 'SPEAKING_BUNDLE_SHA256='+'a'.repeat(64);
    if(step==='db:migrate')d.schema=d.migrateTo??35;
    return '';
  };
  return d;
}

test('初始化生成独立密钥并拒绝覆盖',t=>{
  const d=setup(t);
  init(d.here,'https://example.org');
  const config=read(join(d.here,'.env'));
  assert.equal(new Set([...config.matchAll(/PASSWORD=([a-f0-9]{64})/g)].map(m=>m[1])).size,2);
  assert.match(config,/SPEAKING_APP_URL=https:\/\/example.org/);
  assert.match(read(join(d.here,'.env.app.local')),/SPEAKING_AUTH_SECRET=[a-f0-9]{64}/);
  assert.throws(()=>init(d.here,'https://example.org'));
  assert.equal(config,read(join(d.here,'.env')));
  for(const v of ['http://example.org','https://203.0.113.10','https://user@example.org','https://example.org:8443'])
    assert.throws(()=>origin(v));
});

test('预检拦截缺失配置及常驻服务中的备份凭据',()=>{
  const env={SPEAKING_APP_URL:'https://example.org',SPEAKING_STORAGE_PROVIDER:'cos',
    SPEAKING_AUTH_SECRET:'a'.repeat(64),SPEAKING_LEARNING_RETENTION_DAYS:'30'};
  const services={app:{ports:[{host_ip:'127.0.0.1'}],environment:env},
    db:{environment:{POSTGRES_PASSWORD:'a'.repeat(64),APP_DB_PASSWORD:'b'.repeat(64)}}};
  assert.throws(()=>validate(services),/课程桶/);
  Object.assign(env,{SPEAKING_ASSETS_COS_BUCKET:'assets-123',SPEAKING_ASSETS_COS_SECRET_ID:'test',SPEAKING_ASSETS_COS_SECRET_KEY:'test'});
  assert.equal(validate(services).provider,'cos');
  env.SPEAKING_BACKUP_COS_SECRET_KEY='misplaced';
  assert.throws(()=>validate(services),/常驻/);
});

test('首次探测失败后可重试，管理员只初始化一次',async t=>{
  const d=setup(t);
  d.state={};
  mkdirSync(join(d.here,'../db/migrations'),{recursive:true});
  writeFileSync(join(d.here,'../db/migrations/001_test.sql'),'SELECT 1');
  d.migrateTo=1;
  const job=d.job;
  d.job=()=>{throw Error('cos');};
  await assert.rejects(d.install('platform_admin'),/cos/);
  assert.deepEqual(load(d.release),{installing:true});
  d.job=job;
  await d.install('platform_admin');
  await assert.rejects(d.install('platform_admin'));
  assert.equal(d.calls.filter(v=>v.startsWith('db:bootstrap ')).length,1);
});

test('升级与回滚各自先保存并复核备份',async t=>{
  const d=setup(t);
  await d.switchTo(next,true);
  assert.deepEqual(load(d.release),{current:next,previous:old});
  for(const [a,b] of [['stop old','backup old'],['verify old','db:migrate new'],['ops:check new','healthy new']])
    assert.ok(d.calls.indexOf(a)>=0&&d.calls.indexOf(a)<d.calls.indexOf(b));
  await d.operate(['rollback']);
  assert.deepEqual(load(d.release).current,old);
  assert.ok(d.calls.includes('verify new')&&!d.calls.includes('db:migrate old'));
  assert.equal(read(join(d.dir,'backups.log')).trim().split('\n').length,2);
});

for(const operation of ['verify','db:migrate'])test(operation+' 中断后恢复上一版',async t=>{
  const d=setup(t), job=d.job.bind(d);
  d.job=(args,opts)=>{if(args.includes(operation))throw Error('fault');return job(args,opts);};
  await assert.rejects(d.switchTo(next,true),/fault/);
  assert.ok(d.calls.includes('healthy old'));
  if(operation==='verify')assert.ok(!d.calls.includes('db:migrate new'));
  assert.deepEqual(load(d.release),{current:old});
});

test('容量不足或结构不符不停止旧服务',async t=>{
  const d=setup(t);
  d.backupSpace=()=>{throw Error('space');};
  await assert.rejects(d.switchTo(next,true),/space/);
  d.schema=36;
  await assert.rejects(d.switchTo(next,true),/数据库/);
  assert.ok(!d.calls.includes('stop old')&&!existsSync(d.release));
});

test('HTTPS 失败仅在数据库兼容时自动回滚，升级后支持续跑',async t=>{
  const d=setup(t);
  d.health=async()=>{if(d.image==='new')throw Error('https');};
  await assert.rejects(d.switchTo(next,true),/https/);
  assert.deepEqual(load(d.release),{current:old});
  d.calls=[];
  d.migrateTo=36;
  const target={...next,schema:36};
  await assert.rejects(d.switchTo(target,true),/数据库结构/);
  assert.ok(!d.calls.includes('ops:check old')&&d.calls.includes('stop new'));
  assert.ok(load(d.release).pending.backup);
  d.health=async()=>{};
  await d.operate(['resume']);
  assert.deepEqual(load(d.release).current,target);
  await assert.rejects(d.operate(['rollback']));
});

test('部署包回读与解包，拒绝摘要不符、链接、越界文件和部署层变动',t=>{
  const d=setup(t);
  const file=join(d.dir,'test.tar.gz');
  const result=spawnSync(process.execPath,['scripts/package-deploy.mjs',file],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  const bytes=readFileSync(file), hash=digest(bytes);
  const dest=join(d.dir,'staging');
  assert.throws(()=>unpack(file,'0'.repeat(64),dest,d.here));
  unpack(file,hash,dest,d.here);
  for(const file of ['deploy/manage.mjs','scripts/scheduled-backup.mjs','scripts/cos-probe.mjs','deploy/speaking-backup.timer'])
    assert.ok(existsSync(join(dest,file)));
  for(const file of ['deploy/.env','deploy/.env.app.local','data','deploy/manage.py','.env.local','node_modules'])
    assert.ok(!existsSync(join(dest,file)));
  writeFileSync(join(d.here,'compose.yaml'),'changed');
  assert.throws(()=>unpack(file,hash,dest,d.here),/部署层/);
  for(const [name,kind] of [['speaking/../secret','0'],['speaking/link','2'],['/absolute','0'],['speaking/a\\b','0']]){
    const data=gunzipSync(bytes);
    data.fill(0,0,100).write(name);
    data.write(kind,156);
    data.fill(32,148,156);
    const sum=data.subarray(0,512).reduce((a,b)=>a+b,0);
    data.write(sum.toString(8).padStart(6,'0')+'\0 ',148);
    assert.throws(()=>entries(gzipSync(data)),/无效条目/);
  }
});

test('远程备份缺配置时拒绝静默降级，模板不能注入额外环境变量',()=>{
  assert.throws(()=>backupConfig({SPEAKING_DAILY_MODE:'remote'}),/拒绝降级/);
  assert.throws(()=>backupConfig({SPEAKING_DAILY_MODE:'local',NODE_OPTIONS:'test'}));
  assert.throws(()=>backupConfig({SPEAKING_DAILY_MODE:'local',SPEAKING_DAILY_KEEP:'0'}));
  assert.deepEqual(backupConfig({SPEAKING_DAILY_MODE:'local'}).env,{SPEAKING_DAILY_KEEP:'3'});
});

test('生成定时任务使用绝对路径，在线备份不停止课堂，状态不含凭据',t=>{
  const d=setup(t);
  renderTimer(d,'/opt/speaking/deploy','/opt/node/bin/node');
  assert.match(read(join(d.dir,'speaking-backup.service')),/ExecStart=\/opt\/node\/bin\/node \/opt\/speaking\/deploy\/manage.mjs backup/);
  assert.match(read(join(d.dir,'speaking-backup.timer')),/03:30:00 Asia\/Shanghai/);
  d.backupSpace=()=>{};
  const config=()=>({SPEAKING_DAILY_MODE:'remote',SPEAKING_BACKUP_COS_BUCKET:'test-123',SPEAKING_BACKUP_COS_REGION:'ap-guangzhou',
    SPEAKING_BACKUP_COS_SECRET_ID:'fake',SPEAKING_BACKUP_COS_SECRET_KEY:'private-test-string'});
  const result={uploaded:true,hash:'a'.repeat(64),name:'daily-1700000000000-'+'b'.repeat(36)};
  d.job=(args,{env})=>{
    assert.deepEqual(args,['backup:daily','--','--remote']);
    assert.equal(env.SPEAKING_BACKUP_COS_SECRET_KEY,'private-test-string');
    return 'SCHEDULED_RESULT='+JSON.stringify(result);
  };
  dailyBackup(d,config);
  const status=join(d.dir,'daily.json');
  assert.equal(load(status).state,'ok');
  const summary=join(d.dir,'monitor/daily.json');
  assert.deepEqual(Object.keys(load(summary)).sort(),['lastSuccess','state','updated','uploaded']);
  assert.equal(load(summary).uploaded,true);
  const successful=load(summary).updated;
  assert.ok(!read(status).includes('private-test-string'));
  result.uploaded=false;
  assert.throws(()=>dailyBackup(d,config),/状态不符/);
  assert.equal(load(status).state,'failed');
  assert.equal(load(summary).lastSuccess,successful);
  assert.equal(load(summary).state,'failed');
  assert.equal(read(join(d.dir,'backups.log')).trim().split('\n').length,1);
  assert.ok(!d.calls.some(c=>c.startsWith('stop')));
});
