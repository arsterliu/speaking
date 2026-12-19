import { createHash } from 'node:crypto';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { cosBucket, storageProvider } from '../server/cos-storage.mjs';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { fileChecksum } from './pg-operations.mjs';
import { verifyBundle } from './course-resource-operations.mjs';

function check(ok) { if (!ok) throw Error('Backup store verification failed'); }

// This credential is used only by the explicit backup commands. The running
// classroom application does not need any permission on this bucket.
export async function backupBucket(env,client) {
  if (storageProvider(env)==='cos') {
    const bucket=cosBucket(env,'BACKUP',client);
    await bucket.verify();
    const cos=await bucket.getClient();
    return {
      async put(key,path) {
        const {size}=await stat(path);
        const body=createReadStream(path);
        try {
          await bucket.put(key,body,'application/octet-stream',size);
        } finally { body.destroy(); }
      },
      getStream(Key) { return {stream:cos.getObjectStream({...bucket.params,Key})}; }
    };
  }
  const bucket=env.SPEAKING_BACKUP_OSS_BUCKET;
  const accessKeyId=env.SPEAKING_BACKUP_OSS_ACCESS_KEY_ID;
  const accessKeySecret=env.SPEAKING_BACKUP_OSS_ACCESS_KEY_SECRET;
  const region=env.SPEAKING_BACKUP_OSS_REGION || 'oss-cn-guangzhou';
  check(bucket && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) && accessKeyId && accessKeySecret
    && /^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region)
    && ![env.SPEAKING_ASSETS_OSS_BUCKET,env.SPEAKING_RESTORE_OSS_BUCKET,env.SPEAKING_RECORDINGS_OSS_BUCKET].includes(bucket));
  const oss=client??new (await import('ali-oss')).default({bucket,region,accessKeyId,accessKeySecret,secure:true,authorizationV4:true,timeout:300000});
  check((await oss.getBucketACL(bucket)).acl==='private');
  return {
    put:(key,path)=>oss.put(key,path,{headers:{'x-oss-forbid-overwrite':'true'}}),
    getStream:key=>oss.getStream(key)
  };
}

function files(manifest){
  return [{name:'database.dump',sha256:manifest.dumpHash},...manifest.entries];
}

export async function uploadBackup(dir,hash,storage){
  const bundle=await verifyBundle(dir,hash);
  // The last object is the commit marker. A partial upload has no manifest.
  for(const {name,sha256} of [...files(bundle),{name:'manifest.json',sha256:hash}]){
    const key='bundles/'+hash+'/'+name;
    try {
      await storage.put(key,join(dir,name));
    } catch(error) {
      if((error.code??error.error?.Code)!=='FileAlreadyExists')throw error;
    }
    const digest=createHash('sha256');
    for await(const chunk of (await storage.getStream(key)).stream)digest.update(chunk);
    check(digest.digest('hex')===sha256);
  }
}

export async function downloadBackup(dir,hash,storage){
  check(/^[a-f0-9]{64}$/.test(hash));
  await mkdir(dir,{mode:0o700});
  async function download(name,sha256){
    const path=join(dir,name);
    const {stream}=await storage.getStream('bundles/'+hash+'/'+name);
    await pipeline(stream,createWriteStream(path,{flags:'wx',mode:0o600}));
    check(await fileChecksum(path)===sha256);
  }
  await download('manifest.json',hash);
  const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
  check(manifest.format===1);
  for(const {name,sha256} of files(manifest)){
    check(name==='database.dump'||/^[0-9a-f-]{36}(?:\.webp)?$/.test(name));
    await download(name,sha256);
  }
  await verifyBundle(dir,hash);
}
