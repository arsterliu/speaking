import { appendFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { need } from './archive.mjs';
import { privateFile, read, save, load } from './operator.mjs';

export function backupConfig(config) {
  const mode=config.SPEAKING_DAILY_MODE, keep=config.SPEAKING_DAILY_KEEP||'3';
  need(['local','remote'].includes(mode)&&/^(?:[1-9]|[12]\d|30)$/.test(keep),'请核对备份模式与保留份数。');
  const env={SPEAKING_DAILY_KEEP:keep};
  const keys=['BUCKET','REGION','SECRET_ID','SECRET_KEY'].map(field=>'SPEAKING_BACKUP_COS_'+field);
  need(Object.keys(config).every(k=>[...keys,'SPEAKING_DAILY_MODE','SPEAKING_DAILY_KEEP'].includes(k)),
    '备份配置只接受专用 COS 凭据、模式和保留份数。');
  if(mode==='remote'){
    for(const key of keys){
      need(config[key]?.trim(),'远程备份缺少独立 COS 桶或凭据，拒绝降级。');
      env[key]=config[key];
    }
  }
  return {mode,env};
}

function readConfig(file){
  privateFile(file);
  return parseEnv(read(file));
}

export function dailyBackup(d,configReader=readConfig){
  const status=join(d.dir,'daily.json');
  const monitor=join(d.dir,'monitor');
  mkdirSync(monitor,{recursive:true});
  chmodSync(monitor,0o755);
  const prior=load(status);
  const previous=prior.state==='ok'?prior.updated:prior.lastSuccess;
  const started=new Date().toISOString();
  let stage='检查当前部署';
  const mark=(state,result={})=>{
    const updated=new Date().toISOString();
    const summary={state,updated,lastSuccess:state==='ok'?updated:previous,uploaded:result.uploaded===true};
    save(status,{...summary,stage,started,...result});
    // Expose only this small projection, never release metadata, file names or hashes.
    const path=join(monitor,'daily.json');
    save(path,summary);
    chmodSync(path,0o644);
  };
  mark('running');
  try {
    need(!d.state.pending && d.version()===d.state.current.schema,'部署未就绪，跳过备份。');
    stage='检查磁盘';
    d.disk=d.docker(['info','--format','{{.DockerRootDir}}']);
    d.backupSpace();
    stage='检查专用备份配置';
    const file=join(d.here,'.env.backup.local');
    const {mode,env}=backupConfig(configReader(file));
    stage='校验备份、传输及轮换';
    mark('running',{mode});
    const output=d.job(['backup:daily','--','--'+mode],{env});
    const line=output.split(/\r?\n/).find(s=>s.startsWith('SCHEDULED_RESULT='));
    need(line,'备份结果不完整。');
    const {name,hash,uploaded}=JSON.parse(line.slice('SCHEDULED_RESULT='.length));
    need(/^daily-\d{13}-[a-f0-9-]{36}$/.test(name)&&/^[a-f0-9]{64}$/.test(hash)&&uploaded===(mode==='remote'),'备份状态不符。');
    appendFileSync(join(d.dir,'backups.log'),'backups/scheduled/'+name+' '+hash+' '+mode+'\n',{mode:0o600});
    stage='完成';
    mark('ok',{name,hash,uploaded});
    console.log('日常备份完成',name,hash,mode);
  } catch(error){
    mark('failed');
    console.error('<3>日常备份失败，阶段为'+stage+'。请检查服务日志和备份目录。');
    throw error;
  }
}

// Resolve the absolute node executable once. systemd does not load an interactive NVM profile.
export function renderTimer(d,deploy=d.here,node=process.execPath){
  for(const path of [deploy,node]) need(/^\/[A-Za-z0-9_./-]+$/.test(path),'定时任务需要无空格的绝对路径。');
  for(const file of ['speaking-backup.service','speaking-backup.timer']){
    const body=read(join(d.here,file)).replaceAll('@NODE@',node).replaceAll('@DEPLOY@',deploy);
    writeFileSync(join(d.dir,file),body,{mode:0o600});
  }
  console.log('已在 deploy/.state 生成 systemd 单元，尚未启用。');
}
