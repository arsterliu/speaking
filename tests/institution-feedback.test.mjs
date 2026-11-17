import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { syntheticAudio,syntheticConfig,syntheticResult,insertSyntheticAttempt } from './helpers/feedback.mjs';
import { createInstitutionLearning } from '../server/institution-learning.mjs';
import { createProvider,loadConfig } from '../server/providers.mjs';
import { createServiceUsage } from '../server/service-usage.mjs';
import { summarizeLearningReport } from '../server/learning-feedback.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';

const rejects=(work,code)=>assert.rejects(work,error=>error.code===code);
const periodInput=p=>Object.fromEntries(['id','startsAt','endsAt','enabled','practiceLimit','assessmentLimit','callLimit'].map(k=>[k,p[k]]));
test('I5 机构权益、发音反馈与教师报告',async t=>{
  const f=await accountFixture(t);let clock=Date.now(),calls=0,nextResult=syntheticResult(),fail=false;
  const now=()=>clock,pronunciation={config:syntheticConfig,normalize:async audio=>audio,assessorFactory:async()=>({assess:async(pcm,options)=>{calls++;assert.ok(pcm.length);assert.ok(options.referenceText);if(fail)throw Error('private-vendor-secret');return nextResult;}})};
  const l=await seedLearning(f,{now,pronunciation}),p=l.principal,usage=createServiceUsage(f.database,{now});
  let period=(await usage.read(f.platform.id,f.alpha.id)).periods[0],view;
  const setPeriod=async delta=>{period={...period,...delta};return usage.savePeriod(f.platform.id,f.alpha.id,periodInput(period));};
  const add=options=>insertSyntheticAttempt(f.database,f.alpha.id,view.id,options);
  await t.test('仅平台可配置与读账单；周期重叠、非法额度、跨租户周期均拒绝',async()=>{
    await rejects(usage.read(f.teacher.id,f.alpha.id),'PLATFORM_REQUIRED');await rejects(usage.read(f.owner.id,f.alpha.id),'PLATFORM_REQUIRED');
    await rejects(usage.savePeriod(f.teacher.id,f.alpha.id,periodInput(period)),'PLATFORM_REQUIRED');
    await rejects(usage.savePeriod(f.platform.id,f.beta.id,periodInput(period)),'PERIOD_NOT_FOUND');
    await rejects(usage.savePeriod(f.platform.id,f.alpha.id,{...periodInput(period),id:undefined}),'PERIOD_OVERLAP');
    await rejects(usage.savePeriod(f.platform.id,f.alpha.id,{...periodInput(period),practiceLimit:-1}),'INVALID_LIMIT');
  });
  await t.test('同机构最后一个练习额度并发争用只成功一次；重复开始不重复占用',async()=>{
    await setPeriod({practiceLimit:1});
    const task2=await l.catalog.assign(f.teacher.id,f.alpha.id,{classId:l.group.id,versionId:l.version.id,title:'第二项任务',studentIds:null,dueAt:null});
    const inputs=[l.task,task2].map(task=>({taskId:task.id,requestId:randomUUID()}));
    const result=await Promise.allSettled(inputs.map(input=>l.learning.start(p,input)));
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);const success=result.findIndex(r=>r.status==='fulfilled');view=result[success].value;
    assert.equal(result.find(r=>r.status==='rejected').reason.code,'SERVICE_ALLOWANCE');
    assert.equal((await l.learning.start(p,inputs[success])).id,view.id);
    assert.equal((await usage.read(f.platform.id,f.alpha.id)).periods[0].practicesUsed,1);
    await rejects(setPeriod({practiceLimit:0}),'LIMIT_BELOW_USAGE');await setPeriod({practiceLimit:100});
  });
  await t.test('服务端选取转写；拒绝客户端参考文本，错误录音与超过30词不占额度、不调用',async()=>{
    const input=await add();
    await rejects(l.learning.assess(p,view.id,{...input,confirmed:true}),'INVALID_FEEDBACK_INPUT');
    await rejects(l.learning.assess(p,view.id,await add({text:Array(31).fill('hello').join(' ')})),'FEEDBACK_NOT_ELIGIBLE');
    await rejects(l.learning.assess(p,view.id,{...input,audio:{...input.audio,base64:'AAAA'}}),'RECORDING_MISMATCH');
    const decoderFailure=createInstitutionLearning(f.database,{now,enabled:true,preview:true,config:loadConfig({}),pronunciation:{...pronunciation,normalize:async()=>{const error=Error('FFmpeg private path');error.status=503;throw error;}}});
    await rejects(decoderFailure.assess(p,view.id,input),'FEEDBACK_AUDIO_UNAVAILABLE');
    assert.equal(calls,0);assert.equal((await usage.read(f.platform.id,f.alpha.id)).periods[0].assessmentsUsed,0);
  });
  let normal,wrong;
  await t.test('同段同时点击、重启重放均只评一次；正常与错读的词级结果独立保存',async()=>{
    const input=await add(),results=await Promise.all([l.learning.assess(p,view.id,input),l.learning.assess(p,view.id,input)]);
    assert.equal(calls,1);assert.equal(results[0].id,results[1].id);normal=await l.learning.assess(p,view.id,input);assert.equal(normal.status,'succeeded');
    const restarted=createInstitutionLearning(f.database,{now,enabled:true,preview:true,config:loadConfig({}),pronunciation});
    assert.equal((await restarted.assess(p,view.id,input)).id,normal.id);assert.equal(calls,1);
    await rejects(restarted.assess(p,view.id,{...input,referenceText:'I like apples.'}),'INVALID_FEEDBACK_INPUT');
    nextResult=syntheticResult({apples:34.4,bananas:16});wrong=await l.learning.assess(p,view.id,await add());
    assert.equal(wrong.words.find(w=>w.word==='bananas').review,true);assert.equal(normal.words.find(w=>w.word==='apples').review,false);
    const summary=(await l.learning.list(p)).records.find(r=>r.id===view.id).review;
    assert.ok(summary.words.includes('bananas'));assert.doesNotMatch(JSON.stringify(summary),/accuracy|referenceText|provider|cost/u);
    assert.equal((await usage.read(f.platform.id,f.alpha.id)).periods[0].assessmentsUsed,2);
  });
  await t.test('正常继续的表达使用原转写，不改写语法或对话记录',async()=>{
    const input=await add({text:'I likes apples and bananas.'});
    const feedback=await l.learning.assess(p,view.id,input);
    assert.equal(feedback.originalText,'I likes apples and bananas.');assert.equal(feedback.referenceText,'I likes apples and bananas.');
    assert.equal((await l.learning.get(p,view.id)).conversation.at(-1).text,'I likes apples and bananas.');
  });
  await t.test('失败、中断和无法评测均无零分，保留成果，重复不会自动付费重试',async()=>{
    const before=await l.learning.get(p,view.id),input=await add();fail=true;
    const error=await l.learning.assess(p,view.id,input),count=calls;assert.equal(error.status,'unknown');assert.equal('accuracy' in error,false);
    await l.learning.assess(p,view.id,input);assert.equal(calls,count);fail=false;
    nextResult={status:'unassessable',segments:[],issues:['no-match'],endReason:'session-stopped'};
    const missing=await l.learning.assess(p,view.id,await add());assert.equal(missing.status,'unassessable');assert.equal('accuracy' in missing,false);
    const after=await l.learning.get(p,view.id);assert.equal(after.status,before.status);assert.equal(after.revision,before.revision);
    assert.ok(!JSON.stringify(after).includes('private-vendor'));nextResult=syntheticResult();
  });
  await t.test('教师报告按学生去重，失败不参与评分，不同算法版本不混合；无供应商和费用',async()=>{
    const rows=await l.catalog.results(f.teacher.id,f.alpha.id,view.taskId),report=summarizeLearningReport(rows);
    assert.equal(report.assigned,1);assert.equal(report.spoken,1);assert.equal(report.assessed,3);assert.equal(report.unavailable,2);
    const duplicate={...rows[0],id:randomUUID(),status:'completed',feedback:[{...normal,scoreVersion:'another-version'}]};
    const combined=summarizeLearningReport([...rows,duplicate]);assert.equal(combined.assigned,1);assert.equal(combined.completed,1);assert.equal(combined.groups.length,2);
    for(const key of ['reservedCny','actualCny','tencent','synthetic-only','usage_id'])assert.equal(JSON.stringify(rows).includes(key),false);
    await assert.rejects(l.catalog.results(f.other.id,f.beta.id,view.taskId));await assert.rejects(l.learning.get({...p,tenantId:f.beta.id},view.id));
  });
  await t.test('最后一个评测额度并发只允许一段；服务停用、期满阻止新调用并保留历史',async()=>{
    const used=(await usage.read(f.platform.id,f.alpha.id)).periods[0].assessmentsUsed;await setPeriod({assessmentLimit:used+1});
    const inputs=[await add(),await add()],result=await Promise.allSettled(inputs.map(i=>l.learning.assess(p,view.id,i)));
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(result.find(r=>r.status==='rejected').reason.code,'SERVICE_ALLOWANCE');
    const input=await add();await setPeriod({enabled:false});await rejects(l.learning.assess(p,view.id,input),'SERVICE_ALLOWANCE');assert.ok((await l.learning.get(p,view.id)).feedback.length);
    await setPeriod({enabled:true,assessmentLimit:100});const previous=clock;clock=new Date(period.endsAt).getTime();await assert.rejects(l.learning.assess(p,view.id,input));clock=previous;
  });
  await t.test('预留与实扣独立；仅凭账单核对，重放不重复记账，不能覆盖或跨机构拼接',async()=>{
    const data=await usage.read(f.platform.id,f.alpha.id),row=data.rows[0];assert.equal(Number(row.reservedCny),0.075);assert.equal(row.actualCny,null);assert.equal(row.estimatedCny,null);
    const bill={actualCny:0.02,billReference:'SYNTHETIC-BILL-ROW-001'};
    await rejects(usage.reconcile(f.teacher.id,f.alpha.id,row.id,bill),'PLATFORM_REQUIRED');await rejects(usage.reconcile(f.platform.id,f.beta.id,row.id,bill),'USAGE_NOT_FOUND');
    await usage.reconcile(f.platform.id,f.alpha.id,row.id,bill);await usage.reconcile(f.platform.id,f.alpha.id,row.id,bill);
    await rejects(usage.reconcile(f.platform.id,f.alpha.id,row.id,{...bill,actualCny:0}),'ALREADY_RECONCILED');
    const audit=await f.database.query("SELECT count(*)::int n FROM speaking.audit_events WHERE action='usage.reconciled' AND target_id=$1",[row.id]);assert.equal(audit.rows[0].n,1);
    assert.equal(Number((await usage.read(f.platform.id,f.alpha.id)).totals.knownActualCny),0.02);
    const institutionAudit=await f.tenants.listAudit(f.owner.id,f.alpha.id);
    for(const forbidden of ['usage.reconciled','service.period.updated','actualCny','billReference','callLimit'])assert.equal(JSON.stringify(institutionAudit).includes(forbidden),false);
  });
});

test('I5 请求中撤回授权，迟到结果不可见、恢复授权不能重发；过期预约不伪装为成功',async t=>{
  const f=await accountFixture(t);let release,started,calls=0;const entered=new Promise(resolve=>{started=resolve;});
  const l=await seedLearning(f,{pronunciation:{config:syntheticConfig,normalize:async a=>a,assessorFactory:async()=>({assess:async()=>{calls++;started();await new Promise(resolve=>{release=resolve;});return syntheticResult();}})}});
  const p=l.principal,view=await l.learning.start(p,{taskId:l.task.id,requestId:randomUUID()}),input=await insertSyntheticAttempt(f.database,f.alpha.id,view.id);
  const work=l.learning.assess(p,view.id,input);await entered;await l.teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');release();
  await rejects(work,'RECORDING_NOT_AUTHORIZED');assert.equal((await l.learning.get(p,view.id)).feedback[0].status,'unknown');
  const diagnostic=(await createServiceUsage(f.database).read(f.platform.id,f.alpha.id)).rows[0].assessmentDiagnostic;
  assert.equal(diagnostic.reason,'authorization-unavailable');assert.equal(diagnostic.stage,'authorization');
  await l.grant();await l.learning.assess(p,view.id,input);assert.equal(calls,1);
  const pending=await insertSyntheticAttempt(f.database,f.alpha.id,view.id);
  await f.database.query(`INSERT INTO speaking.learning_assessments SELECT $1,tenant_id,session_id,$2,reference_text,original_text,score_version,fingerprint,reservation_id,usage_id,'pending',NULL,created_at,$3 FROM speaking.learning_assessments LIMIT 1`,[randomUUID(),pending.attemptId,new Date(Date.now()-1000)]);
  assert.equal((await l.learning.get(p,view.id)).feedback.at(-1).status,'unknown');
});

test('I5 真实调用边界挂钩：先原子预留，异常后用量仍持久化，内部调用额度耗尽不发请求',async t=>{
  const f=await accountFixture(t);let fetches=0,fail=false;
  const l=await seedLearning(f,{providerFactory:({usageHooks})=>{
    const live=createProvider({mode:'live',config:loadConfig({DASHSCOPE_API_KEY:'synthetic-secret'}),usageHooks,fetchImpl:async()=>{
      fetches++;const rows=(await f.database.query('SELECT * FROM speaking.provider_usage')).rows;assert.equal(rows.length,fetches);assert.equal(rows.at(-1).status,'unknown');
      if(fail)throw Error('synthetic-secret');return Response.json({choices:[{message:{content:'Yes, I like apples.'}}]});
    }});return {...createProvider({mode:'demo'}),transcribe:live.transcribe};
  }});
  let view=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  view=await l.learning.action(l.principal,view.id,'submit',{revision:view.revision,requestId:randomUUID(),audio:syntheticAudio});
  assert.equal(fetches,1);assert.equal(view.outcome.spoken,1);assert.equal(view.latestRecording.text,'Yes, I like apples.');
  fail=true;view=await l.learning.action(l.principal,view.id,'submit',{revision:view.revision,requestId:randomUUID(),audio:syntheticAudio});
  const usage=createServiceUsage(f.database),data=await usage.read(f.platform.id,f.alpha.id);assert.equal(data.rows.length,2);assert.ok(data.rows.some(r=>r.status==='unknown'));assert.equal(JSON.stringify(data).includes('synthetic-secret'),false);
  const period=data.periods[0];await usage.savePeriod(f.platform.id,f.alpha.id,{...periodInput(period),callLimit:2});
  await l.learning.action(l.principal,view.id,'submit',{revision:view.revision,requestId:randomUUID(),audio:syntheticAudio});assert.equal(fetches,2);
});

test('I5 HTTP 平台额度与账单、教师报告、个人和共享设备反馈均检查身份及CSRF',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f,{pronunciation:{config:syntheticConfig,normalize:async a=>a,assessorFactory:async()=>({assess:async()=>syntheticResult()})}});
  const view=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()}),input=await insertSyntheticAttempt(f.database,f.alpha.id,view.id);
  const server=createWorkspaceApp({...f,catalog:l.catalog,learning:l.learning});server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const request=(path,{cookie=l.login.cookie,csrf,method='GET',body,tenant=f.alpha.id}={})=>fetch(f.baseURL+path,{method,headers:{cookie,origin:f.baseURL,'content-type':'application/json','x-tenant-id':tenant,...(csrf?{'x-csrf-token':csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const ctx=await(await request('/api/workspace/context')).json(),base=`/api/learning/${f.alpha.id}/sessions/${view.id}/assess`;
  assert.equal((await request(`/api/platform/tenants/${f.alpha.id}/usage`)).status,403);
  assert.equal((await request(base,{method:'POST',body:input})).status,403);
  assert.equal((await request(base,{method:'POST',body:input,csrf:ctx.csrf,tenant:f.beta.id})).status,409);
  assert.equal((await request(base,{method:'POST',body:input,csrf:ctx.csrf})).status,404);
  const station=await l.teaching.createStation(f.teacher.id,f.alpha.id,l.group.id,f.studentMember.id),cookie=`speaking_station=${station.token}`;
  const stationCtx=await(await request('/api/station/context',{cookie})).json();
  assert.equal((await request(`/api/station/learning/sessions/${view.id}/assess`,{cookie,method:'POST',body:input})).status,404);
  assert.equal((await request(`/api/station/learning/sessions/${view.id}/assess`,{cookie,method:'POST',body:input,csrf:stationCtx.csrf})).status,404);
  const teacher=await f.signIn(f.teacher),teacherCtx=await(await request('/api/workspace/context',{cookie:teacher.cookie})).json();
  await request('/api/workspace/switch',{cookie:teacher.cookie,csrf:teacherCtx.csrf,method:'POST',body:{tenantId:f.alpha.id}});
  assert.equal((await request(`/api/teach/${f.alpha.id}/assignments/${l.task.id}/report`,{cookie:teacher.cookie})).status,200);
  assert.equal((await request(`/api/platform/tenants/${f.alpha.id}/usage`,{cookie:teacher.cookie})).status,403);
  const platform=await f.signIn(f.platform);assert.equal((await request(`/api/platform/tenants/${f.alpha.id}/usage`,{cookie:platform.cookie})).status,200);
});
