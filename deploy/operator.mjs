import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { isIPv4, createServer } from 'node:net';
import { request } from 'node:https';
import { checkServerIdentity, createSecureContext, rootCertificates } from 'node:tls';
import { join } from 'node:path';
import { need, Failure } from './archive.mjs';

export const hex = n=>randomBytes(n).toString('hex');
export const read = path=>readFileSync(path,'utf8');
export const load = path=>existsSync(path)?JSON.parse(read(path)):{};
export function save(path,data){
  writeFileSync(path+'.tmp',JSON.stringify(data,null,2)+'\n',{mode:0o600,flush:true});
  renameSync(path+'.tmp',path);
}
export function origin(url){
  need(/^https:\/\/[a-z0-9.-]+$/.test(url) && new URL(url).origin===url && url!=='https://203.0.113.10',
    '请填写实际 HTTPS 域名或 IPv4 地址，使用默认 443 端口，不带路径。');
  return new URL(url).hostname;
}
export function init(here,url){
  origin(url);
  const config=join(here,'.env'), app=join(here,'.env.app.local');
  need(!existsSync(config)&&!existsSync(app),'已存在部署配置，拒绝覆盖。');
  // This read-only bind mount is consumed by the non-root postgres user.
  chmodSync(join(here,'init-app.sql'),0o644);
  mkdirSync(join(here,'tls'),{mode:0o700,recursive:true});
  const settings=read(join(here,'compose.env.example')).replace('https://203.0.113.10',url)
    .replace('PG_ADMIN_PASSWORD=','PG_ADMIN_PASSWORD='+hex(32)).replace('APP_DB_PASSWORD=','APP_DB_PASSWORD='+hex(32));
  const runtime=read(join(here,'../.env.example')).replace('SPEAKING_AUTH_SECRET=','SPEAKING_AUTH_SECRET='+hex(32))
    .replace('SPEAKING_STORAGE_PROVIDER=oss','SPEAKING_STORAGE_PROVIDER=cos');
  for(const [path,data] of [[config,settings],[app,runtime]]) writeFileSync(path,data,{flag:'wx',mode:0o600});
  console.log('已生成数据库密码和认证密钥。请配置课程桶并放入证书。');
}

export function docker(here,image,args,{context,interactive=false,env={}}={}){
  const child={SPEAKING_APP_IMAGE:image,...env};
  for(const key of ['PATH','HOME','LANG','DOCKER_CONFIG']) if(process.env[key]) child[key]=process.env[key];
  if(context) child.SPEAKING_BUILD_CONTEXT=context;
  const result=spawnSync('docker',['--host','unix:///var/run/docker.sock',...args],{
    cwd:here,env:child,encoding:'utf8',maxBuffer:16*1024*1024,
    stdio:interactive?'inherit':['ignore','pipe','pipe']
  });
  if(result.status!==0){
    const step=args.includes('npm')?args[args.indexOf('npm')+2]:args[args.indexOf('compose.yaml')+1];
    throw new Failure(step+' 未完成，请检查配置和服务日志。');
  }
  return result.stdout?.trim()||'';
}

const GiB=1024**3;
export function space(path,extra=0){
  const stat=statfsSync(path);
  const available=stat.bavail*stat.bsize;
  need(available>=3*GiB+extra,'磁盘空间不足，请核对备份、镜像和可用容量。');
  return (available/GiB).toFixed(1);
}
export function privateFile(path){
  const stat=statSync(path);
  need(stat.isFile() && !(stat.mode&0o077),'请将部署配置和私钥权限设为 600。');
}
export function validate(services){
  const {app,db}=services;
  const env=app.environment, passwords=db.environment;
  const host=origin(env.SPEAKING_APP_URL);
  need([passwords.POSTGRES_PASSWORD,passwords.APP_DB_PASSWORD].every(p=>/^[a-f0-9]{32,}$/i.test(p)) &&
    passwords.POSTGRES_PASSWORD!==passwords.APP_DB_PASSWORD && env.SPEAKING_AUTH_SECRET?.length>=32,'请核对独立数据库密码和认证密钥。');
  const provider=env.SPEAKING_STORAGE_PROVIDER;
  need(['cos','oss'].includes(provider),'无效的存储服务。');
  const keys=provider==='cos'?['SECRET_ID','SECRET_KEY']:['ACCESS_KEY_ID','ACCESS_KEY_SECRET'];
  need(['BUCKET',...keys].every(k=>env['SPEAKING_ASSETS_'+provider.toUpperCase()+'_'+k]),'课程桶及运行凭据不完整。');
  const days=Number(env.SPEAKING_LEARNING_RETENTION_DAYS);
  need(Number.isInteger(days)&&days>=1&&days<=365,'请核对学习内容保留天数。');
  need(!Object.entries(env).some(([k,v])=>v&&/^SPEAKING_(BACKUP|RESTORE)_/.test(k)),'请移除常驻应用中的备份和恢复配置。');
  const bind=app.ports[0].host_ip||'0.0.0.0';
  need(isIPv4(bind),'请配置 IPv4 绑定地址。');
  return {host,provider,bind,address:bind==='0.0.0.0'?'127.0.0.1':bind};
}

export async function preflight(d,fresh){
  const info=JSON.parse(d.docker(['info','--format','{{json .}}']));
  d.disk=info.DockerRootDir;
  space(d.here);
  console.log('Docker 可用磁盘 '+space(d.disk)+' GiB，主机内存 '+(info.MemTotal/GiB).toFixed(1)+' GiB，CPU '+info.NCPU+' 核。');
  need(info.MemTotal>=3*GiB&&info.NCPU>=2,'本模板需要至少 3 GiB 内存和 2 核。');
  need(d.compose(['up','--help']).includes('--wait-timeout'),'请升级 Docker Compose 插件。');
  for(const path of ['.env','.env.app.local','tls/privkey.pem']) privateFile(join(d.here,path));
  Object.assign(d,validate(JSON.parse(d.compose(['config','--format','json'])).services));
  if(fresh){
    need(!d.compose(['ps','-aq']),'已有实例，请勿重复安装。');
    await new Promise((resolve,reject)=>{
      const server=createServer();
      server.once('error',()=>reject(new Failure('无法绑定 443，请核对网卡、端口占用和权限。')));
      server.listen(443,d.bind,()=>server.close(resolve));
    });
  }
  createSecureContext({cert:read(join(d.here,'tls/fullchain.pem')),key:read(join(d.here,'tls/privkey.pem'))});
  const ca=join(d.here,'tls/ca.pem');
  if(existsSync(ca)) d.ca=[...rootCertificates,read(ca)];
  console.log('主机预检通过。桶权限和 HTTPS 仍需实测。');
}
export function probe({host,address,ca}){
  return new Promise(resolve=>{
    const req=request({hostname:address,port:443,path:'/health/ready',headers:{Host:host},
      servername:isIPv4(host)?'':host,ca,agent:false,signal:AbortSignal.timeout(4000),
      checkServerIdentity:(_,cert)=>checkServerIdentity(host,cert)},res=>{
      let body='';
      res.on('data',chunk=>{body+=chunk;if(body.length>4096){resolve(false);req.destroy();}});
      res.on('error',()=>resolve(false));
      res.on('end',()=>{try{resolve(res.statusCode===200&&JSON.parse(body).ready===true);}catch{resolve(false);}});
    });
    req.on('error',()=>resolve(false));
    req.end();
  });
}
