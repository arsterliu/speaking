import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { uploadBackup,downloadBackup,backupBucket } from '../scripts/course-backup-bucket.mjs';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import OSS from 'ali-oss';
import { accountFixture } from './helpers/accounts.mjs';
import { publicationFixture } from './helpers/publication-fixture.mjs';
import { syntheticAudio } from './helpers/preview-runtime.mjs';
import { inventory, backupAssets, verifyBundle, checkSnapshot, migrateAssets, restoreAssets } from '../scripts/course-resource-operations.mjs';
import { checksum, courseBucket, createCourseResources } from '../server/course-resources.mjs';
import { createCoursePackages } from '../server/course-packages.mjs';
import { createCourseArt } from '../server/course-art.mjs';
import { createFixedSpeechCache } from '../server/fixed-speech-cache.mjs';

function memoryStore() {
  const files=new Map();
  return {
    files,
    async put(k,b) {assert(!files.has(k));files.set(k,Buffer.from(b));},
    async read(k) {if(!files.has(k))throw Error('Missing');return files.get(k);},
    async remove(k) {files.delete(k);}
  };
}

test('资源桶配置必须完整、私有且与录音桶隔离',async()=>{
  const env={SPEAKING_ASSETS_OSS_BUCKET:'test-assets',SPEAKING_ASSETS_OSS_ACCESS_KEY_ID:'test-id',SPEAKING_ASSETS_OSS_ACCESS_KEY_SECRET:'test-secret'};
  assert.equal(await courseBucket({}),null);
  await assert.rejects(courseBucket({SPEAKING_ASSETS_REQUIRED:'true'}),{code:'COURSE_STORAGE_CONFIG'});
  await assert.rejects(courseBucket({...env,SPEAKING_ASSETS_OSS_BUCKET:''}),{code:'COURSE_STORAGE_CONFIG'});
  await assert.rejects(courseBucket({...env,SPEAKING_RECORDINGS_OSS_BUCKET:'test-assets'}),{code:'COURSE_STORAGE_CONFIG'});
  await assert.rejects(courseBucket(env,{async getBucketACL(){return {acl:'public-read'};}}),{code:'COURSE_STORAGE_PRIVATE'});
  const client=new OSS({bucket:'test-assets',region:'oss-cn-guangzhou',accessKeyId:'test',accessKeySecret:'test',secure:true,authorizationV4:true});
  const files=new Map();
  client.request=async p=>{
    if(p.subres==='acl')return {data:{AccessControlList:{Grant:'private'},Owner:{}}};
    if(p.method==='PUT'){
      assert.equal(p.headers['x-oss-forbid-overwrite'],'true');
      assert.equal(p.mime,'image/webp');
      files.set(p.object,p.content);
    }else if(p.method==='DELETE')files.delete(p.object);
    return {data:files.get(p.object)};
  };
  const provider=await courseBucket(env,client);
  const bytes=Buffer.from('synthetic');
  await provider.put('sample',bytes,'image/webp');
  assert.deepEqual(await provider.read('sample'),bytes);
  await provider.remove('sample');
  assert.equal(files.size,0);
});

test('教材、配图、课时和跨空间导入使用私有资源，失败无残缺课稿，重试与清理保持已提交对象',async t=>{
  const f=await accountFixture(t),db=f.database,store=memoryStore();
  db.resources=createCourseResources(db,store);
  const h=await publicationFixture(f,{vision:true,scene:true});
  t.after(()=>h.close());
  const from=[f.teacher.id,f.alpha.id],to=[f.platform.id,null];
  const png=await sharp({create:{width:80,height:80,channels:3,background:'#12745b'}}).png().toBuffer();
  const source=await h.materials.create(...from,{requestId:randomUUID(),title:'示例图片',kind:'images',
    files:[{name:'one.png',size:png.length,mimeType:'image/png'}],usageNote:'Synthetic',allowAdapt:true,allowDownload:true});
  const ref=[...from,source.id,source.files[0].id];
  await h.materials.upload(...ref,png);
  await h.materials.upload(...ref,png);
  assert.equal(store.files.size,1);
  assert.deepEqual((await h.materials.binary(...ref,'original')).bytes,png);
  await assert.rejects(h.materials.binary(f.other.id,f.beta.id,source.id,source.files[0].id,'original'));
  assert.equal((await db.query('SELECT bytes FROM speaking.material_files')).rows[0].bytes,null);
  await h.materials.start(...from,source.id,{requestId:randomUUID(),version:source.version,pages:[1]});
  await h.materials.runNext();
  const material=await h.materials.get(...from,source.id);
  assert.equal(material.files[0].uploaded,true);
  const c=await h.make({source:material});
  const [page]=(await h.materials.getSelection(...from,c.selection.id)).pages;
  const preview=await h.publication.previewAsset(...from,c.draft.id,page.previewId);
  assert.deepEqual(preview.bytes,(await h.materials.binary(...from,source.id,page.previewId,'preview')).bytes);
  const art=createCourseArt(db,{publication:h.publication,autoRun:false});
  const slot=(await art.get(...from,c.draft.id)).slots.find(s=>s.kind==='avatar');
  const uploaded=await art.action(...from,c.draft.id,{action:'upload',revision:1,slotKey:slot.key,base64:png.toString('base64')});
  const image=uploaded.slots.find(s=>s.key===slot.key).candidates[0].id;
  const original=(await art.asset(...from,c.draft.id,image)).bytes;
  const packages=createCoursePackages(db,{materials:h.materials});
  const zip=await packages.export(...from,c.draft.context.curriculumId,true);
  const report=await packages.transfer(...to,zip);
  assert.equal(store.files.size,3);
  const put=store.put;
  store.put=async(k,b)=>{if(k.includes('/avatar/'))throw Error('interrupted');await put(k,b);};
  await assert.rejects(packages.transfer(...to,zip,report),{code:'COURSE_STORAGE_UNAVAILABLE'});
  assert.equal((await db.query('SELECT * FROM speaking.authoring_curricula')).rows.length,1);
  store.put=put;
  const result=await packages.transfer(...to,zip,report);
  assert.equal(result.changed,1);
  const dest=(await h.authoring.list(...to)).courses.find(s=>s.curriculumId===result.curriculumId);
  const candidate=(await art.get(...to,dest.draftId)).slots.find(s=>s.key===slot.key).candidates[0];
  assert.deepEqual((await art.asset(...to,dest.draftId,candidate.id)).bytes,original);
  const count=store.files.size;
  const again=await packages.transfer(...to,zip);
  assert.equal((await packages.transfer(...to,zip,again)).changed,0);
  assert.equal(store.files.size,count);
  await db.query("UPDATE speaking.course_resources SET created_at=now()-interval '2 days'");
  assert.deepEqual(await db.resources.sweep(),{failed:0});
  assert.equal(store.files.size,5);
  const previews=(await db.query('SELECT * FROM speaking.material_previews')).rows;
  assert.equal(previews.length,2);
  assert(previews.every(p=>!p.bytes&&p.resource_id));
  const [key]=[...store.files.keys()].filter(k=>k.includes('/original/'));
  store.files.get(key)[0]^=1;
  await assert.rejects(h.materials.binary(...ref,'original'),{code:'COURSE_RESOURCE_DAMAGED'});
});

test('只归档已发布语音，冷缓存从资源桶恢复，读取故障不触发重新合成',async t=>{
  const f=await accountFixture(t),db=f.database,store=memoryStore();
  db.resources=createCourseResources(db,store);
  const h=await publicationFixture(f);
  t.after(()=>h.close());
  const c=await h.make();
  await h.preview(c);
  const decision=await h.approve(c);
  const {publicationId:id}=await h.publication.publish(f.owner.id,c.tenant,c.draft.id,h.publishInput(1,decision.reviewId,c.tenant));
  const root=await mkdtemp(join(tmpdir(),'speaking-speech-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cache=dir=>createFixedSpeechCache({archive:db.resources.speech,directory:join(root,dir)});
  const key={scope:'published:'+id+':first',text:'Hello!',voice:'Cherry'};
  const signal=new AbortController().signal;
  const audio={mimeType:'audio/wav',bytes:Buffer.from(syntheticAudio.base64,'base64')};
  let calls=0;
  const synth=async()=>{calls++;return audio;};
  await cache('a').getOrCreate({...key,scope:'preview'},signal,synth);
  assert.equal(store.files.size,0);
  await cache('a').getOrCreate(key,signal,synth);
  assert.equal(store.files.size,1);
  const read=store.read, gate=Promise.withResolvers(), joined=Promise.withResolvers();
  let reads=0;
  store.read=async k=>{reads++;await gate.promise;return read(k);};
  const simultaneous=cache('concurrent'), first=new AbortController();
  const second=new AbortController();
  let listeners=0;
  for(const {signal:s} of [first,second]){
    const add=s.addEventListener.bind(s);
    s.addEventListener=(...args)=>{add(...args);if(++listeners===2)joined.resolve();};
  }
  const a=simultaneous.read(key,first.signal);
  const b=simultaneous.read(key,second.signal);
  await joined.promise;
  first.abort();
  await assert.rejects(a,{name:'AbortError'});
  gate.resolve();
  assert.deepEqual(await b,audio);
  assert.equal(reads,1);
  store.read=read;
  assert.deepEqual(await cache('b').getOrCreate(key,signal,synth),audio);
  store.read=async()=>{throw Error('timeout');};
  assert.deepEqual(await cache('b').read(key,signal),audio);
  await assert.rejects(cache('c').getOrCreate(key,signal,synth),{code:'COURSE_STORAGE_UNAVAILABLE'});
  assert.equal(calls,2);
});

test('旧教材与配图备份、中断、迁移、独立恢复及损坏拦截',async t=>{
  const f=await accountFixture(t),db=f.database,h=await publicationFixture(f);
  t.after(()=>h.close());
  const dir=await mkdtemp(join(tmpdir(),'speaking-bundle-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const dump=Buffer.from('synthetic-placeholder');
  await writeFile(join(dir,'database.dump'),dump);
  const from=[f.teacher.id,f.alpha.id];
  const png=await sharp({create:{width:60,height:60,channels:3,background:'#123456'}}).png().toBuffer();
  const src=await h.materials.create(...from,{requestId:randomUUID(),title:'原版素材',kind:'images',
    files:[{name:'old.png',size:png.length,mimeType:'image/png'}],usageNote:'Synthetic',allowAdapt:true,allowDownload:true});
  const ref=[...from,src.id,src.files[0].id];
  await h.materials.upload(...ref,png);
  await h.materials.start(...from,src.id,{requestId:randomUUID(),version:src.version,pages:[1]});
  await h.materials.runNext();
  const c=await h.make(),local=memoryStore();
  const art=createCourseArt(db,{publication:h.publication,autoRun:false,store:{
    async put(bytes){const name=randomUUID()+'.webp';await local.put(name,bytes);return name;},
    read:local.read,remove:local.remove
  }});
  const slot=(await art.get(...from,c.draft.id)).slots[0];
  const result=await art.action(...from,c.draft.id,{action:'upload',revision:1,slotKey:slot.key,base64:png.toString('base64')});
  const id=result.slots[0].candidates[0].id;
  const image=(await art.readStoredAsset(id)).bytes;
  const hash=await backupAssets(db,dir,checksum(dump),local);
  const bundle=await verifyBundle(dir,hash);
  await checkSnapshot(db,bundle);
  const snapshot=bundle.snapshot;
  assert.equal(snapshot.legacy.length,3);
  const broken=memoryStore();
  db.resources=createCourseResources(db,{...broken,async put(k,b){
    if(k.includes('/preview/'))throw Error('failed');await broken.put(k,b);
  }});
  await assert.rejects(migrateAssets(db,snapshot,local));
  assert.equal((await inventory(db)).legacy.length,3);
  assert.deepEqual((await h.materials.binary(...ref,'original')).bytes,png);
  const bucket=memoryStore();
  db.resources=createCourseResources(db,bucket);
  assert.equal(await migrateAssets(db,snapshot,local),3);
  assert.equal((await inventory(db)).legacy.length,0);
  assert.deepEqual((await h.materials.binary(...ref,'original')).bytes,png);
  await assert.rejects(checkSnapshot(db,bundle));
  local.files.clear();
  assert.deepEqual((await art.readStoredAsset(id)).bytes,image);
  const next=await mkdtemp(join(dir,'version-'));
  await writeFile(join(next,'database.dump'),dump);
  const digest=await backupAssets(db,next,checksum(dump));
  const remote=new Map();
  const oss=await backupBucket({SPEAKING_BACKUP_OSS_BUCKET:'test-archive',
    SPEAKING_BACKUP_OSS_ACCESS_KEY_ID:'fake',SPEAKING_BACKUP_OSS_ACCESS_KEY_SECRET:'fake'},{
    async getBucketACL(){return {acl:'private'};},
    async put(k,file){remote.set(k,await readFile(file));},
    async getStream(k){return {stream:Readable.from([remote.get(k)])};}
  });
  await uploadBackup(next,digest,oss);
  const detached=join(dir,'detached');
  await downloadBackup(detached,digest,oss);
  const archived=await verifyBundle(detached,digest);
  const objects=new Map();
  const cos=await backupBucket({SPEAKING_STORAGE_PROVIDER:'cos',SPEAKING_BACKUP_COS_BUCKET:'test-archive-1250000000',
    SPEAKING_BACKUP_COS_SECRET_ID:'fake',SPEAKING_BACKUP_COS_SECRET_KEY:'fake'},{
    async getBucketAcl(){return {ACL:'private'};},
    async getBucketVersioning(){return {VersioningConfiguration:{}};},
    async putObject({Key,Body,Headers,ContentLength}){
      assert.equal(Headers['x-cos-forbid-overwrite'],'true');
      const chunks=[];
      for await(const chunk of Body)chunks.push(chunk);
      const bytes=Buffer.concat(chunks);
      assert.equal(bytes.length,ContentLength);
      if(objects.has(Key))throw Object.assign(Error(),{error:{Code:'FileAlreadyExists'}});
      objects.set(Key,bytes);
    },
    getObjectStream({Key}){return Readable.from([objects.get(Key)]);}
  });
  await uploadBackup(next,digest,cos);
  assert.equal([...objects.keys()].at(-1),'bundles/'+digest+'/manifest.json');
  await uploadBackup(next,digest,cos);
  await downloadBackup(join(dir,'cos-copy'),digest,cos);
  objects.set('bundles/'+digest+'/database.dump',Buffer.from('broken'));
  await assert.rejects(uploadBackup(next,digest,cos),/verification failed/);
  bucket.files.clear();
  const target=memoryStore();
  await restoreAssets(db,detached,archived,join(dir,'restored'),target);
  db.resources=createCourseResources(db,target);
  assert.deepEqual((await art.readStoredAsset(id)).bytes,image);
  assert.deepEqual((await h.materials.binary(...ref,'original')).bytes,png);
  await writeFile(join(next,archived.entries[0].name),'damaged');
  await assert.rejects(verifyBundle(next,digest));
  await assert.rejects(verifyBundle(next,'wrong hash'));
});
