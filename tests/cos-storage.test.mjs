import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { promisify } from 'node:util';
import { Readable, Writable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { backupBucket } from '../scripts/course-backup-bucket.mjs';
import { cosBucket, internalAddresses, restrictNetwork } from '../server/cos-storage.mjs';
import { courseBucket } from '../server/course-resources.mjs';
import { createStudentRecordingStore } from '../server/student-recording-store.mjs';

const env={NODE_ENV:'production',SPEAKING_STORAGE_PROVIDER:'cos'};
for(const role of ['ASSETS','RECORDINGS','BACKUP','RESTORE']){
  const prefix='SPEAKING_'+role+'_COS_';
  env[prefix+'BUCKET']='speaking-'+role.toLowerCase()+'-1250000000';
  env[prefix+'SECRET_ID']='test-'+role;
  env[prefix+'SECRET_KEY']='fake';
}
function stub(){
  const objects=new Map();
  let rules=[];
  return {
    getBucketAcl:async()=>({ACL:'private'}),
    getBucketVersioning:async()=>({VersioningConfiguration:{}}),
    getBucketLifecycle:async()=>({Rules:rules}),
    putBucketLifecycle:async({Rules})=>{rules=Rules;},
    putObject:async p=>{objects.set(p.Key,p);},
    getObject:async({Key})=>objects.get(Key),
    deleteObject:async({Key})=>objects.delete(Key)
  };
}

test('COS 配置有缺失、混用服务或复用桶时拒绝连接，未配置录音时保持关闭',async()=>{
  const empty={NODE_ENV:'production',SPEAKING_STORAGE_PROVIDER:'cos'};
  assert.equal(await courseBucket(empty),null);
  assert.equal(createStudentRecordingStore({env:empty}),null);
  for (const change of [{SPEAKING_ASSETS_COS_BUCKET:'no-appid'},{SPEAKING_ASSETS_COS_SECRET_KEY:''},
    {SPEAKING_RECORDINGS_COS_BUCKET:env.SPEAKING_ASSETS_COS_BUCKET},{SPEAKING_BACKUP_COS_BUCKET:env.SPEAKING_ASSETS_COS_BUCKET},
    {SPEAKING_STORAGE_PROVIDER:'oss'},{SPEAKING_ASSETS_OSS_BUCKET:'old'},{SPEAKING_COS_REQUIRE_INTERNAL:'no'}])
    await assert.rejects(courseBucket({...env,...change},stub()),{status:503});
  await assert.rejects(courseBucket({...empty,SPEAKING_ASSETS_REQUIRED:'true'},stub()),{code:'COS_CONFIG'});
  assert.throws(()=>cosBucket({...env,SPEAKING_RESTORE_COS_BUCKET:'prod-1250000000'},'RESTORE',stub()));
  assert.throws(()=>cosBucket({...env,SPEAKING_ASSETS_COS_BUCKET:''},'RESTORE',stub()));
  assert.equal(cosBucket(env,'RESTORE',stub()).params.Bucket,env.SPEAKING_RESTORE_COS_BUCKET);
});

test('所有 COS 用途拒绝公有桶、匿名写及暂停或已启用的版本控制',async()=>{
  for (const role of ['ASSETS','RECORDINGS','BACKUP','RESTORE']){
    for (const change of [{getBucketAcl:async()=>({ACL:'public-read'})},
      {getBucketAcl:async()=>({ACL:'private',Grants:[{Grantee:{ID:'qcs::cam::anyone:anyone'}}]})},
      ...['Enabled','Suspended'].map(Status=>({getBucketVersioning:async()=>({VersioningConfiguration:{Status}})}))])
      await assert.rejects(cosBucket(env,role,{...stub(),...change}).verify(),{code:'COS_UNSAFE'});
  }
});

test('新连接再次检查解析，拒绝混合、公网及备用地址',async()=>{
  let answers=['169.254.0.4','10.0.0.2','100.64.0.1'];
  const resolve=async()=>answers.map(address=>({address,family:4}));
  const request={proxy:'proxy'};
  restrictNetwork(request,'cos.example',resolve);
  assert.equal(request.proxy,null);
  const lookup=promisify(request.lookup);
  assert.equal(await lookup('cos.example',{}),answers[0]);
  assert.deepEqual(await lookup('cos.example',{all:true}),await resolve());
  await assert.rejects(lookup('alternate.example',{}));
  for(answers of [[],['10.0.0.2','1.1.1.1'],['100.128.0.1'],['127.0.0.1'],['::1']]){
    await assert.rejects(internalAddresses('cos.example',resolve),{code:'COS_NETWORK'});
    await assert.rejects(lookup('cos.example',{}),{code:'COS_NETWORK'});
  }
});

test('COS 录音逐日检查到期规则，拒绝覆盖冲突，读写使用相同期限前缀',async()=>{
  const client=stub();
  const store=createStudentRecordingStore({env,client});
  await assert.rejects(store.verify(),{code:'RECORDING_LIFECYCLE_REQUIRED'});
  await store.configureLifecycle();
  const {Rules}=await client.getBucketLifecycle();
  assert.equal(Rules.length,30);
  Rules.forEach(({Filter,Expiration},index)=>{
    assert.equal(Filter.Prefix,'student-recordings/'+(index+1)+'d/');
    assert.equal(Expiration.Days,index+3);
    Expiration.Days=String(Expiration.Days);
  });
  client.putBucketLifecycle=()=>assert.fail('不应覆盖已有配置');
  await store.configureLifecycle();
  await store.verify();
  const record={id:'abc',retention_days:14,mime_type:'audio/webm'};
  const bytes=Buffer.from([0,1,200]);
  await store.put(record,bytes);
  const key={Key:'student-recordings/14d/abc'};
  const p=await client.getObject(key);
  assert.equal(p.Bucket,env.SPEAKING_RECORDINGS_COS_BUCKET);
  assert.equal(p.Headers['Cache-Control'],'no-store');
  assert.equal(p.ContentType,record.mime_type);
  assert.deepEqual(await store.read(record),bytes);
  await store.remove(record);
  assert.equal(await client.getObject(key),undefined);
  Rules[0].Transition={Days:1};
  await assert.rejects(store.configureLifecycle(),{code:'RECORDING_LIFECYCLE_CONFLICT'});
  await assert.rejects(store.verify(),{code:'RECORDING_LIFECYCLE_REQUIRED'});
});

test('真实 COS SDK 通过 HTTPS 发送私有桶检查、防覆盖和二进制请求，网络层隔离',async t=>{
  const requests=[];
  const bytes=Buffer.from([255,0,2]);
  let lifecycle='<LifecycleConfiguration/>';
  t.mock.method(https,'request',options=>{
    requests.push(options);
    const chunks=[];
    const req=new Writable({write(chunk,enc,done){chunks.push(chunk);done();}});
    req.setTimeout=()=>req;
    req.on('finish',()=>{
      if(options.path.includes('?lifecycle') && options.method==='PUT') lifecycle=Buffer.concat(chunks).toString();
      const body=options.path.includes('?lifecycle') && options.method==='GET'?lifecycle:
        options.path.includes('?acl')?'<AccessControlPolicy><Owner><ID>test</ID></Owner></AccessControlPolicy>':
        options.path.includes('?versioning')?'<VersioningConfiguration/>':options.method==='GET'?bytes:'';
      const response=Readable.from([Buffer.from(body)]);
      Object.assign(response,{statusCode:200,headers:{},connection:{},req});
      req.emit('response',response);
    });
    return req;
  });
  const storage=await courseBucket(env);
  await storage.put('courses/test',bytes,'image/png');
  assert.deepEqual(await storage.read('courses/test'),bytes);
  await storage.remove('courses/test');
  assert.equal(requests.length,5);
  for(const options of requests){
    assert.equal(options.host,'speaking-assets-1250000000.cos.ap-guangzhou.myqcloud.com');
    assert.equal(typeof options.lookup,'function');
    assert.equal(options.proxy,null);
    assert.equal(options.followRedirect,false);
  }
  const put=requests.find(r=>r.method==='PUT');
  assert.equal(put.headers['x-cos-forbid-overwrite'],'true');
  assert.equal(put.headers['Content-Type'],'image/png');
  const backup=await backupBucket(env);
  await backup.put('bundles/test/database.dump',fileURLToPath(import.meta.url));
  const {stream}=await backup.getStream('bundles/test/database.dump');
  assert.deepEqual(await buffer(stream),bytes);
  const recordings=createStudentRecordingStore({env});
  await recordings.configureLifecycle();
  assert.match(lifecycle,/<Prefix>student-recordings\/30d\/<\/Prefix>/);
  await recordings.verify();
  await recordings.put({id:'test',retention_days:14,mime_type:'audio/webm'},bytes);
  assert.equal(requests.at(-1).headers['Cache-Control'],'no-store');
});
