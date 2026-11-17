import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { syntheticConfig,syntheticResult,insertSyntheticAttempt } from './helpers/feedback.mjs';
import { syntheticDiagnosticAssessor } from './helpers/diagnostics.mjs';
import { createServiceUsage } from '../server/service-usage.mjs';
import { safeAssessmentDiagnostic,assessmentDiagnosticView } from '../server/assessment-diagnostics.mjs';
import { summarizeLearningReport } from '../server/learning-feedback.mjs';
import { createInstitutionLearning } from '../server/institution-learning.mjs';
import { loadConfig } from '../server/providers.mjs';
import { projectTencentResult } from '../server/pronunciation-tencent.mjs';

test('诊断只保留白名单代码与有界数字；任意正文、伪造字段和类型不进入记录',()=>{
  const base={version:1,outcome:'unknown',reason:'timeout',stage:'handshake'};
  assert.deepEqual(safeAssessmentDiagnostic({...base,message:'private',transcript:'private',providerCode:'4002 private',audioBytesSent:960001}),base);
  assert.equal(safeAssessmentDiagnostic({...base,reason:'private-key'}),null);
  assert.equal(safeAssessmentDiagnostic({...base,reason:{toString:()=> 'timeout',secret:'private'}}),null);
  assert.equal(safeAssessmentDiagnostic({...base,stage:'__proto__'}),null);
  assert.equal(assessmentDiagnosticView(null,{status:'pending',expiresAt:new Date(1000)},2000).title,'未记录终态，结果未知');
  const validation={version:1,outcome:'unassessable',reason:'invalid-assessment',stage:'validation'};
  const details={validationCode:'word-score',field:'PronAccuracy',valueType:'number',observedValue:101,wordIndex:0,wordCount:1,audioDurationMs:3000};
  assert.deepEqual(safeAssessmentDiagnostic({...validation,...details,raw:'private',Word:'private'}),{...validation,...details});
  assert.deepEqual(safeAssessmentDiagnostic({...validation,validationCode:'private',field:'private',valueType:'private',observedValue:'private',wordIndex:-1,wordCount:501,audioDurationMs:30001}),validation);
  assert.deepEqual(safeAssessmentDiagnostic({...base,...details}),base);
});

test('I6 平台评测诊断、账单未知与师生报告边界（合成供应商）',async t=>{
  const f=await accountFixture(t);let clock=Date.now(),kind='success',calls=0;
  const l=await seedLearning(f,{now:()=>clock,pronunciation:{config:syntheticConfig,normalize:async a=>a,assessorFactory:async()=>({assess:async(pcm,options)=>{
    calls++;
    if(kind==='success')return syntheticResult();
    if(kind==='unassessable')return {status:'unassessable',segments:[],issues:['no-match'],endReason:'session-stopped'};
    if(kind==='invalid-result')return {status:'assessed',segments:[],message:'private-response-body'};
    if(kind==='invalid-field')return projectTencentResult({PronAccuracy:101,PronFluency:0.9,Words:[{Word:'Hello',MatchTag:0,PronAccuracy:75,MemBeginTime:-1,MemEndTime:-1}]},3,{mode:'sentence'});
    if(kind==='spoofed')throw Object.assign(Error('private-exception signed-url'),{diagnostic:{reason:'unauthorized',providerCode:4002,stage:'handshake',audioBytesSent:0}});
    return (await syntheticDiagnosticAssessor(kind)).assess(pcm,options);
  }})}});
  const p=l.principal,view=await l.learning.start(p,{taskId:l.task.id,requestId:randomUUID()}),usage=createServiceUsage(f.database,{now:()=>clock});
  const run=async next=>{
    kind=next;const input=await insertSyntheticAttempt(f.database,f.alpha.id,view.id),feedback=await l.learning.assess(p,view.id,input);
    const id=(await f.database.query('SELECT usage_id FROM speaking.learning_assessments WHERE id=$1',[feedback.id])).rows[0].usage_id;
    const row=(await usage.read(f.platform.id,f.alpha.id)).rows.find(r=>r.id===id);
    return {input,feedback,row};
  };
  await t.test('成功、无法评测与无效响应独立记录；有响应不等于评分成功',async()=>{
    for(const [mode,outcome,reason] of [['success','succeeded','assessed'],['unassessable','unassessable','no-match'],['invalid-result','unknown','invalid-assessment']]) {
      const {feedback,row}=await run(mode);assert.equal(feedback.status,outcome);assert.equal(row.status,'responded');
      assert.equal(row.assessmentDiagnostic.reason,reason);assert.equal(row.actualCny,null);assert.equal(row.assessmentDiagnostic.attention,outcome!=='succeeded');
      if(outcome!=='succeeded')assert.equal('accuracy' in feedback,false);
    }
  });
  await t.test('真实适配器安全错误被保留；超时、中断、拒绝不重发不重复占用',async()=>{
    for(const mode of ['unauthorized','timeout','connection-closed','invalid-response']) {
      const {input,feedback,row}=await run(mode),before=await usage.read(f.platform.id,f.alpha.id),count=calls;
      assert.equal(feedback.status,'unknown');assert.equal(row.assessmentDiagnostic.reason,mode);assert.equal(row.actualCny,null);assert.equal(row.estimatedCny,null);
      assert.equal(row.assessmentDiagnostic.stage,'handshake');
      if(mode==='unauthorized')assert.equal(row.assessmentDiagnostic.providerCode,4002);
      assert.equal((await l.learning.assess(p,view.id,input)).id,feedback.id);
      const after=await usage.read(f.platform.id,f.alpha.id);assert.equal(calls,count);assert.equal(after.totals.calls,before.totals.calls);assert.deepEqual(after.periods,before.periods);
    }
  });
  await t.test('伪造 error.diagnostic 不被信任；数据库和平台响应无原始异常或录音文本',async()=>{
    const {row}=await run('spoofed');assert.equal(row.assessmentDiagnostic.reason,'request-failed');assert.equal(row.assessmentDiagnostic.providerCode,undefined);
    const stored=await f.database.query('SELECT metrics FROM speaking.provider_usage');
    for(const value of [stored,await usage.read(f.platform.id,f.alpha.id)])for(const forbidden of ['private-','signed-url','I like apples','synthetic-only','base64'])assert.equal(JSON.stringify(value).includes(forbidden),false);
  });
  await t.test('只有平台可见；教师报告失败独立计数且没有诊断或内部费用',async()=>{
    for(const actor of [f.teacher.id,f.owner.id,f.student.id])await assert.rejects(usage.read(actor,f.alpha.id),e=>e.code==='PLATFORM_REQUIRED');
    const rows=await l.catalog.results(f.teacher.id,f.alpha.id,view.taskId),report=summarizeLearningReport(rows),student=await l.learning.get(p,view.id);
    assert.equal(report.assessed,1);assert.equal(report.unavailable,7);
    for(const value of [rows,report,student,await f.tenants.listAudit(f.owner.id,f.alpha.id)])for(const key of ['assessmentDiagnostic','providerCode','audioBytesSent','tencent','reservedCny','private-'])assert.equal(JSON.stringify(value).includes(key),false);
    assert.equal((await usage.read(f.platform.id,f.beta.id)).rows.length,0);
  });
  await t.test('适配器字段校验诊断保存到平台，学习反馈不暴露内部字段',async()=>{
    const {feedback,row}=await run('invalid-field');
    assert.equal(feedback.status,'unassessable');assert.equal(row.assessmentDiagnostic.validationCode,'sentence-score');
    assert.equal(row.assessmentDiagnostic.field,'PronAccuracy');assert.equal(row.assessmentDiagnostic.observedValue,101);
    for(const value of [feedback,await l.learning.get(p,view.id)])for(const key of ['validationCode','observedValue','PronAccuracy'])assert.equal(JSON.stringify(value).includes(key),false);
  });
  await t.test('结果写入失败与取消均保留独立原因，失败不影响已保存对话',async()=>{
    let failWrite=true;
    const database={query:(...args)=>f.database.query(...args),transaction:work=>f.database.transaction(tx=>work({query:(sql,args)=>{
      if(failWrite&&sql.startsWith('UPDATE speaking.learning_assessments SET status=$3,result=')){failWrite=false;throw Error('private-database-detail');}
      return tx.query(sql,args);
    }}))};
    const pronunciation={config:syntheticConfig,normalize:async a=>a,assessorFactory:async()=>({assess:async()=>syntheticResult()})};
    const failing=createInstitutionLearning(database,{now:()=>clock,enabled:true,preview:true,config:loadConfig({}),pronunciation});
    const before=await l.learning.get(p,view.id),input=await insertSyntheticAttempt(f.database,f.alpha.id,view.id);
    const feedback=await failing.assess(p,view.id,input);assert.equal(feedback.status,'unknown');
    const diagnostic=(await usage.read(f.platform.id,f.alpha.id)).rows.find(r=>r.assessmentDiagnostic?.reason==='save-failed');
    assert.ok(diagnostic);assert.equal(diagnostic.status,'responded');assert.equal(diagnostic.actualCny,null);
    const controller=new AbortController();
    const canceled=createInstitutionLearning(f.database,{now:()=>clock,enabled:true,preview:true,config:loadConfig({}),pronunciation:{...pronunciation,assessorFactory:async()=>({assess:async()=>{controller.abort();throw Error('private-cancel-detail');}})}});
    assert.equal((await canceled.assess(p,view.id,await insertSyntheticAttempt(f.database,f.alpha.id,view.id),controller.signal)).status,'unknown');
    assert.ok((await usage.read(f.platform.id,f.alpha.id)).rows.some(r=>r.assessmentDiagnostic?.reason==='canceled'));
    const after=await l.learning.get(p,view.id);assert.equal(after.status,before.status);assert.equal(after.revision,before.revision);
  });
  await t.test('旧记录不推测原因，处理中与超期未记终态分开，重复关联不放大用量行数',async()=>{
    const {feedback,row}=await run('success');
    await f.database.query("UPDATE speaking.provider_usage SET metrics='{}' WHERE id=$1",[row.id]);
    const read=async()=>(await usage.read(f.platform.id,f.alpha.id)).rows.find(r=>r.id===row.id).assessmentDiagnostic;
    assert.equal((await read()).attention,false);
    await f.database.query("UPDATE speaking.learning_assessments SET status='pending',result=NULL WHERE id=$1",[feedback.id]);
    assert.equal((await read()).outcome,'pending');clock+=60_000;
    assert.equal((await read()).outcome,'unrecorded');assert.equal((await read()).reason,undefined);
    const before=(await usage.read(f.platform.id,f.alpha.id)).rows.length;
    await f.database.query(`INSERT INTO speaking.learning_assessments SELECT $1,tenant_id,session_id,$2,reference_text,original_text,score_version,fingerprint,reservation_id,usage_id,'pending',NULL,created_at,expires_at FROM speaking.learning_assessments WHERE id=$3`,[randomUUID(),randomUUID(),feedback.id]);
    assert.equal((await usage.read(f.platform.id,f.alpha.id)).rows.length,before);
  });
});
