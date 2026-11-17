import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { activityFixture } from './helpers/activity-fixture.mjs';
import { createInstitutionLearning } from '../server/institution-learning.mjs';
import { summarizeLearningReport } from '../server/learning-feedback.mjs';
import { createFamilyLearning } from '../server/family-learning.mjs';
import { createGuardianLinks } from '../server/guardian-links.mjs';
import { createProvider } from '../server/providers.mjs';
import { syntheticAudio,syntheticConfig,syntheticResult } from './helpers/feedback.mjs';

const fails=(work,code)=>assert.rejects(work,e=>e.code===code);
test('I8a4 published activities, prerequisites, attempts, fixed versions and revoke',async t=>{
  const f=await accountFixture(t),l=await activityFixture(f);t.after(()=>l.close());const{catalog,learning,principal:p,h}=l;let task,first,second,historicalOpen;
  await t.test('select subset, explicit prerequisites, scope and idempotent assignment',async()=>{
    await fails(catalog.assign(f.teacher.id,f.alpha.id,l.input([])),'INVALID_ACTIVITIES');await fails(catalog.assign(f.teacher.id,f.alpha.id,l.input(['activity-2'])),'ACTIVITY_PREREQUISITES');
    const one=await catalog.assign(f.teacher.id,f.alpha.id,l.input(['first'])),view=await l.complete(await l.start(one,'first'));
    assert.equal(view.taskComplete,true);assert.equal(view.taskProgress.totalActivities,1);assert.equal(view.taskProgress.completed,true);assert.equal(view.outcome.spoken,0);assert.equal(view.feedback.length,0);assert.equal(view.completionEvidence[0].evidence[0].text,'The robot is drawing.');
    const input=l.input();task=await catalog.assign(f.teacher.id,f.alpha.id,input);assert.deepEqual(await catalog.assign(f.teacher.id,f.alpha.id,input),task);await fails(catalog.assign(f.teacher.id,f.alpha.id,{...input,title:'changed'}),'REQUEST_CONFLICT');
    await assert.rejects(catalog.assign(f.other.id,f.beta.id,{...input,classId:l.group.id}));await fails(l.start(task,'activity-2'),'ACTIVITY_LOCKED');await fails(l.start(task,'outside'),'ACTIVITY_REQUIRED');
    const versions=(await f.database.query('SELECT version_id FROM speaking.publication_activity_versions WHERE publication_id=$1',[l.release.publicationId])).rows;
    for(const v of versions)await fails(catalog.assign(f.teacher.id,f.alpha.id,{classId:l.group.id,versionId:v.version_id,title:'bypass',studentIds:null}),'COURSE_NOT_FOUND');
    assert.equal((await catalog.versions(f.platform.id)).some(v=>versions.some(a=>a.version_id===v.id)),false);
  });
  await t.test('A completion survives B pause, restart and single incomplete attempt; full selected set controls report',async()=>{
    first=await l.complete(await l.start(task,'first'));const firstAt=first.taskProgress.activities[0].firstCompletedAt;assert.equal(first.taskProgress.completed,false);
    second=await l.start(task,'activity-2');second=await l.act(second,'submit','The robot is drawing.');
    const resumed=await l.start(task,'activity-2');assert.equal(resumed.id,second.id);assert.equal(resumed.revision,second.revision);
    const restarted=createInstitutionLearning(f.database,{enabled:true,preview:true});try{const v=await restarted.get(p,second.id);assert.equal(v.taskProgress.activities[0].completed,true);assert.equal(new Date(v.taskProgress.activities[0].firstCompletedAt).getTime(),new Date(firstAt).getTime());}finally{await restarted.close();}
    await learning.stop(p,second.id);const next=await l.start(task,'activity-2');assert.notEqual(next.id,second.id);assert.equal(next.taskProgress.activities[1].completed,false);
    // Separate attempts cannot splice their goal evidence into one success.
    let skipped=await l.act(next,'skip');skipped=await l.act(skipped,'submit','Where are you?');skipped=await l.act(skipped,'submit','What are you doing?');assert.equal(skipped.status,'completed');assert.equal(skipped.taskComplete,false);assert.equal(skipped.taskProgress.completed,false);
    const rows=await catalog.results(f.teacher.id,f.alpha.id,task.id);assert.equal(summarizeLearningReport(rows).completed,0);
    second=await l.complete(await l.start(task,'activity-2'));assert.equal(second.taskProgress.completed,true);assert.equal(summarizeLearningReport(await catalog.results(f.teacher.id,f.alpha.id,task.id)).completed,1);
    const retry=await l.start(task,'first');await learning.stop(p,retry.id);const progress=(await learning.list(p)).tasks.find(t=>t.id===task.id).progress;assert.equal(progress.completed,true);assert.equal(progress.activities[0].latest.status,'stopped');assert.equal(new Date(progress.activities[0].firstCompletedAt).getTime(),new Date(firstAt).getTime());
  });
  await t.test('deadline blocks continuation, teacher extension and linked new assignment preserve scope and history',async()=>{
    await f.database.query('UPDATE speaking.learning_tasks SET due_at=$2 WHERE id=$1',[task.id,new Date(Date.now()-1000)]);await fails(l.start(task,'first'),'TASK_UNAVAILABLE');
    await catalog.extend(f.teacher.id,f.alpha.id,task.id,{dueAt:new Date(Date.now()+60000).toISOString()});assert.equal((await learning.list(p)).tasks.find(t=>t.id===task.id).progress.completed,true);
    assert.match((await learning.list(p)).tasks.find(t=>t.id===task.id).notice.message,/调整/);
    await assert.rejects(catalog.extend(f.other.id,f.beta.id,task.id,{dueAt:null}));
    const follow=await catalog.assign(f.teacher.id,f.alpha.id,{...l.input(['first']),sourceTaskId:task.id});assert.equal((await learning.list(p)).tasks.find(t=>t.id===follow.id).progress.completed,false);
    assert.ok((await f.database.query("SELECT id FROM speaking.audit_events WHERE action='task.deadline_changed' AND target_id=$1",[task.id])).rows.length);
  });
  await t.test('expired attempt creates a new independent attempt, keeping completed activities',async()=>{
    const old=await l.start(task,'activity-2');await f.database.query("UPDATE speaking.learning_sessions SET public_view=jsonb_set(public_view,'{expiresAt}',$2::jsonb) WHERE id=$1",[old.id,JSON.stringify(Date.now()-1000)]);
    const restarted=await l.start(task,'activity-2');assert.notEqual(restarted.id,old.id);assert.equal(restarted.taskProgress.activities[0].completed,true);assert.equal(restarted.outcome.written,0);await learning.stop(p,restarted.id);
  });
  await t.test('new publication and version do not change existing task, activity version or completion',async()=>{
    const before=(await f.database.query('SELECT publication_id,assignment_snapshot FROM speaking.learning_tasks WHERE id=$1',[task.id])).rows[0];
    historicalOpen=await l.start(task,'first');
    await h.publication.createRevision(f.teacher.id,f.alpha.id,l.course.draft.id,{requestId:randomUUID(),revision:1});for(const id of ['first','activity-2'])await h.preview(l.course,id);
    const reviewed=await h.approve(l.course),release=await h.publication.publish(f.owner.id,f.alpha.id,l.course.draft.id,h.publishInput(2,reviewed.reviewId,f.alpha.id));
    const newTask=await catalog.assign(f.teacher.id,f.alpha.id,{...l.input(['first']),publicationId:release.publicationId});assert.equal((await learning.list(p)).tasks.find(t=>t.id===newTask.id).progress.completed,false);
    assert.deepEqual((await f.database.query('SELECT publication_id,assignment_snapshot FROM speaking.learning_tasks WHERE id=$1',[task.id])).rows[0],before);
    assert.equal((await learning.get(p,first.id)).taskProgress.completed,true);assert.equal((await learning.get(p,first.id)).versionId,first.versionId);
  });
  await t.test('parent summary projects activity completion and input mode without transcripts, provider or another child',async()=>{
    const parent=await f.account('activity_parent'),links=createGuardianLinks(f.database),invite=await links.createInvitation(f.owner.id,f.alpha.id,{studentId:f.studentMember.id,username:parent.username,verificationReference:'SYNTHETIC ONLY',scopes:['learning_summary'],confirmed:true});await links.accept(parent.id,invite.token,{confirmed:true});
    const summary=await createFamilyLearning(f.database).summary(parent.id,f.alpha.id,invite.id),result=summary.tasks.find(t=>t.id===task.id);assert.equal(result.completed,true);assert.equal(result.progress.totalActivities,2);assert.equal(result.progress.activities[0].latest.mode,'none');
    for(const text of ['The robot is drawing','transcript','provider','baseURL','actualCny','sessionId'])assert.equal(JSON.stringify(summary).includes(text),false);
  });
  await t.test('superseded version permits existing attempt only; revoke denies submit/access/media/new starts but retains results',async()=>{
    let open=historicalOpen;const release=await h.publication.published(f.teacher.id,f.alpha.id,l.release.publicationId);
    assert.equal(release.state,'stopped');assert.equal(release.isHistorical,true);
    await fails(catalog.assign(f.teacher.id,f.alpha.id,l.input()),'CONTENT_UNAVAILABLE');await fails(l.start(task,'activity-2'),'CONTENT_UNAVAILABLE');assert.equal((await l.start(task,'first')).id,open.id);open=await l.act(open,'submit','The robot is drawing.');assert.equal(open.status,'active');
    const state=await h.publication.published(f.teacher.id,f.alpha.id,release.id);await h.publication.changeState(f.owner.id,f.alpha.id,release.id,{requestId:randomUUID(),version:state.version,action:'revoke',reason:'材料需撤销',confirmed:true});
    await fails(learning.access(p,open.id),'CONTENT_UNAVAILABLE');await fails(l.act(open,'submit','Where are you?'),'CONTENT_UNAVAILABLE');await fails(learning.media(p,open.id,randomUUID()),'CONTENT_UNAVAILABLE');await fails(l.start(task,'first'),'CONTENT_UNAVAILABLE');
    assert.equal((await learning.get(p,open.id)).conversation.some(m=>m.text==='The robot is drawing.'),true);assert.equal(summarizeLearningReport(await catalog.results(f.teacher.id,f.alpha.id,task.id)).completed,1);
    const card=(await learning.list(p)).tasks.find(t=>t.id===task.id);assert.equal(card.availability.canContinue,false);assert.equal(card.progress.completed,true);
  });
});
test('I8a4 pronunciation rehearsal is a separate attempt, no task completion or duplicate quota; only ordinary audio is assessed',async t=>{
  const f=await accountFixture(t);let text='I do not know',calls=0;
  const provider={...createProvider({mode:'demo'}),transcribe:async()=>({text})};
  const l=await activityFixture(f,{providerFactory:()=>provider,pronunciation:{config:syntheticConfig,normalize:async a=>a,assessorFactory:async()=>({assess:async()=>{calls++;return syntheticResult();}})}});t.after(()=>l.close());
  const task=await l.catalog.assign(f.teacher.id,f.alpha.id,l.input(['first']));let view=await l.start(task,'first');
  const submit=()=>l.learning.action(l.principal,view.id,'submit',{revision:view.revision,requestId:randomUUID(),audio:syntheticAudio});
  view=await submit();await l.learning.drainFeedback();assert.equal(calls,0);
  text='The robot is drawing.';view=await submit();await l.learning.drainFeedback();assert.equal(calls,1);assert.equal(view.taskProgress.completed,false);
  await l.learning.stop(l.principal,view.id);view=await l.learning.get(l.principal,view.id);const feedback=view.feedback[0];assert.equal(feedback.canRehearse,true);
  const request={taskId:task.id,activityId:'first',requestId:randomUUID(),retry:{sessionId:view.id,attemptId:feedback.attemptId}};
  let drill=await l.learning.start(l.principal,request);assert.equal((await l.learning.start(l.principal,request)).id,drill.id);
  drill=await l.learning.action(l.principal,drill.id,'submit',{revision:drill.revision,requestId:randomUUID(),audio:syntheticAudio});await l.learning.drainFeedback();assert.equal(calls,2);assert.equal(drill.rehearsal.sourceSessionId,view.id);assert.equal(drill.status,'completed');assert.equal(drill.taskComplete,false);assert.equal(drill.taskProgress.completed,false);
  assert.equal((await f.database.query("SELECT count(*)::int n FROM speaking.service_reservations WHERE tenant_id=$1 AND kind='practice'",[f.alpha.id])).rows[0].n,2);
  assert.equal(summarizeLearningReport(await l.catalog.results(f.teacher.id,f.alpha.id,task.id)).completed,0);
  assert.equal((await l.learning.get(l.principal,view.id)).feedback.length,1);
});
test('I8a4 public release can be assigned independently in two tenants; source withdrawal and legacy version survive',async t=>{
  const f=await accountFixture(t),l=await activityFixture(f,{shared:true,prerequisite:false});t.after(()=>l.close());
  const task=await l.catalog.assign(f.teacher.id,f.alpha.id,l.input(['activity-2']));assert.equal((await l.complete(await l.start(task,'activity-2'))).taskProgress.completed,true);
  const betaStudent=await f.account('student_beta'),betaMember=await f.tenants.addMember(f.other.id,f.beta.id,{userId:betaStudent.id,displayName:'小贝',roles:['student']}),group=await l.teaching.createClass(f.other.id,f.beta.id,{name:'另一个机构的班级'});
  await l.teaching.setRelationship(f.other.id,f.beta.id,group.id,'students',{membershipId:betaMember.id,status:'active'});
const betaOwner=(await f.tenants.getAccess(f.other.id,f.beta.id)).membership;await f.tenants.setMemberRoles(f.other.id,f.beta.id,betaOwner.id,['org_owner','teacher']);await l.teaching.setRelationship(f.other.id,f.beta.id,group.id,'teachers',{membershipId:betaOwner.id,status:'active'});
  const betaTask=await l.catalog.assign(f.other.id,f.beta.id,{...l.input(['first']),classId:group.id},'manage');assert.equal((await l.catalog.tasks(f.other.id,f.beta.id,group.id,'manage'))[0].id,betaTask.id);assert.equal((await l.catalog.available(f.other.id,f.beta.id)).some(c=>c.id===l.release.publicationId),true);
  await assert.rejects(l.catalog.results(f.teacher.id,f.alpha.id,betaTask.id));
  const before=(await f.database.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[l.release.publicationId])).rows[0].snapshot;
  const source=await l.h.materials.get(f.platform.id,null,l.course.source.id);await l.h.materials.changeState(f.platform.id,null,source.id,{version:source.version,action:'revoke',confirmed:true});await fails(l.start(task,'activity-2'),'CONTENT_UNAVAILABLE');
  assert.deepEqual((await f.database.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[l.release.publicationId])).rows[0].snapshot,before);
  assert.equal((await l.start(l.task,'legacy')).versionId,l.version.id);
});
