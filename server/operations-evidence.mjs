import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

function target(env,role) {
  const prefix='SPEAKING_'+role+'_COS_';
  return createHash('sha256').update([env[prefix+'BUCKET'],env[prefix+'REGION']||'ap-guangzhou'].join('/')).digest('hex');
}
const file=(dir,role)=>join(dir,'cos-check-'+role+'.json');

export async function saveProbe(dir,env,role,times){
  const path=file(dir,role), tmp=path+'.'+randomUUID();
  await writeFile(tmp,JSON.stringify({at:new Date().toISOString(),target:target(env,role),times}),{flag:'wx',mode:0o600});
  await rename(tmp,path);
}
async function readStatus(path){
  try { return JSON.parse(await readFile(path,'utf8')); }
  catch(error){ if(error.code==='ENOENT')return null;throw error; }
}
const stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
export async function probeStatus(dir,env,role){
  const saved=await readStatus(file(dir,role));
  if(!saved||saved.target!==target(env,role))return null;
  const at=stamp(saved.at);
  if(!at)throw Error('Invalid check time');
  const values=['上传','回读','删除','删除确认'].map(name=>saved.times?.[name]);
  const ok=values.every(n=>Number.isSafeInteger(n)&&n>=0);
  return {at,ok,ms:ok?values.reduce((sum,n)=>sum+n,0):null};
}
export async function backupStatus(path,now){
  const saved=await readStatus(path);
  if(!saved)return {state:'none'};
  const at=stamp(saved.updated);
  if(!at||!['ok','failed','running'].includes(saved.state))throw Error('Invalid backup status');
  const late=now-Date.parse(at)>(saved.state==='running'?2:36)*3600000;
  return {state:saved.state,at,late,uploaded:saved.state==='ok'&&saved.uploaded===true,
    lastSuccess:saved.state==='ok'?at:stamp(saved.lastSuccess)};
}
