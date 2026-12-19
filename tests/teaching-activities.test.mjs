import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {validateProposal} from '../server/authoring-contract.mjs';
import {workflowInput} from '../server/authoring-workflow.mjs';
import {teachingActivities,teachingProgress,revisionScopes,revisionScopeRequest} from '../public/course-structure.js';
import {previewEvidence} from '../public/workspace-preview-report.js';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';

function proposal(){
  const pkg=visitingScene();
  return {schemaVersion:'course-proposal-v1',title:'做客课时',description:'完整做客经历',objectives:['完成交流'],learnerNotes:'基础英语',assumptions:[],
    activities:[{id:'visit',title:pkg.title,type:'dialogue',minutes:10,prerequisites:[],package:pkg}],
    samples:pkg.roles.filter(r=>r.playable).map(r=>({activityId:'visit',roleId:r.id,kind:'normal',inputs:pkg.turns.filter(t=>t.speakerRoleId===r.id).map(t=>t.text),expected:'完成角色目标'}))};
}

test('活动级修改只合并所选stage，丢弃模型对其他活动、人物和课时的改写',()=>{
  const base=proposal(),pkg=base.activities[0].package,stageId=pkg.stages[0].id,input=structuredClone(base),candidate=input.activities[0].package;
  input.title='越界标题';candidate.roles[0].nameZh='越界人物';candidate.fixed.complete='越界结束';candidate.stages[1].titleZh='越界活动';
  candidate.turns.find(t=>t.stageId===pkg.stages[1].id).text='越界台词';candidate.stages[0].contextZh='仅修订当前教学活动的说明。';
  candidate.turns[0].text+=' Please.';
  const out=validateProposal(input,pkg.sources,{existing:base,targetActivity:'visit',targetStage:stageId,generated:true}),edited=out.activities[0].package;
  assert.equal(out.title,base.title);assert.deepEqual(edited.roles,pkg.roles);assert.deepEqual(edited.fixed,pkg.fixed);assert.deepEqual(edited.stages.slice(1),pkg.stages.slice(1));
  assert.deepEqual(edited.turns.filter(t=>t.stageId!==stageId),pkg.turns.filter(t=>t.stageId!==stageId));
  assert.equal(edited.stages[0].contextZh,candidate.stages[0].contextZh);assert.equal(edited.turns[0].text,candidate.turns[0].text);
  for(const r of pkg.roles){const before=base.samples.find(s=>s.roleId===r.id),after=out.samples.find(s=>s.roleId===r.id);assert.equal(after.expected,before.expected);}
  assert.equal(base.title,'做客课时');assert.notEqual(pkg.turns[0].text,candidate.turns[0].text);
});

test('局部增补目标练习和原样提交都保留交错的材料事实、短语词表及各角色的自定义预演输入',()=>{
  const base=proposal(),pkg=base.activities[0].package;
  pkg.facts=['arrival','drinks','arrival'].map((phase,i)=>({
    id:'f'+i,phase,textEn:pkg.turns.find(t=>t.stageId===phase).text,certainty:'simulation',sourceIds:pkg.stages[0].sourceIds
  }));
  pkg.outputVocabulary=['Come on in','Thank you','Welcome'];
  for(const sample of base.samples)sample.inputs=sample.inputs.map((_,i)=>'Custom sample '+i);
  const validate=input=>validateProposal(input,pkg.sources,{existing:base,targetActivity:'visit',targetStage:'arrival',generated:true});
  assert.deepEqual(validate(base),base);
  const input=structuredClone(base);
  input.activities[0].package.turns[1].goal.practice=arrivalPractice();
  assert.deepEqual(validate(input),input);
});

test('同一活动调整台词和次序时，未改写的预演输入随原话轮移动，只补新词',()=>{
  const base=proposal(),pkg=base.activities[0].package,role=pkg.turns[0].speakerRoleId;
  pkg.outputVocabulary=['Come on in','Thank you','Welcome'];
  const sample=base.samples.find(s=>s.roleId===role);
  sample.inputs[0]='Come inside.';
  sample.inputs[1]='Another example.';
  const input=structuredClone(base),turns=input.activities[0].package.turns;
  const i=turns.findIndex((t,i)=>i>0&&t.speakerRoleId===role&&t.stageId==='arrival');
  assert.ok(i>0);
  turns[i].text+=' Wonderful!';
  [turns[0],turns[i]]=[turns[i],turns[0]];
  const result=validateProposal(input,pkg.sources,{existing:base,targetActivity:'visit',targetStage:'arrival',generated:true});
  assert.deepEqual(result.activities[0].package.outputVocabulary,[...pkg.outputVocabulary,'Wonderful']);
  assert.deepEqual(result.samples.find(s=>s.roleId===role).inputs.slice(0,2),[turns[0].text,'Come inside.']);
  assert.deepEqual(result.samples.filter(s=>s.roleId!==role),base.samples.filter(s=>s.roleId!==role));
});

test('局部修改不能删除活动、盗用其他活动话轮id、变更来源或引用不存在的范围',()=>{
  const base=proposal(),pkg=base.activities[0].package,stageId=pkg.stages[0].id,options={existing:base,targetActivity:'visit',targetStage:stageId};
  for(const mutate of [p=>p.activities[0].package.stages.shift(),p=>p.activities[0].package.turns[0].id=pkg.turns.find(t=>t.stageId!==stageId).id,p=>p.activities[0].package.turns[0].sourceIds=['unknown']]){
    const input=structuredClone(base);mutate(input);assert.throws(()=>validateProposal(input,pkg.sources,options));
  }
  for(const bad of [{targetActivity:'visit',targetStage:'unknown'},{targetActivity:'unknown',targetStage:stageId},{targetStage:stageId}])assert.throws(()=>validateProposal(base,pkg.sources,{existing:base,...bad}),{code:'AUTHORING_INVALID'});
});

test('教学活动进度只统计所选角色的目标，跳过、帮助、其他人物发言均不补写完成',()=>{
  const pkg=visitingScene(),own=pkg.turns.filter(t=>t.speakerRoleId==='guest'),completed=own[0].id,skipped=own[1].id;
  const view={learnerRoleId:'guest',step:own[2].id,completedGoals:[completed],skipped:[skipped]},progress=teachingProgress(pkg,view);
  assert.equal(progress.currentTeachingActivityId,own[2].stageId);assert.equal(progress.teachingActivities.flatMap(a=>a.goals).length,own.length);
  assert.deepEqual(progress.teachingActivities.flatMap(a=>a.goals).filter(g=>g.completed).map(g=>g.id),[completed]);
  assert.ok(progress.teachingActivities.flatMap(a=>a.goals).find(g=>g.id===skipped).skipped);
  assert.deepEqual(teachingProgress({schemaVersion:'oral-task-package-v2'},view),{});
  assert.deepEqual(teachingProgress(pkg,{step:own[0].id}),{}); // never infer all roles as the learner
  assert.equal(teachingProgress(pkg,{...view,step:'done'}).currentTeachingActivityId,null);
});

test('修改入口、提示语及整课报告使用同一个stage标识，报告只关联原有目标证据',()=>{
  const base=proposal(),pkg=base.activities[0].package,stage=pkg.stages[1],goal=pkg.turns.find(t=>t.stageId===stage.id&&t.speakerRoleId==='guest');
  const scope=revisionScopes(base).find(([value])=>value===`visit::${stage.id}`);assert.match(scope[1],/活动 2/);assert.match(revisionScopes(base)[0][1],/本课时/);
  const request=revisionScopeRequest(scope[0]);assert.deepEqual(request,{targetActivity:'visit',targetStage:stage.id});
  const input=workflowInput({sources:pkg.sources},{targetStage:stage.id},{base},'generate','visit');assert.equal(input.targetStage,stage.id);assert.deepEqual(input.teachingScope,stage);
  const report=previewEvidence({learnerRoleId:'guest',completionEvidence:[{id:goal.id,title:goal.goal.labelZh,completed:false,evidence:[]}]},base.activities[0]);
  assert.equal(report.goals[0].teachingActivityId,stage.id);assert.equal(report.goals[0].teachingActivityTitle,stage.titleZh);assert.equal(report.completed,0);assert.equal(report.activities.length,pkg.stages.length);
  assert.equal(teachingActivities(pkg).length,pkg.stages.length);
});

test('真实制作接口持久保存活动范围，接续沿用范围，新整课修改不会继承旧活动范围',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const c=await h.make(),d=c.draft,stage=d.proposal.activities[0].package.stages[0];
  const create=extra=>h.authoring.create(c.actor.id,c.tenant,{requestId:randomUUID(),selectionId:c.selection.id,draftId:d.id,revision:d.revision,feedback:'只优化当前活动',...extra});
  await assert.rejects(create({targetActivity:'first',targetStage:'missing'}),{code:'AUTHORING_INVALID'});
  const j=await create({targetActivity:'first',targetStage:stage.id});assert.equal(j.targetStage,stage.id);
  await h.authoring.runNext();await h.authoring.runNext();
  const result=await h.authoring.get(c.actor.id,c.tenant,j.id);assert.equal(result.targetStage,stage.id);assert.equal(result.status,'reviewable');
  assert.deepEqual(result.candidate,d.proposal); // fixture only changes out-of-scope title
  const stored=(await f.database.query('SELECT requirements FROM speaking.authoring_jobs WHERE id=$1',[j.id])).rows[0];assert.equal(stored.requirements.targetStage,stage.id);
  const row=(await f.database.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[j.id])).rows[0];
  row.outputs.generate.activities[0].package.stages[2].contextZh='此前候选已经完成的活动修改。';
  await f.database.query("UPDATE speaking.authoring_jobs SET status='needs_revision',outputs=$2::jsonb WHERE id=$1",[j.id,JSON.stringify(row.outputs)]);
  await assert.rejects(h.authoring.resume(c.actor.id,c.tenant,j.id,{targetActivity:'first',targetStage:'missing',feedback:'仅调整饮料',retryConfirmed:true}),{code:'AUTHORING_INVALID'});
  const resumed=await h.authoring.resume(c.actor.id,c.tenant,j.id,{targetActivity:'first',targetStage:d.proposal.activities[0].package.stages[1].id,feedback:'仅调整饮料',retryConfirmed:true});
  assert.equal(resumed.targetStage,d.proposal.activities[0].package.stages[1].id);
  await h.authoring.runNext();await h.authoring.runNext();
  const latest=await h.authoring.get(c.actor.id,c.tenant,j.id);assert.equal(latest.candidate.activities[0].package.stages[2].contextZh,'此前候选已经完成的活动修改。');
  await h.authoring.adopt(c.actor.id,c.tenant,j.id,{revision:d.revision});
  const next=await h.authoring.getDraft(c.actor.id,c.tenant,d.id);assert.equal(next.revision,2);
  const whole=await create({revision:next.revision});assert.equal(whole.targetStage,null);
});
