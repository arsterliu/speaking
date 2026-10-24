import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { syntheticAudio, syntheticConfig, syntheticResult } from './helpers/feedback.mjs';
import { createProvider } from '../server/providers.mjs';
import { createServiceUsage } from '../server/service-usage.mjs';
import { automaticAssessmentReference } from '../server/institution-pronunciation.mjs';

test('自动评测准入：只有正常继续的语音，澄清即使已有部分目标证据也跳过',()=>{
  const valid={inputMode:'audio',transcript:'Yes, I likes apples.',technicalError:null,informationComplete:true,understanding:{intent:'answer'},response:{source:'fixed',fallbackReason:null}};
  assert.equal(automaticAssessmentReference(valid),valid.transcript,'Do not repair grammar');
  for(const delta of [
    {inputMode:'text'},{technicalError:'ASR_UNCERTAIN'},{informationComplete:false},
    ...['uncertain','out_of_scope','help','stop','safety'].map(intent=>({understanding:{intent}})),
    ...['missing_information','meaning_unclear','conversation','service_error'].map(kind=>({response:{recovery:{kind}}})),
    {response:{fallbackReason:'PROVIDER_FAILED'}},{response:undefined},
    {transcript:Array(31).fill('word').join(' ')},{transcript:''},{transcript:'{::cmd} apples'},
  ]) assert.equal(automaticAssessmentReference({...valid,...delta}),null,JSON.stringify(delta));
  assert.equal(automaticAssessmentReference({...valid,understanding:{intent:'choice'},transcript:'apples'}),'apples');
});

test('真实提交路径：非正常轮次不预约；正常轮次后台评测，后续表达和完成页可读迟到结果',async t=>{
  const f=await accountFixture(t);let text='',asrFails=false,calls=0,release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const references=[];
  const provider={...createProvider({mode:'demo'}),transcribe:async()=>{if(asrFails)throw Object.assign(Error('synthetic ASR'),{code:'ASR_UNCERTAIN'});return {text};}};
  const l=await seedLearning(f,{providerFactory:()=>provider,pronunciation:{config:syntheticConfig,normalize:async audio=>audio,
    assessorFactory:async()=>({assess:async(_pcm,options)=>{calls++;references.push(options.referenceText);await waiting;return syntheticResult();}})}});
  let view=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  const submit=async value=>{text=value;const input={revision:view.revision,requestId:randomUUID(),audio:syntheticAudio};
    view=await l.learning.action(l.principal,view.id,'submit',input);return input;};
  try {
    for(const value of ['Do you look able?s','Do you like apples?','I like mango.','help'])await submit(value);
    asrFails=true;await submit('');asrFails=false;
    assert.equal(calls,0);assert.deepEqual(view.feedback,[]);
    // Accepted meaning with an unsupported reference length also skips charging.
    await submit('Yes, I like apples. '+Array(31).fill('very').join(' '));
    assert.equal(view.step,'bananas');assert.deepEqual(view.feedback,[]);
    const usage=createServiceUsage(f.database);
    assert.equal((await usage.read(f.platform.id,f.alpha.id)).periods[0].assessmentsUsed,0);

    let timeout;
    const input=await Promise.race([submit("No, I don't like bananas."),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Assessment blocked the conversation')),5000);})]).finally(()=>clearTimeout(timeout));
    assert.equal(view.step,'ask');assert.equal(view.feedback.length,1);assert.equal(view.feedback[0].status,'pending');
    const attemptId=view.latestRecording.attemptId;
    await l.learning.action(l.principal,view.id,'submit',input);
    assert.equal(view.feedback[0].attemptId,attemptId);
    // Continue and complete the task while all assessments are still pending.
    await submit('Do you like apples?');await submit('Do you like bananas?');await submit('apples');
    assert.equal(view.status,'completed');assert.equal(view.feedback.length,4);
    assert.ok(view.feedback.every(item=>item.status==='pending'));
    release();await l.learning.drainFeedback();
    view=await l.learning.get(l.principal,view.id);
    assert.equal(calls,4);assert.ok(view.feedback.every(item=>item.status==='succeeded'));
    assert.deepEqual(references,["No, I don't like bananas.",'Do you like apples?','Do you like bananas?','apples']);
    const summary=await usage.read(f.platform.id,f.alpha.id);
    assert.equal(summary.periods[0].assessmentsUsed,4);
    assert.equal(summary.rows.filter(row=>row.stage==='pronunciation').length,4);
  } finally {release();await l.learning.close();}
});

test('自动评测额度不足不影响对话保存，不生成零分或重试',async t=>{
  const f=await accountFixture(t);let calls=0;
  const l=await seedLearning(f,{providerFactory:()=>({...createProvider({mode:'demo'}),transcribe:async()=>({text:'Yes, I like apples.'})}),
    pronunciation:{config:syntheticConfig,normalize:async audio=>audio,assessorFactory:async()=>({assess:async()=>{calls++;return syntheticResult();}})}});
  const usage=createServiceUsage(f.database),period=(await usage.read(f.platform.id,f.alpha.id)).periods[0];
  await usage.savePeriod(f.platform.id,f.alpha.id,{...Object.fromEntries(['id','startsAt','endsAt','enabled','practiceLimit','assessmentLimit','callLimit'].map(key=>[key,period[key]])),assessmentLimit:0});
  const before=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  const input={revision:before.revision,requestId:randomUUID(),audio:syntheticAudio};
  const after=await l.learning.action(l.principal,before.id,'submit',input);
  assert.equal(after.step,'bananas');assert.equal(after.outcome.spoken,1);assert.deepEqual(after.feedback,[]);
  await l.learning.action(l.principal,before.id,'submit',input);await l.learning.drainFeedback();
  assert.equal(calls,0);assert.equal((await usage.read(f.platform.id,f.alpha.id)).periods[0].assessmentsUsed,0);
});
