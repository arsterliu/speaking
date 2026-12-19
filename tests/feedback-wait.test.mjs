import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createFeedbackWaiters} from '../server/feedback-wait.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {insertSyntheticAttempt,syntheticConfig,syntheticResult} from './helpers/feedback.mjs';

test('反馈信号仅限同一机构、课堂和录音，发布与等待竞争也不会错过结果',async()=>{
  const pool=createFeedbackWaiters(),publish=pool.begin('org','session','a');
  assert.equal(pool.lookup('other','session','a'),null);
  assert.equal(pool.lookup('org','other','a'),null);
  assert.equal(pool.lookup('org','session','b'),null);
  const wait=pool.lookup('org','session','a');
  publish();
  await wait(undefined,()=>assert.fail('已完成的测评无需再等'));
  assert.equal(pool.lookup('org','session','a'),null);
});

test('每段录音至多两个等待者，断线释放名额，关闭唤醒所有等待者',async()=>{
  const pool=createFeedbackWaiters(),controller=new AbortController();
  pool.begin('t','s','a');
  const wait=pool.lookup('t','s','a');
  let count=0;
  const observe=()=>count++;
  const one=wait(controller.signal,observe),two=wait(undefined,observe);
  await wait(undefined,()=>assert.fail('不应增加第三个等待者'));
  controller.abort();
  await assert.rejects(one,{name:'AbortError'});
  const three=wait(undefined,observe);
  assert.equal(count,3);
  pool.close();
  await Promise.all([two,three]);
  assert.equal(pool.lookup('t','s','a'),null);
});

test('全局等待总量有上限，完成任一条后名额可复用',async()=>{
  const pool=createFeedbackWaiters(),pending=[];
  let count=0,first;
  for(let i=0;i<128;i++){
    const done=pool.begin('t','s',i);
    if(i===0)first=done;
    pending.push(pool.lookup('t','s',i)(undefined,()=>count++));
  }
  assert.equal(count,128);
  pool.begin('t','s','new');
  const wait=pool.lookup('t','s','new');
  await wait(undefined,()=>assert.fail('超过全局等待上限'));
  first();await pending[0];
  pending.push(wait(undefined,()=>count++));
  assert.equal(count,129);
  pool.close();
  await Promise.all(pending);
});

test('等待超时不取消测评，后续仍可等待同一条录音',async()=>{
  const pool=createFeedbackWaiters(),done=pool.begin('t','s','a');
  const wait=pool.lookup('t','s','a');
  const before=performance.now();
  await wait();
  assert.ok(performance.now()-before>=1700);
  let applied=false;
  const next=pool.lookup('t','s','a')(undefined,()=>{applied=true;});
  done();await next;
  assert.equal(applied,true);
});

test('课堂反馈短等只读，释放事务后接收完成信号，重新核对登录，失败不会重评',async t=>{
  const f=await accountFixture(t);
  let pending,onWaiting;
  const calls=[];
  const l=await seedLearning(f,{pronunciation:{
    config:syntheticConfig,normalize:async audio=>audio,
    assessorFactory:async()=>({assess:async(_pcm,options)=>{
      calls.push(options);
      pending.started.resolve();
      await pending.release.promise;
      if(pending.reject)throw new Error('模拟评测失败');
      return syntheticResult();
    }})
  }});
  const {learning,principal:p}=l;
  const {id}=await learning.start(p,{taskId:l.task.id,requestId:randomUUID()});
  const app=createWorkspaceApp({...f,catalog:l.catalog,learning:{...learning,
    get(actor,id,options){
      return learning.get(actor,id,options&&{...options,onWait(){options.onWait();onWaiting?.resolve();}});
    }
  }});
  app.listen(Number(new URL(f.baseURL).port),'127.0.0.1');
  await once(app,'listening');
  const request=async(attempt,prefer='wait=2')=>{
    const r=await fetch(f.baseURL+'/api/learning/'+p.tenantId+'/sessions/'+id,{headers:{
      cookie:l.login.cookie,'x-tenant-id':p.tenantId,prefer,...(attempt?{'x-feedback-attempt':attempt}:{})
    }});
    assert.equal(r.status,200);
    return {applied:r.headers.get('Preference-Applied'),view:await r.json()};
  };
  const start=async(reject=false)=>{
    const input=await insertSyntheticAttempt(f.database,p.tenantId,id);
    pending={started:Promise.withResolvers(),release:Promise.withResolvers(),reject};
    const work=learning.assess(p,id,input);
    await Promise.race([pending.started.promise,work.then(()=>assert.fail('本轮未送评'))]);
    assert.equal(calls.at(-1).recorded,true);
    return {work,attempt:input.attemptId};
  };
  try{
    const {attempt,work}=await start();
    for(const response of [await request(),await request('bad'),await request(randomUUID()),await request(attempt,'wait=1')]){
      assert.equal(response.applied,null);
      assert.equal(response.view.feedback[0].status,'pending');
    }
    const client=new AbortController(),waiting=Promise.withResolvers();
    const read=learning.get(p,id,{feedbackAttempt:attempt,signal:client.signal,onWait:waiting.resolve});
    await Promise.race([waiting.promise,read.then(()=>assert.fail('断线测试没有进入等待'))]);
    client.abort();
    await assert.rejects(read,{name:'AbortError'});
    assert.equal(calls[0].signal.aborted,false);

    onWaiting=Promise.withResolvers();
    const response=request(attempt);
    await Promise.race([onWaiting.promise,response.then(()=>assert.fail('未命中本次评测'))]);
    const stillPending=await learning.get(p,id);
    assert.equal(stillPending.feedback[0].status,'pending');
    pending.release.resolve();
    const answered=await response;
    assert.equal(answered.applied,'wait=2');
    assert.equal(answered.view.feedback[0].status,'succeeded');
    assert.equal(answered.view.revision,stillPending.revision);
    await work;
    assert.equal((await request(attempt)).applied,null);
    assert.equal(calls.length,1);

    const failure=await start(true);
    onWaiting=Promise.withResolvers();
    const failed=request(failure.attempt);
    await Promise.race([onWaiting.promise,failed.then(()=>assert.fail('未进入短等'))]);
    pending.release.resolve();
    assert.equal((await failed).view.feedback.at(-1).status,'unknown');
    await failure.work;
    assert.equal(calls.length,2);

    const switched=await start();
    const entered=Promise.withResolvers();
    const late=learning.get(p,id,{feedbackAttempt:switched.attempt,onWait:entered.resolve});
    await Promise.race([entered.promise,late.then(()=>assert.fail('权限切换测试没有进入等待'))]);
    const rejected=Promise.all([late,switched.work].map(item=>assert.rejects(item,{code:'LOGIN_REQUIRED'})));
    await f.database.query('DELETE FROM speaking.workspace_sessions WHERE auth_session_id=$1',[p.sessionId]);
    pending.release.resolve();
    await rejected;
    assert.equal(calls.length,3);
  }finally{
    pending?.release.resolve();
    await new Promise(resolve=>{app.closeAllConnections();app.close(resolve);});
    await Promise.all([app.authoringClosed,app.speechClosed,app.materialsClosed,app.batchesClosed,learning.close()]);
  }
});
