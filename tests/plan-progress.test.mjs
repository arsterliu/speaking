import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {planProgressTimeline,planProgressMilestones} from '../server/plan-progress.mjs';
import {planFailureGuidance} from '../server/plan-failure-guidance.mjs';
import {validateScan,applyScanQuestions,planRepairContext} from '../server/batch-contract.mjs';
import {syntheticPlan} from './helpers/batch-fixture.mjs';
import {callDiagnostic} from '../server/authoring-call-diagnostics.mjs';
import {authoringPrompt} from '../server/authoring-provider.mjs';

test('拆课时间线持久化每段、失败与幂等重试，刷新保留且不泄露模型内容',async t=>{
  const f=await accountFixture(t);let fail=false;
  const h=await batchFixture(f,{pages:7,invoke:async args=>{if(fail&&args.input.workflow==='batch-scan'){fail=false;return{data:{private:'invalid model body'},tokens:{input:4,output:3}};}}});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());
  await h.batches.runNext();fail=true;await h.batches.runNext();
  let d=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);
  assert.equal(d.jobs[0].completedSegments,1);
  assert.equal(d.jobs[0].guidance.title,'第 2 段材料分析未完成');
  assert.equal(d.jobs[0].guidance.retryLabel,'重试第 2 段');
  assert.match(d.jobs[0].guidance.reason,/来源第 7 页.*内容不符合分析结果格式.*已完成的 1 段材料已保存/);
  assert.doesNotMatch(JSON.stringify(d.jobs[0].guidance),/private|invalid model body|scan|schema/);
  assert.doesNotMatch(JSON.stringify(d),/invalid model body|failedResponse/);
  const raw=(await f.database.query('SELECT outputs FROM speaking.authoring_plan_jobs WHERE id=$1',[d.jobs[0].id])).rows[0];
  assert.equal(raw.outputs.failedResponse.data.private,'invalid model body');
  assert.deepEqual(d.timeline.map(e=>e.kind),['queued','started','completed','started','failed']);
  assert.match(d.timeline[2].title,/第 1 段材料完成/);
  assert.match(d.milestones[0].title,/已理解 1 \/ 2/);
  assert.doesNotMatch(JSON.stringify(d.milestones),/private|invalid model body|apiKey|credential/);
  assert.doesNotMatch(JSON.stringify(d.timeline),/private|invalid model body|apiKey|credential/);
  const ids=d.timeline.map(e=>e.id),request={requestId:randomUUID(),retryConfirmed:true};
  await h.batches.jobAction(f.owner.id,f.alpha.id,p.id,d.jobs[0].id,request,'resume');
  await h.batches.jobAction(f.owner.id,f.alpha.id,p.id,d.jobs[0].id,request,'resume');
  await h.drain();d=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);
  assert.equal(d.jobs[0].guidance,null);
  assert.ok(ids.every(id=>d.timeline.some(e=>e.id===id)));
  assert.equal(d.timeline.filter(e=>e.kind==='resumed').length,1);
  assert.equal(d.timeline.filter(e=>e.kind==='completed').length,3);
  assert.match(d.timeline.at(-1).title,/汇总拆课方案完成/);
  assert.deepEqual((await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).timeline,d.timeline);
  await assert.rejects(h.batches.getPlan(f.other.id,f.beta.id,p.id),{code:'BATCH_NOT_FOUND'});
});

test('全局汇总可按课程明确解释分段疑点，未解释疑点与伪造处理记录仍被拦截',()=>{
  const scans=[{questions:[{question:'需要后文核对人物关系',pages:[1]},{question:'缺少原听力答案',pages:[3]}]}];
  const source={readyPages:[1,2,3,4],pages:[1,2,3,4].map(number=>({number,characters:10}))};
  const proposal=syntheticPlan(source.readyPages);
  const unresolved=applyScanQuestions(proposal,scans,source);
  assert.equal(unresolved.lessons[0].questions.length,1);assert.equal(unresolved.lessons[1].questions.length,1);
  const record={questionId:'scan-1-question-1',lessonIds:['lesson-1'],handling:'resolved',reason:'后页对话已明确人物关系。',sourcePages:[2]};
  const resolved=applyScanQuestions({...proposal,questionResolutions:[record]},scans,source);
  assert.equal(resolved.lessons[0].questions.length,0);assert.equal(resolved.lessons[1].questions.length,1);
  for(const invalid of [{...record,questionId:'invented'},{...record,lessonIds:['lesson-2']},{...record,sourcePages:[99]},{...record,reason:''}])assert.throws(()=>applyScanQuestions({...proposal,questionResolutions:[invalid]},scans,source));
  assert.throws(()=>applyScanQuestions({...proposal,questionResolutions:[record,record]},scans,source));
  assert.equal(resolved.questionResolutions[0].reason,record.reason);
  const excluded=structuredClone(proposal);excluded.lessons[1].pages=[4];excluded.unassigned=[{page:3,reason:'不使用缺少音频的听力练习'}];
  excluded.questionResolutions=[{...record,questionId:'scan-1-question-2',handling:'out_of_scope',sourcePages:[3]}];
  assert.doesNotThrow(()=>applyScanQuestions(excluded,scans,source));
  const repair=planRepairContext({rule:'关联错误',data:{...proposal,questionResolutions:[{...record,lessonIds:['lesson-2']}]}},source,scans);
  assert.deepEqual(repair.resolutionReferenceIssues,[{questionId:record.questionId,invalidLessonId:'lesson-2',allowedLessonIds:['lesson-1'],duplicate:false}]);
});

test('校验修复后复用已保存的失败候选，完整校验通过才保存方案且不新增调用',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.batches.runNext();
  const j=(await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).jobs[0],callId=randomUUID(),data=syntheticPlan([1,2]);
  await f.database.query("UPDATE speaking.authoring_plan_jobs SET status='running' WHERE id=$1",[j.id]);
  await f.database.transaction(tx=>h.models.beginCall(tx,{id:callId,connectionId:h.connection.id,purpose:'understand',planJobId:j.id,actor:f.owner.id,tenant:f.alpha.id}));
  await h.models.finishCall(callId,'invalid',{input:2,output:2});
  await f.database.query("UPDATE speaking.authoring_plan_jobs SET status='failed',active_call=$2,outputs=jsonb_set(outputs,'{failedResponse}',$3::jsonb) WHERE id=$1",[j.id,callId,JSON.stringify({callId,stage:'synthesize',data,rule:'旧校验规则'})]);
  const before=h.calls.length,result=await h.batches.jobAction(f.owner.id,f.alpha.id,p.id,j.id,{requestId:randomUUID(),retryConfirmed:true},'resume');
  assert.equal(result.status,'reviewable');await h.drain();assert.equal(h.calls.length,before);
  const d=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);assert.equal(d.revision,1);assert.equal(d.timeline.at(-1).kind,'revalidated');
  assert.equal((await f.database.query('SELECT status FROM speaking.authoring_calls WHERE id=$1',[callId])).rows[0].status,'invalid');
});

test('失败汇总修订传入原候选和校验意见，所选课程继续共享疑点处理依据',async t=>{
  const f=await accountFixture(t);let attempts=0;
  const h=await batchFixture(f,{pages:2,invoke:async args=>{
    if(args.input.workflow==='batch-scan')return{data:{summary:'自编对话',candidates:[],questions:[{question:'听力脚本未提供',pages:[1]}]},tokens:{input:1,output:1}};
    if(args.input.workflow==='batch-plan'){
      attempts++;const data=syntheticPlan([1,2]);
      if(attempts===1){data.directoryPages=[1];data.lessons[0].pages=[1];return{data,tokens:{input:1,output:1}};}
      assert.deepEqual(args.input.planRepair.candidate.directoryPages,[1]);assert.match(args.input.planRepair.issue,/内容推断/);
      assert.deepEqual(args.input.planRepair.missingPages,[2]);
      data.questionResolutions=[{questionId:args.input.scanQuestions[0].id,lessonIds:['lesson-1'],handling:'out_of_scope',reason:'只练习给定文字对话，不使用听力答案。',sourcePages:[1]}];
      return{data,tokens:{input:1,output:1}};
    }
  }});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.drain();
  let d=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);assert.equal(d.jobs[0].status,'failed');
  await h.batches.jobAction(f.owner.id,f.alpha.id,p.id,d.jobs[0].id,{requestId:randomUUID(),retryConfirmed:true},'resume');await h.drain();
  d=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);assert.equal(d.jobs[0].status,'reviewable');assert.equal(d.proposal.lessons[0].questions.length,0);
  const batch=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});
  const row=(await f.database.query('SELECT requirements FROM speaking.authoring_jobs WHERE batch_id=$1',[batch.id])).rows[0];
  assert.match(row.requirements.coursePlan.materialDecisions[0].reason,/不使用听力答案/);
  assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan').length,1);
});

test('失败指引区分当前片段与汇总，缺失诊断不猜原因，未知结果不诱导直接重试',()=>{
  const job={status:'failed',stage:'scan',cursor:7};const chunks=Array.from({length:8},()=>({pages:[47,48,49,50,51,52]}));
  assert.match(planFailureGuidance(job,chunks,null).reason,/未保存足够的具体原因/);
  const summary=planFailureGuidance({...job,stage:'synthesize'},chunks,{kind:'schema',reason:'secret'});
  assert.equal(summary.title,'拆课方案汇总未完成');assert.equal(summary.retryLabel,'重新汇总拆课方案');
  assert.doesNotMatch(summary.reason,/secret|来源第/);
  assert.equal(planFailureGuidance({...job,status:'unknown'},chunks,{kind:'schema'}),null);
});

test('片段校验记录受控字段名，不保存模型内容',()=>{
  const valid={summary:'摘要',candidates:[{title:'问候',pages:[1],goals:['问好'],note:''}],questions:[]};
  for(const [patch,path]of [[{summary:null},'scan.summary'],[{candidates:[{...valid.candidates[0],pages:[99]}]},'scan.candidates.pages'],[{candidates:[{...valid.candidates[0],note:42}]},'scan.candidates.note']]){
    assert.throws(()=>validateScan({...valid,...patch},[1]),e=>{const diagnostic=callDiagnostic(e);assert.equal(diagnostic.kind,'schema');assert.equal(diagnostic.field,path);assert.doesNotMatch(JSON.stringify(diagnostic),/问候|摘要/);return true;});
  }
});

test('PDF页序校验保留越界证据，不把书内页码或字符串自动转换为有效来源',()=>{
  const valid={summary:'摘要',candidates:[{title:'问候',pages:[47],goals:['问好'],note:''}],questions:[]};
  for(const [pages,issue,received]of [[[45,46],'outside',[45,46]],[[47,47],'duplicate',[47,47]],[['47'],'type',[]],[[],'empty',[]]]){
    assert.throws(()=>validateScan({...valid,candidates:[{...valid.candidates[0],pages}]},[47,48,49,50,51,52]),e=>{
      assert.deepEqual(callDiagnostic(e).pageReference,{issue,allowed:[47,48,49,50,51,52],received});return true;
    });
  }
  assert.deepEqual(validateScan(valid,[47,48,49,50,51,52]),valid);
  const prompt=authoringPrompt('understand',{workflow:'batch-scan',pages:[{number:47,text:'印刷页45'},{number:48,text:'印刷页46'}]});
  assert.match(prompt,/本段可用页序为 \[47,48\]/);assert.match(prompt,/书内页码/);assert.match(prompt,/goals 最多6条/);
  assert.doesNotMatch(prompt,/印刷页45/);
  assert.match(authoringPrompt('understand',{workflow:'batch-plan',pageIndex:[{number:47}]}),/可用页序为 \[47\]/);
});

test('历史调用恢复为时间线，不猜测旧调用页码、片段或模型细节',()=>{
  const jobs=[{id:'j',created_at:'2026-10-20T00:00:00Z',updated_at:'2026-10-20T00:04:00Z',status:'failed',outputs:{scans:[{private:'secret'}]}}];
  const calls=[{id:'c',plan_job_id:'j',status:'succeeded',created_at:'2026-10-20T00:01:00Z',finished_at:'2026-10-20T00:02:00Z'}];
  const timeline=planProgressTimeline(jobs,calls);
  assert.equal(timeline.length,4);assert.match(timeline[2].title,/历史记录/);
  assert.doesNotMatch(JSON.stringify(timeline),/secret|第 1 段/);
});

test('成果记录由保存的方案差异生成，修订不重复计算材料理解，失败候选不冒充成果',()=>{
  const before={id:'a',title:'问候',pages:[1],questions:['人物不明'],dialogueSuitable:true};
  const after={...before,pages:[1,2],questions:[]};
  const scans=[{summary:'不可直接展示的模型原文'}];
  const original={id:'original',base_revision:0,created_at:'2026-10-21T01:00:00Z',updated_at:'2026-10-21T01:10:00Z',status:'reviewable',outputs:{scans,candidate:{lessons:[before]}}};
  const revision={id:'revision',base_revision:1,updated_at:'2026-10-21T02:00:00Z',status:'adopted',outputs:{scans,existing:{lessons:[before]},candidate:{lessons:[after]},diff:[{before,after}],progressEvents:[{kind:'started',at:'2026-10-21T01:50:00Z',stage:'synthesize'}]}};
  const events=planProgressMilestones([revision,original],1);
  assert.equal(events.length,3);assert.equal(events[0].title,'材料理解完成');assert.equal(events[2].title,'拆课修改已采用');
  assert.match(events[2].detail,/1 节可进入制作。调整前可制作 0 节/);
  assert.match(events[2].changes[0],/页码由 1 调整为 1、2；待核对疑点由 1 项变为 0 项/);
  assert.doesNotMatch(JSON.stringify(events),/不可直接展示|开始汇总/);
  const failed=planProgressMilestones([{...original,status:'failed',outputs:{scans,failedResponse:{data:{lessons:[after]}}}}],2);
  assert.equal(failed.length,2);assert.equal(failed[1].title,'分析暂停');assert.ok(failed.every(e=>!e.id.endsWith(':result')));
});
