import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createInstitutionLearning} from '../server/institution-learning.mjs';
import {validateWorkflowStage} from '../server/authoring-workflow.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {skipMissingArt} from './helpers/art-preparation.mjs';

test('新版制作拒绝固定角色碎片格式，不能靠旧格式绕过完整情境检查',()=>{
  const old=syntheticProposal();assert.throws(()=>validateWorkflowStage('generate',old,old.activities[0].package.sources,{},undefined,{courseFormat:'complete-scene-v1'}),{code:'AUTHORING_INVALID'});
  for(const candidate of [null,{activities:null},{activities:[null]}])assert.throws(()=>validateWorkflowStage('generate',candidate,[],{},undefined,{courseFormat:'complete-scene-v1'}),{code:'AUTHORING_INVALID'});
});

test('整课生成、全部角色预演、审核发布和学生角色选择使用同一情境，记录和完成证据按本次身份隔离',async t=>{
  const f=await accountFixture(t);let spoken='',holdStart=false,releaseStart,markStarted;const transportCalls=[];
  const started=new Promise(resolve=>{markStarted=resolve;}),startReleased=new Promise(resolve=>{releaseStart=resolve;});
  const h=await publicationFixture(f,{scene:true,previewOptions:previewRuntimeOptions({asrText:()=>spoken,goalExamples:Object.fromEntries(visitingScene().turns.map(t=>[t.id,t.text])),onCall:x=>transportCalls.push(x),beforeCall:async()=>{if(holdStart){holdStart=false;markStarted();await startReleased;}}})});t.after(()=>h.close());
  const course=await h.make(),d=course.draft,actor=course.actor.id,tenant=course.tenant,scene=d.proposal.activities[0].package;
  assert.equal(scene.schemaVersion,'oral-scene-package-v1');assert.equal(d.previewProgress[0].roles.length,3);assert.equal(d.previewProgress[0].completed,false);
  const before=transportCalls.length;
  await assert.rejects(h.authoring.preview(actor,tenant,d.id,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()}),{code:'SCENE_ROLE_REQUIRED'});
  assert.equal(transportCalls.length,before,'未选角色不启动付费服务');
  await skipMissingArt(h.db,d.id);
  holdStart=true;const startInput={revision:1,activityId:'first',roleId:'guest',confirmed:true,requestId:randomUUID()},pending=h.authoring.preview(actor,tenant,d.id,startInput);
  await started;
  try{await assert.rejects(h.authoring.preview(actor,tenant,d.id,startInput),{code:'REQUEST_UNCERTAIN'});await assert.rejects(h.authoring.preview(actor,tenant,d.id,{...startInput,roleId:'host'}),{code:'AUTHORING_CHANGED'});}finally{releaseStart();}
  const opening=await pending;assert.equal(opening.practiceView.roleCast.learner.id,'guest');
  const callCount=transportCalls.length;assert.equal((await h.authoring.preview(actor,tenant,d.id,startInput)).id,opening.id);assert.equal(transportCalls.length,callCount);
  for(const role of scene.roles){
    spoken=scene.turns.find(x=>x.speakerRoleId===role.id).text;
    const p=await h.preview(course,'first',role.id);assert.equal(p.verification.complete,true,JSON.stringify({role:role.id,verification:p.verification,status:p.status,evidence:p.practiceView.completionEvidence,response:p.response}));assert.equal(p.practiceView.roleCast.learner.id,role.id);
    const progress=await h.authoring.getDraft(actor,tenant,d.id);assert.equal(progress.previewProgress[0].roles.find(r=>r.id===role.id).completed,true);
    if(!progress.previewProgress[0].completed)await assert.rejects(h.publication.submit(actor,tenant,d.id,h.submission(1)),{code:'CONTENT_PREVIEW_REQUIRED'});
  }
  const submitted=await h.approve(course),release=await h.publication.publish(f.owner.id,tenant,d.id,h.publishInput(1,submitted.reviewId,tenant));
  const l=await seedLearning(f);t.after(()=>l.learning.close());
  const task=await l.catalog.assign(f.teacher.id,tenant,{classId:l.group.id,publicationId:release.publicationId,activityIds:['first'],studentIds:null,title:'到朋友家做客',dueAt:null,suitableConfirmed:true,requestId:randomUUID()});
  const list=await l.learning.list(l.principal);assert.deepEqual(list.tasks.find(x=>x.id===task.id).progress.activities[0].roles.map(r=>r.id),['host','guest','mum']);
  await assert.rejects(l.learning.start(l.principal,{taskId:task.id,activityId:'first',requestId:randomUUID()}),{code:'SCENE_ROLE_REQUIRED'});
  const requestId=randomUUID();let view=await l.learning.start(l.principal,{taskId:task.id,activityId:'first',roleId:'guest',requestId});
  await assert.rejects(l.learning.start(l.principal,{taskId:task.id,activityId:'first',roleId:'host',requestId}),{code:'REQUEST_CONFLICT'});
  await assert.rejects(l.learning.start(l.principal,{taskId:task.id,activityId:'first',roleId:'host',requestId:randomUUID()}),{code:'PRACTICE_IN_PROGRESS'});
  const restart=createInstitutionLearning(f.database,{enabled:true,preview:true});t.after(()=>restart.close());
  const restored=await restart.get(l.principal,view.id);assert.equal(restored.roleCast.learner.id,'guest');
  assert.equal(restored.currentTeachingActivityId,scene.turns.find(t=>t.speakerRoleId==='guest').stageId);
  assert.equal(restored.teachingActivities.length,scene.stages.length);
  for(const turn of scene.turns.filter(x=>x.speakerRoleId==='guest'))view=await l.learning.action(l.principal,view.id,'submit',{revision:view.revision,requestId:randomUUID(),text:turn.text});
  assert.equal(view.status,'completed');assert.equal(view.taskComplete,true);assert.equal(view.completionEvidence.length,scene.turns.filter(x=>x.speakerRoleId==='guest').length);
  assert.equal(view.currentTeachingActivityId,null);assert.ok(view.teachingActivities.flatMap(a=>a.goals).every(g=>g.completed));
  const saved=(await f.database.query('SELECT public_view FROM speaking.learning_sessions WHERE id=$1',[view.id])).rows[0].public_view;
  assert.equal(saved.teachingActivities.length,scene.stages.length);
  // Older cached student results are enriched from their own fixed version.
  delete saved.teachingActivities;await f.database.query('UPDATE speaking.learning_sessions SET public_view=$2::jsonb WHERE id=$1',[view.id,JSON.stringify(saved)]);
  const results=await l.catalog.results(f.teacher.id,tenant,task.id),reported=results.find(r=>r.id===view.id);
  assert.equal(reported.result.teachingActivities.length,scene.stages.length);assert.ok(reported.result.teachingActivities.flatMap(a=>a.goals).every(g=>g.completed));
  assert.equal(reported.course_definition,undefined);
  const history=view.conversation.filter(x=>x.role==='user');assert.ok(history.every(x=>x.dialogue.speakerRoleId==='guest'));
  const goal=scene.turns.filter(t=>t.speakerRoleId==='guest')[2];
  assert.ok(view.goalPractice.canStart);
  const drill=await l.learning.start(l.principal,{taskId:task.id,activityId:'first',requestId:randomUUID(),retry:{sessionId:view.id,goalId:goal.id}});
  assert.equal(drill.learnerRoleId,'guest');
  assert.deepEqual(drill.teachingActivities.flatMap(a=>a.goals.map(g=>g.id)),[goal.id]);
  const typed=await l.learning.action(l.principal,drill.id,'submit',{requestId:randomUUID(),revision:drill.revision,text:goal.text});
  assert.equal(typed.learningReview.counts.typed,1);
  assert.equal(typed.learningReview.counts.independent,0);
  assert.equal(typed.taskComplete,false);
  assert.equal(typed.taskProgress.completedActivities,1);
  assert.equal(typed.taskProgress.activities[0].attempts,1);
  const again=await l.learning.start(l.principal,{taskId:task.id,activityId:'first',roleId:'host',requestId:randomUUID()});assert.notEqual(again.id,view.id);assert.equal(again.progress.current,0);assert.equal(again.roleCast.learner.id,'host');
});
