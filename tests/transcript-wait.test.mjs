import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createTranscriptWaiters} from '../server/transcript-progress.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';

const pending={requestId:'turn',revision:1,text:'I like apples.'};
const empty={ok:true},ready={ok:true,pendingTranscript:pending};
const opt={wait:true};
function pendingTurn() {
  const pool=createTranscriptWaiters(),submit=new AbortController();
  const progress=pool.begin('lease',pending,submit.signal);
  return {pool,submit,progress};
}

test('普通读取、其他进程、已就绪或已关闭的提交直接返回，不重复查库',async()=>{
  const {pool,progress}=pendingTurn();
  let reads=0;
  const load=async()=>{reads++;return {lease:'lease'};};
  assert.deepEqual(await pool.access(load),empty);
  assert.deepEqual(await pool.access(async()=>{reads++;return {lease:'remote'};},opt),empty);
  assert.deepEqual(await pool.access(async()=>{reads++;return {lease:'lease',pending};},opt),ready);
  progress.close();
  assert.deepEqual(await pool.access(load,opt),empty);
  assert.equal(reads,4);
});

test('发布和首读发生竞争也会重新鉴权，跨租约、请求或版本都不返回转写',async()=>{
  for(const [lease,patch] of [['new',{}],['lease',{requestId:'new'}],['lease',{revision:2}],['lease',{}]]){
    const {pool,progress}=pendingTurn();
    let reads=0;
    const value=await pool.access(async()=>{
      if(++reads===1){progress.publish();return {lease:'lease'};}
      return {lease,pending:{...pending,...patch}};
    },opt);
    assert.equal(reads,2);
    assert.deepEqual(value,lease==='lease'&&!Object.keys(patch).length?ready:empty);
  }
  const {pool,submit}=pendingTurn();
  let reads=0;
  const waiting=pool.access(async()=>{
    if(++reads===1)return {lease:'lease'};
    throw new Error('授权已撤回');
  },opt);
  await Promise.resolve();
  submit.abort();
  await assert.rejects(waiting,/授权已撤回/);
  assert.equal(reads,2);
});

test('短等超时会重新检查权限和进度',async()=>{
  const {pool,progress}=pendingTurn();
  let reads=0;
  const result=await pool.access(async()=>({lease:'lease',pending:++reads===2?pending:null}),opt);
  assert.equal(reads,2);
  assert.deepEqual(result,ready);
  progress.close();
});

test('单次提交等待数受限，关页会释放名额，其他观察者仍可取得内容',async()=>{
  const {pool,progress}=pendingTurn(),client=new AbortController();
  let reads=0,published=false;
  const read=async()=>{reads++;return {lease:'lease',pending:published?pending:null};};
  const a=pool.access(read,{...opt,signal:client.signal}),b=pool.access(read,opt);
  assert.deepEqual(await pool.access(read,opt),empty);
  assert.equal(reads,3);
  client.abort();
  await assert.rejects(a,{name:'AbortError'});
  const c=pool.access(read,opt);
  await Promise.resolve();
  published=true;progress.publish();
  assert.deepEqual(await Promise.all([b,c]),[ready,ready]);
  assert.equal(reads,6);
  progress.close();
});

test('同时等待的不同录音有总上限，提交失败或关闭后可继续等待新录音',async()=>{
  const pool=createTranscriptWaiters(),load=[],waiting=[];
  for(let i=0;i<128;i++){
    const lease='lease-'+i;
    load.push(pool.begin(lease,pending,new AbortController().signal));
    waiting.push(pool.access(async()=>({lease}),opt));
  }
  const next=pool.begin('next',pending,new AbortController().signal);
  let reads=0;
  const read=async()=>({lease:'next',pending:++reads===3?pending:null});
  try {
    assert.deepEqual(await pool.access(read,opt),empty);
    assert.equal(reads,1);
  } finally {
    for(const item of load)item.close();
    await Promise.all(waiting);
  }
  const result=pool.access(read,opt);
  next.publish();
  assert.deepEqual(await result,ready);
  next.close();
});

test('学生 HTTP 等待不占用课堂事务，识别写入后即返回，提交仍只记一次',async t=>{
  const f=await accountFixture(t);
  const asr=Promise.withResolvers(),release=Promise.withResolvers(),finish=Promise.withResolvers();
  const fake=previewRuntimeOptions({asrText:pending.text,beforeCall:async body=>{
    if(body.asr_options){asr.resolve();await release.promise;}
  }});
  const l=await seedLearning(f,{preview:false,config:fake.config,providerFactory:args=>{
    const provider=fake.providerFactory({...args,mode:'live'});
    provider.understand=async()=>{await finish.promise;return {intent:'answer',fruit:'apples',polarity:true,targetExpression:true};};
    return provider;
  }});
  const start=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  const waiting=Promise.withResolvers();
  const app=createWorkspaceApp({...f,catalog:l.catalog,learning:{...l.learning,access(p,id,options){
    const read=l.learning.access(p,id,options);
    if(options.wait)waiting.resolve();
    return read;
  }}});
  app.listen(Number(new URL(f.baseURL).port),'127.0.0.1');
  await once(app,'listening');
  const url=f.baseURL+'/api/learning/'+f.alpha.id+'/sessions/'+start.id+'/access';
  const request=async prefer=>{
    const r=await fetch(url,{headers:{cookie:l.login.cookie,origin:f.baseURL,'x-tenant-id':f.alpha.id,prefer}});
    assert.equal(r.status,200);
    return r.json();
  };
  const requestId=randomUUID(),revision=start.revision;
  const work=l.learning.action(l.principal,start.id,'submit',{requestId,revision,audio:syntheticAudio});
  try {
    await Promise.race([asr.promise,work.then(()=>assert.fail('提交未进入识别'))]);
    assert.deepEqual(await request('wait=30'),empty);
    const result=request('wait=1');
    await Promise.race([waiting.promise,result.then(()=>assert.fail('请求未启用短等'))]);
    release.resolve();
    assert.deepEqual(await result,{ok:true,pendingTranscript:{requestId,revision,text:pending.text}});
    assert.equal((await l.learning.get(l.principal,start.id)).conversation.filter(m=>m.role==='user').length,0);
    finish.resolve();
    assert.equal((await work).conversation.filter(m=>m.role==='user').length,1);
    assert.deepEqual(await request('wait=1'),empty);
  } finally {
    release.resolve();finish.resolve();
    await work.catch(()=>{});
    await new Promise(resolve=>{app.closeAllConnections();app.close(resolve);});
    await Promise.all([app.authoringClosed,app.speechClosed,app.materialsClosed,l.learning.close()]);
  }
});
