import test from 'node:test';
import assert from 'node:assert/strict';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {validateWorkflowStage,workflowInput} from '../server/authoring-workflow.mjs';
import {courseFailureGuidance} from '../server/course-failure-guidance.mjs';
import {callDiagnostic} from '../server/authoring-call-diagnostics.mjs';
import {recoverySummary,productionHint} from '../public/workspace-course-state.js';
import {authoringPrompt} from '../server/authoring-provider.mjs';
import {visitingFamilyProposal} from './helpers/scene-roles.mjs';

test('invalid task types produce an actionable internal rule without leaking model content',()=>{
 const candidate=syntheticProposal();candidate.activities[0].package.tasks[0].type='role_play';
 assert.throws(()=>validateWorkflowStage('generate',candidate,[{id:'page-1',kind:'self-authored'}]),e=>{
  assert.equal(e.validationPath,'proposal.package.tasks');assert.match(e.message,/information_gap/);
  assert.equal(callDiagnostic(e).field,'proposal.package.tasks');return true;
 });
 assert.equal(callDiagnostic({code:'INVALID_COURSE',validationPath:'private material secret'}).field,undefined);
});
test('legacy failures admit missing detail; retained failures guide repair and review accurately',()=>{
 const legacy={status:'failed',stage:'generate',outputs:{understand:{}}};
 let guidance=courseFailureGuidance(legacy,{kind:'schema'});assert.match(guidance.detail,/旧记录未保留/);assert.match(guidance.nextStep,/无需重新上传/);
 const retained={...legacy,outputs:{...legacy.outputs,failedResponse:{stage:'generate',data:{private:'source'},field:'proposal.package.goals',rule:'rule'}}};
 guidance=courseFailureGuidance(retained,{kind:'schema'});assert.match(guidance.detail,/目标、帮助/);assert.equal(guidance.action,'修复并继续');assert.doesNotMatch(JSON.stringify(guidance),/private|source/);
 const summary=recoverySummary({...retained,guidance});assert.equal(summary.nextStep,guidance.nextStep);assert.equal(summary.action,'修复并继续');
 const review=courseFailureGuidance({...legacy,stage:'review'},{kind:'schema'});assert.match(review.saved,/课程候选已保存/);assert.doesNotMatch(review.saved,/尚未完成：课程生成/);
 assert.equal(workflowInput({}, {},retained.outputs,'review').structureRepair,undefined);
});
test('production and review pauses explain current work and give the next action',()=>{
 assert.match(productionHint({status:'running',stage:'generate',review:{ready:false}}),/根据检查结果修正/);
 assert.equal(productionHint({status:'failed',stage:'generate'}),'');
 const state=recoverySummary({status:'needs_revision',stage:'review'});
 assert.equal(state.action,'处理意见并修改');assert.match(state.nextStep,/填写处理意见/);assert.match(state.nextStep,/不会直接发布/);
});

test('提议目标的错误类型与缺失概念分别定位，旧失败记录恢复时也携带精确修正依据',()=>{
 const sources=[{id:'page-1',kind:'self-authored'}],candidate=syntheticProposal(sources);
 const goal=candidate.activities[0].package.tasks[0].goals[0];
 goal.expectedIntent='proposal';goal.completionCheck={speechAct:'proposal'};
 let issues;
 assert.throws(()=>validateWorkflowStage('generate',candidate,sources),e=>{
  issues=e.validationIssues;assert.equal(e.validationPath,'proposal.package.goals');
  assert.ok(issues.some(x=>x.path==='activities.0.package.tasks.0.goals.0.expectedIntent'));
  assert.ok(issues.some(x=>x.path==='activities.0.package.tasks.0.goals.0.completionCheck'&&x.rule.includes('concepts')));return true;
 });
 const failure={stage:'generate',data:candidate,field:'proposal.package.goals',rule:'旧笼统错误'},outputs={understand:{},failedResponse:failure};
 const before=JSON.stringify(candidate),input=workflowInput({sources},{},outputs,'generate');
 assert.deepEqual(input.structureRepair.validationIssues,issues);
 assert.equal(JSON.stringify(candidate),before,'rechecking never changes the retained candidate');
 const guidance=courseFailureGuidance({status:'failed',stage:'generate',outputs,source_snapshot:{sources}},{kind:'schema'});
 assert.match(guidance.detail,/第 1 个场景、第 1 个任务/);assert.match(guidance.detail,/对话类型/);assert.match(guidance.detail,/完成条件/);
 assert.doesNotMatch(guidance.detail,/expectedIntent|speechAct|concepts/);
 goal.expectedIntent='answer';
 assert.throws(()=>validateWorkflowStage('generate',candidate,sources),e=>e.validationIssues.some(x=>x.path.endsWith('completionCheck')));
 goal.completionCheck.concepts=[{id:'target',terms:['drawing']}];
 assert.doesNotThrow(()=>validateWorkflowStage('generate',candidate,sources));
 const prompt=authoringPrompt('generate');assert.match(prompt,/expectedIntent 只能是 answer 或 question/);assert.match(prompt,/不能只有 speechAct/);
});

test('角色切换失败改为重建目标场景人物安排，最新人工意见优先，不能只改学生角色标签凑过检查',()=>{
  const sources=[{id:'page-1',kind:'self-authored'}],base=visitingFamilyProposal(),candidate=structuredClone(base);
  candidate.activities[0].package.tasks[1].learnerRoleZh='主人';
  const failure={stage:'generate',data:candidate,field:'proposal',rule:'旧笼统错误'},outputs={base,generate:base,failedResponse:failure};
  const feedback='妈妈先说 Nice to meet you，客人再回复 Nice to meet you, too。';
  const input=workflowInput({sources},{feedback},outputs,'generate','first');
  assert.equal(input.structureRepair.strategy,'rebuild-scene-roles');
  assert.equal(input.requirements.feedback,feedback);assert.equal(input.targetActivity,'first');
  const issue=input.structureRepair.validationIssues.find(x=>x.code==='LEARNER_ROLE_CHANGED');
  assert.equal(issue.expectedRoleZh,'客人');assert.equal(issue.actualRoleZh,'主人');
  const prompt=authoringPrompt('generate',input);
  assert.match(prompt,/最新.*人工修改要求.*优先/);assert.match(prompt,/不能只改.*角色名称/);
  assert.match(prompt,/整体重建.*人物方案.*任务/);assert.match(prompt,/AI.*主人.*妈妈/);
  assert.match(prompt,/不能强行让学生.*换身份/);
  assert.equal(JSON.stringify(outputs.failedResponse),JSON.stringify(failure),'构造修复请求不改写失败证据');
  const ordinary=syntheticProposal(sources);ordinary.activities[0].package.tasks[0].type='invalid';
  const plain=workflowInput({sources},{},{failedResponse:{stage:'generate',data:ordinary}},'generate');
  assert.equal(plain.structureRepair.strategy,undefined,'非人物错误维持原来的结构修复路径');
});
