import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { readFileSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const infrastructure = ['compose.yaml','init-app.sql','Caddyfile.test','manage.mjs','archive.mjs','operator.mjs','schedule.mjs','speaking-backup.service','speaking-backup.timer'];
export class Failure extends Error {}
export function need(ok, message) { if(!ok) throw new Failure(message); }

// Only the regular-file USTAR subset emitted by the release builder is accepted.
// Do not hand untrusted names, links or extended headers to a system extractor.
export function entries(bytes) {
  const data=gunzipSync(bytes,{maxOutputLength:512*1024*1024});
  const files=new Map();
  const invalid='部署包包含无效条目。';
  let pos=0;
  while(pos+512<=data.length) {
    const header=data.subarray(pos,pos+512);
    if(header.every(b=>!b)) break;
    const field=(a,b)=>header.toString('utf8',a,b).split('\0')[0];
    const octal=(a,b)=> {
      const s=field(a,b).trim();
      need(/^[0-7]+$/.test(s),invalid);
      return Number.parseInt(s,8);
    };
    need(header.reduce((sum,b,i)=>sum+(i>=148&&i<156?32:b),0)===octal(148,156),invalid);
    need(field(257,263)==='ustar' && [0,48].includes(header[156]) && !field(345,500),invalid);
    const [root,...parts]=field(0,100).split('/');
    const name=parts.join('/');
    need(root==='speaking' && parts.length && parts.every(s=>s && s!=='.' && s!=='..' && !/[\\:]/.test(s))
      && !files.has(name) && files.size<5000,invalid);
    const size=octal(124,136);
    pos+=512;
    need(pos+size<=data.length,invalid);
    files.set(name,data.subarray(pos,pos+size));
    pos+=Math.ceil(size/512)*512;
  }
  need(files.size && data.length>=pos+1024 && data.subarray(pos).every(b=>!b),invalid);
  return files;
}

export function unpack(path, hash, dest, here) {
  need(/^[a-f0-9]{64}$/.test(hash) && statSync(path).size<=128*1024*1024,'请核对部署包大小和摘要。');
  const bytes=readFileSync(path);
  need(digest(bytes)===hash,'部署包摘要不匹配。');
  const files=entries(bytes);
  for(const name of infrastructure) need(files.get('deploy/'+name)?.equals(readFileSync(join(here,name))),
    '部署层有变更，请单独处理主机脚本与 Compose 升级。');
  for(const [name,data] of files) {
    const file=join(dest,name);
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    writeFileSync(file,data,{flag:'wx',mode:0o600});
  }
}
