import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import OSS from 'ali-oss';
import { createStudentRecordings } from '../server/student-recordings.mjs';
import { createStudentRecordingStore, recordingLifecycleRules } from '../server/student-recording-store.mjs';
import { createGuardianLinks } from '../server/guardian-links.mjs';
import { createProvider } from '../server/providers.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { syntheticAudio } from './helpers/feedback.mjs';

test('作业原声随正常提交落盘，学生、绑定家长和任课老师可重读，过期与撤回后停止访问', async t => {
  const f=await accountFixture(t), db=f.database, tenant=f.alpha.id;
  const directory=await mkdtemp(join(tmpdir(),'speaking-recordings-'));
  const local=createStudentRecordingStore({env:{},directory});
  t.after(async()=>{
    for(const id of await readdir(directory))await local.remove({id});
    await rmdir(directory);
  });
  let clock=Date.now(), failDelete=false;
  const now=()=>clock;
  const recordings=createStudentRecordings(db,{now,storage:{...local,async remove(row){
    if(failDelete)throw Error('synthetic storage outage');
    await local.remove(row);
  }}});
  const l=await seedLearning(f,{now,recordings,preview:false,providerFactory:()=>({
    ...createProvider({mode:'demo'}),capabilities:{text:true,speech:true},transcribe:async()=>({text:'I like apples.'}),
  })});
  const links=createGuardianLinks(db,{now});
  const parent=await f.account('recording_guardian');
  const link=await links.createInvitation(f.owner.id,tenant,{studentId:f.studentMember.id,username:parent.username,
    scopes:['recording_authorization'],verificationReference:'SYNTHETIC-ONLY',confirmed:true});
  await links.accept(parent.id,link.token,{confirmed:true});
  const task=await l.catalog.assign(f.teacher.id,tenant,{classId:l.group.id,versionId:l.version.id,
    title:'作业录音测试',studentIds:null,retainRecordings:true});
  async function submit(taskId) {
    const view=await l.learning.start(l.principal,{taskId,requestId:randomUUID()});
    return l.learning.action(l.principal,view.id,'submit',{revision:view.revision,requestId:randomUUID(),audio:syntheticAudio});
  }
  assert.equal((await recordings.policy()).days,14);
  assert.equal((await submit(l.task.id)).recording,undefined,'普通作业不保存原声');
  await db.query("UPDATE speaking.recording_authorizations SET notice_version='speech-practice-v1' WHERE status='active'");
  assert.equal((await submit(task.id)).recording,undefined,'旧版授权仍可练习');
  await l.grant();
  const view=await submit(task.id), record=view.recording;
  assert.ok(record,JSON.stringify(view.latestRecording));
  assert.deepEqual(await readdir(directory),[record.id]);
  assert.equal((await l.learning.get(l.principal,view.id)).recording.id,record.id);
  assert.equal((await l.catalog.results(f.teacher.id,tenant,task.id)).find(row=>row.id===view.id).recording.id,record.id);
  assert.equal((await l.catalog.results(f.owner.id,tenant,task.id,'manage')).find(row=>row.id===view.id).recording,undefined);
  assert.deepEqual((await recordings.familyList(parent.id,tenant,link.id)).map(row=>row.id),[record.id]);
  const parentLogin=await f.signIn(parent),teacherLogin=await f.signIn(f.teacher),otherLogin=await f.signIn(f.other);
  const app=createWorkspaceApp({database:db,auth:f.auth,baseURL:f.baseURL,secret:f.secret,recordings,learning:l.learning});
  app.listen(Number(new URL(f.baseURL).port),'127.0.0.1');
  await once(app,'listening');
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const base=`/api/recordings/${tenant}`, get=(path,login,range)=>fetch(f.baseURL+path,{headers:{
    cookie:login.cookie,connection:'close',...(range?{range}:{}),
  }});
  for (const [path,login] of [[`self/${record.id}`,l.login],[`teach/${record.id}`,teacherLogin],[`family/${link.id}/${record.id}`,parentLogin]]) {
    const response=await get(`${base}/${path}`,login,'bytes=0-3');
    assert.equal(response.status,206,await response.clone().text());
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(await response.text(),'RIFF');
  }
  assert.equal((await get(`${base}/teach/${record.id}`,otherLogin)).ok,false);
  assert.equal((await get('/api/platform/recordings',teacherLogin)).status,403);
  await links.revokeMine(parent.id,tenant,link.id);
  assert.equal((await get(`${base}/family/${link.id}/${record.id}`,parentLogin)).status,404);
  await recordings.setPolicy({days:1});
  assert.equal(Date.parse(record.expiresAt)-Date.parse(record.createdAt),14*86400000);
  await l.learning.stop(l.principal,view.id);
  const second=(await submit(task.id)).recording;
  assert.equal(Date.parse(second.expiresAt)-Date.parse(second.createdAt),86400000);
  // Keep the authorization valid while testing recording expiry independently.
  await db.query("UPDATE speaking.recording_authorizations SET expires_at=$1 WHERE status='active'",[new Date(clock+7*86400000)]);
  clock+=86400000;
  await assert.rejects(recordings.read(tenant,f.student.id,second.id),error=>error.code==='RECORDING_UNAVAILABLE');
  failDelete=true;
  assert.equal((await recordings.sweep()).failed,1);
  assert.ok((await readdir(directory)).includes(second.id));
  clock+=2*60000;failDelete=false;
  assert.equal((await recordings.sweep()).failed,0);
  assert.deepEqual(await readdir(directory),[record.id]);
  await l.teaching.revokeAuthorization(f.owner.id,tenant,f.studentMember.id,'learner_request');
  await assert.rejects(recordings.read(tenant,f.student.id,record.id),error=>error.code==='RECORDING_UNAVAILABLE');
  assert.equal((await recordings.sweep()).failed,0);
  assert.deepEqual(await readdir(directory),[]);
});

test('生产 OSS SDK 序列化分期限的清理规则并读写私有录音', async () => {
  assert.equal(createStudentRecordingStore({env:{NODE_ENV:'production'}}),null);
  const bucket='test-recordings',region='oss-cn-guangzhou';
  const env={NODE_ENV:'production',SPEAKING_RECORDINGS_OSS_BUCKET:bucket,
    SPEAKING_RECORDINGS_OSS_ACCESS_KEY_ID:'test',SPEAKING_RECORDINGS_OSS_ACCESS_KEY_SECRET:'test'};
  assert.throws(()=>createStudentRecordingStore({env:{...env,SPEAKING_RECORDINGS_OSS_ACCESS_KEY_SECRET:''}}),
    error=>error.code==='RECORDING_STORAGE_CONFIG');
  const client=new OSS({bucket,region,accessKeyId:'test',accessKeySecret:'test',authorizationV4:true,secure:true});
  const objects=new Map();
  let lifecycle, writes=0, versionStatus;
  client.request=async params=>{
    assert.equal(params.bucket,bucket);
    if(params.subres==='acl')return {data:{AccessControlList:{Grant:'private'},Owner:{}}};
    if(params.subres==='versioning')return {data:{Status:versionStatus}};
    if(params.subres==='lifecycle'){
      if(params.method==='PUT'){
        writes++;
        lifecycle=await client.parseXML(params.content);
        return {};
      }
      if(!lifecycle)throw Object.assign(new Error('missing lifecycle'),{code:'NoSuchLifecycle',status:404});
      return {data:structuredClone(lifecycle)};
    }
    if(params.method==='PUT'){
      assert.equal(params.mime,'audio/wav');
      assert.equal(params.headers['x-oss-storage-class'],'Standard');
      assert.equal(params.headers['Cache-Control'],'no-store');
      objects.set(params.object,params.content);
      return {};
    }
    if(params.method==='DELETE'){
      objects.delete(params.object);
      return {};
    }
    if(!objects.has(params.object))throw Object.assign(new Error('missing object'),{code:'NoSuchKey',status:404});
    return {data:objects.get(params.object)};
  };
  const store=createStudentRecordingStore({env,client});
  await assert.rejects(store.verify(),error=>error.code==='RECORDING_LIFECYCLE_REQUIRED');
  await store.configureLifecycle();
  await store.verify();
  await store.configureLifecycle();
  assert.equal(writes,1);
  assert.equal(recordingLifecycleRules.find(rule=>rule.prefix==='student-recordings/14d/').expiration.days,16);
  versionStatus='Suspended';
  await assert.rejects(store.verify(),error=>error.code==='RECORDING_BUCKET_UNSAFE');
  versionStatus=undefined;
  lifecycle.Rule[0].Expiration.Days='1';
  await assert.rejects(store.configureLifecycle(),error=>error.code==='RECORDING_LIFECYCLE_CONFLICT');
  assert.equal(writes,1);
  const id=randomUUID(),recording={id,retention_days:14,mime_type:'audio/wav'},bytes=Buffer.from('synthetic');
  await store.put(recording,bytes);
  assert.deepEqual([...objects.keys()],[`student-recordings/14d/${id}`]);
  assert.deepEqual(await store.read(recording),bytes);
  await store.remove(recording);
  assert.equal(objects.size,0);
  await assert.rejects(store.read(recording),error=>error.code==='NoSuchKey');
});
