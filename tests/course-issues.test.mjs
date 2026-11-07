import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { activityFixture } from './helpers/activity-fixture.mjs';
import { createCourseIssues } from '../server/course-issues.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { once } from 'node:events';
const fail=(work,code)=>assert.rejects(work,e=>e.code===code);
const report=publicationId=>({requestId:randomUUID(),publicationId,activityId:'first',category:'interaction',title:'询问顺序不容易理解',reproduction:'依次描述动作和询问位置，期望伙伴明确提示接下来要询问什么。',privacyConfirmed:true});
const update=(d,extra={})=>({requestId:randomUUID(),version:d.version,...extra});
const make=(f,l)=>createCourseIssues(f.database,{courseFormat:'task-package-v2',publication:l.h.publication,materials:l.h.materials,models:l.h.models});

test('I8a5 private issue ownership, claim, evidence, reviewed revision, reporter verification and stable learning',async t=>{
  const f=await accountFixture(t),l=await activityFixture(f);t.after(()=>l.close());const s=make(f,l),tenant=f.alpha.id;let issue;
  const task=await l.catalog.assign(f.teacher.id,tenant,l.input(['first'])),completed=await l.complete(await l.start(task,'first'));
  const before=(await f.database.query('SELECT state,public_view,version_id FROM speaking.learning_sessions WHERE id=$1',[completed.id])).rows[0];
  await t.test('report is fixed, concurrent/idempotent, scoped and has no automatic student evidence',async()=>{
    const input=report(l.release.publicationId),results=await Promise.all(Array.from({length:5},()=>s.create(f.teacher.id,tenant,input)));assert.equal(new Set(results.map(r=>r.id)).size,1);issue=results[0];assert.equal(issue.recipient,'institution');
    await fail(s.create(f.teacher.id,tenant,{...input,title:'Changed'}),'REQUEST_CONFLICT');await fail(s.create(f.teacher.id,tenant,{...input,requestId:randomUUID(),activityId:'wrong'}),'ISSUE_INVALID');
    await assert.rejects(s.create(f.teacher.id,tenant,{...input,studentText:'private student transcript'}));await assert.rejects(s.create(f.student.id,tenant,input));
    await fail(s.detail(f.platform.id,null,issue.id),'ISSUE_NOT_FOUND');await fail(s.detail(f.other.id,f.beta.id,issue.id),'ISSUE_NOT_FOUND');
    const d=await s.detail(f.owner.id,tenant,issue.id);assert.equal(d.capabilities.handle,true);assert.equal((await s.detail(f.teacher.id,tenant,issue.id)).capabilities.handle,false);
    assert.doesNotMatch(JSON.stringify(d),/The robot is drawing|studentId|sessionId|provider|actualCny|actor_id|created_by/u);
  });
  await t.test('claim and stale updates, explicit supplemental evidence, read tracking and owner takeover',async()=>{
    let d=await s.detail(f.owner.id,tenant,issue.id);await fail(s.claim(f.teacher.id,tenant,issue.id,update(d)),'ISSUE_FORBIDDEN');
    const input=update(d),claims=await Promise.all(Array.from({length:5},()=>s.claim(f.owner.id,tenant,issue.id,input)));assert.equal(new Set(claims.map(r=>r.version)).size,1);await fail(s.requestEvidence(f.owner.id,tenant,issue.id,update(d,{note:'请补充复现所使用的提问顺序和期待回应。'})),'ISSUE_CHANGED');
    d=await s.detail(f.owner.id,tenant,issue.id);await s.requestEvidence(f.owner.id,tenant,issue.id,update(d,{note:'请补充具体提问顺序，说明在哪个目标处出现了问题。'}));
    d=await s.detail(f.teacher.id,tenant,issue.id);assert.equal(d.needsEvidence,true);await s.read(f.teacher.id,tenant,issue.id,{version:d.version});assert.equal((await s.list(f.teacher.id,tenant)).updates,0);
    await s.supplement(f.teacher.id,tenant,issue.id,update(d,{note:'先询问动作再询问位置时，下一目标提示的顺序不容易理解。',privacyConfirmed:true}));assert.equal((await s.detail(f.owner.id,tenant,issue.id)).needsEvidence,false);
  });
  await t.test('draft review/publication is still mandatory and replacement must come from linked revision',async()=>{
    let d=await s.detail(f.owner.id,tenant,issue.id);const started=await s.revision(f.owner.id,tenant,issue.id,update(d,{confirmed:true}));assert.equal(started.draftId,l.course.draft.id);
    const current=await l.h.authoring.getDraft(f.owner.id,tenant,started.draftId);assert.equal(current.revision,2);assert.equal(current.approval,'unreviewed');
    await fail(l.h.publication.publish(f.owner.id,tenant,current.id,l.h.publishInput(2,randomUUID(),tenant)),'CONTENT_REVIEW_REQUIRED');
    d=await s.detail(f.owner.id,tenant,issue.id);await fail(s.verification(f.owner.id,tenant,issue.id,update(d,{kind:'revision',replacementPublicationId:l.release.publicationId,note:'已按复现步骤检查，关联课程目标提示仍需进一步核对。'})),'ISSUE_REVISION_REQUIRED');
    const j=await l.h.authoring.create(f.owner.id,tenant,{requestId:randomUUID(),selectionId:current.selectionId,draftId:current.id,revision:2,targetActivity:'first',feedback:'补充更清楚的询问顺序提示，保留其他活动原样。'});await l.h.authoring.runNext();await l.h.authoring.runNext();await l.h.authoring.adopt(f.owner.id,tenant,j.id,{revision:2});
    for(const id of ['first','activity-2'])await l.h.preview(l.course,id);const review=await l.h.approve(l.course),revision=(await l.h.authoring.getDraft(f.owner.id,tenant,current.id)).revision;
    const release=await l.h.publication.publish(f.owner.id,tenant,current.id,l.h.publishInput(revision,review.reviewId,tenant));
    await s.verification(f.owner.id,tenant,issue.id,update(d,{kind:'revision',replacementPublicationId:release.publicationId,note:'已调整询问顺序提示。请先描述动作，再核对问位置和问动作两个目标。'}));
    assert.equal((await s.detail(f.teacher.id,tenant,issue.id)).state,'awaiting_verification');assert.equal((await s.list(f.teacher.id,tenant)).updates,1);
    const teacher=await s.detail(f.teacher.id,tenant,issue.id);await s.verify(f.teacher.id,tenant,issue.id,update(teacher,{accepted:false,note:'重新按原步骤核对后，第二个提问目标的提示还需要进一步清楚一些。',confirmed:true}));
    d=await s.detail(f.owner.id,tenant,issue.id);await s.verification(f.owner.id,tenant,issue.id,update(d,{kind:'revision',replacementPublicationId:release.publicationId,note:'补充核对方式：查看最新目标提示，并按两个不同提问顺序验证推进。'}));
    d=await s.detail(f.teacher.id,tenant,issue.id);await s.verify(f.teacher.id,tenant,issue.id,update(d,{accepted:true,note:'已经查看修订后的目标，并核对两个提问顺序的预演结果，确认此问题解决。',confirmed:true}));
    assert.equal((await s.detail(f.owner.id,tenant,issue.id)).state,'resolved');assert.deepEqual((await f.database.query('SELECT state,public_view,version_id FROM speaking.learning_sessions WHERE id=$1',[completed.id])).rows[0],before);
    const updateNotice=(await l.catalog.tasks(f.teacher.id,tenant,l.group.id)).find(t=>t.id===task.id).contentUpdate;assert.equal(updateNotice.publicationId,release.publicationId);assert.doesNotMatch(JSON.stringify(updateNotice),/reproduction|studentId|note|actor/u);
    const next=await l.catalog.assign(f.teacher.id,tenant,{...l.input(['first']),publicationId:release.publicationId});assert.equal((await l.learning.list(l.principal)).tasks.find(t=>t.id===next.id).progress.completed,false);
  });
  await t.test('explanation/no-change requires concrete reason; reporter can reopen without erasing events',async()=>{
    let d=await s.detail(f.teacher.id,tenant,issue.id);await s.reopen(f.teacher.id,tenant,issue.id,update(d,{note:'另一组提问顺序仍出现不清楚的提示，请重新核对目标说明。'}));
    d=await s.detail(f.owner.id,tenant,issue.id);await s.claim(f.owner.id,tenant,issue.id,update(d));d=await s.detail(f.owner.id,tenant,issue.id);
    await fail(s.noChange(f.owner.id,tenant,issue.id,update(d,{note:'已收到'})),'ISSUE_NOTE_REQUIRED');await s.noChange(f.owner.id,tenant,issue.id,update(d,{note:'已核对原目标及帮助文本，这一情境允许调整提问顺序，暂不改变任务结构。'}));
    const result=await s.detail(f.teacher.id,tenant,issue.id);assert.equal(result.state,'no_change');assert.ok(result.history.length>=12);
  });
});
test('I8a5 recognition of current permissions, claimant takeover and explicit explanation verification',async t=>{
  const f=await accountFixture(t),l=await activityFixture(f);t.after(()=>l.close());const s=make(f,l),tenant=f.alpha.id;
  const reviewer=await f.account('issue_reviewer'),member=await f.tenants.addMember(f.owner.id,tenant,{userId:reviewer.id,displayName:'内容审核者',roles:['teacher']});
  await l.h.publication.setPermissions(f.owner.id,tenant,{requestId:randomUUID(),membershipId:member.id,canReview:true,canPublish:false});
  const result=await s.create(f.teacher.id,tenant,report(l.release.publicationId));await s.claim(reviewer.id,tenant,result.id,update(result));let d=await s.detail(f.owner.id,tenant,result.id);
  await fail(s.claim(f.owner.id,tenant,result.id,update(d)),'ISSUE_CLAIMED');await s.claim(f.owner.id,tenant,result.id,update(d,{takeover:true,note:'原处理者暂不在场，由机构内容负责人接手核对该问题。'}));
  d=await s.detail(reviewer.id,tenant,result.id);await fail(s.noChange(reviewer.id,tenant,result.id,update(d,{note:'越过当前处理者提交结果，应被服务器拦截并保留原状态。'})),'ISSUE_NOT_CLAIMED');
  await l.h.publication.setPermissions(f.owner.id,tenant,{requestId:randomUUID(),membershipId:member.id,canReview:false,canPublish:false});await fail(s.claim(reviewer.id,tenant,result.id,update(d,{takeover:true,note:'审核权限已经撤回，不能继续处理此问题。'})),'ISSUE_FORBIDDEN');
  d=await s.detail(f.owner.id,tenant,result.id);await s.verification(f.owner.id,tenant,result.id,update(d,{kind:'explanation',note:'本活动支持两个提问目标按任意顺序完成，可从帮助中查看下一个未完成目标。'}));d=await s.detail(f.teacher.id,tenant,result.id);
  await s.verify(f.teacher.id,tenant,result.id,update(d,{accepted:true,note:'已经按解释查看帮助及预演过程，确认两个提问顺序均符合目标设定。',confirmed:true}));assert.equal((await s.detail(f.owner.id,tenant,result.id)).state,'resolved');
});
test('I8a5 HTTP session/role, CSRF, current tenant, private/public routing and body allowlist',async t=>{
  const f=await accountFixture(t),l=await activityFixture(f);t.after(()=>l.close());const server=createWorkspaceApp({...f,database:f.database,publication:l.h.publication,materials:l.h.materials,authoring:l.h.authoring,authoringModels:l.h.models,catalog:l.catalog,learning:l.learning});
  server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;});
  const login=await f.signIn(f.teacher),auth=await f.auth.session(login.headers);await f.database.query('INSERT INTO speaking.workspace_sessions(auth_session_id,selected_tenant_id) VALUES($1,$2)',[auth.session.id,f.alpha.id]);const get=path=>fetch(f.baseURL+path,{headers:{cookie:login.cookie,'X-Tenant-Id':f.alpha.id}}),ctx=await(await get('/api/workspace/context')).json();
  const url=`/api/teach/${f.alpha.id}/course-issues`,post=(body,csrf=true,tenant=f.alpha.id)=>fetch(f.baseURL+url,{method:'POST',headers:{cookie:login.cookie,origin:f.baseURL,'Content-Type':'application/json','X-Tenant-Id':tenant,...(csrf?{'X-CSRF-Token':ctx.csrf}: {})},body:JSON.stringify(body)});
  const input=report(l.release.publicationId);assert.equal((await post(input,false)).status,403);assert.equal((await post(input,true,f.beta.id)).status,409);
  const created=await post(input);assert.equal(created.status,200);const issue=await created.json();const detail=await(await get(`${url}/${issue.id}`)).json();assert.equal(detail.recipient,'institution');
  assert.equal((await post({...input,requestId:randomUUID(),sessionId:randomUUID()})).status,400);
  const platform=await f.signIn(f.platform),privateRead=await fetch(`${f.baseURL}/api/platform/course-issues/${issue.id}`,{headers:{cookie:platform.cookie}});assert.equal(privateRead.status,404);
});

test('I8a5 public issue stays in platform queue; revoked source can be replaced by linked fresh material, no private data copied',async t=>{
  const f=await accountFixture(t),l=await activityFixture(f,{shared:true});t.after(()=>l.close());const s=make(f,l),tenant=f.alpha.id;
  let issue=await s.create(f.teacher.id,tenant,report(l.release.publicationId));assert.equal(issue.recipient,'platform');assert.equal((await s.list(f.platform.id,null)).items.length,1);assert.equal((await s.list(f.other.id,f.beta.id)).items.length,0);
  await fail(s.claim(f.owner.id,tenant,issue.id,update(issue)),'ISSUE_FORBIDDEN');await s.claim(f.platform.id,null,issue.id,update(issue));
  const source=await l.h.materials.get(f.platform.id,null,l.course.source.id);await l.h.materials.changeState(f.platform.id,null,source.id,{version:source.version,action:'revoke',confirmed:true});
  let d=await s.detail(f.platform.id,null,issue.id);await fail(s.revision(f.platform.id,null,issue.id,update(d,{confirmed:true})),'CONTENT_SOURCE_INVALID');
  const fresh=await l.h.materials.create(f.platform.id,null,{requestId:randomUUID(),title:'替换用自编材料',kind:'text',text:'The robot is drawing.',files:[],usageNote:'Self authored replacement material',allowAdapt:true,allowDownload:false});await l.h.materials.changeState(f.platform.id,null,fresh.id,{version:fresh.version,action:'share',confirmed:true});
  const selection=await l.h.materials.select(f.platform.id,null,fresh.id,{requestId:randomUUID(),revision:1,pages:[1]}),request=update(d,{selectionId:selection.id,instructions:'依据替换材料重新生成清楚的教室对话目标和帮助提示。',confirmed:true});
  const job=await s.revision(f.platform.id,null,issue.id,request);assert.deepEqual(await s.revision(f.platform.id,null,issue.id,request),job);
  const raw=(await f.database.query('SELECT * FROM speaking.authoring_jobs WHERE id=$1',[job.jobId])).rows[0];assert.equal('base' in raw.outputs,false);assert.equal(raw.source_snapshot.materialId,fresh.id);assert.equal(raw.owner_tenant_id,null);
  for(let i=0;i<3;i++)await l.h.authoring.runNext();const done=await l.h.authoring.get(f.platform.id,null,job.jobId);assert.ok(done.draftId);const course={actor:f.platform,tenant:null,draft:{id:done.draftId}};
  for(const id of ['first','activity-2'])await l.h.preview(course,id);const review=await l.h.approve(course),release=await l.h.publication.publish(f.platform.id,null,done.draftId,l.h.publishInput(1,review.reviewId,null));
  d=await s.detail(f.platform.id,null,issue.id);assert.equal(d.revisionDraftId,done.draftId);await s.verification(f.platform.id,null,issue.id,update(d,{kind:'revision',replacementPublicationId:release.publicationId,note:'已更换为有效的自编来源并重新审核发布，请核对教室对话目标和帮助。'}));
  const result=await s.detail(f.teacher.id,tenant,issue.id);assert.equal(result.replacement.assignable,true);assert.doesNotMatch(JSON.stringify(result),/studentId|actor_id|origin_tenant_id|baseURL|source_snapshot/u);await fail(s.verify(f.platform.id,null,issue.id,update(result,{accepted:true,note:'平台直接代替提交机构确认，不应允许这样结束课程问题。',confirmed:true})),'ISSUE_FORBIDDEN');
  await s.verify(f.teacher.id,tenant,issue.id,update(result,{accepted:true,note:'已核对新的材料来源、目标和预演提示，确认原问题已解决。',confirmed:true}));assert.equal((await s.detail(f.platform.id,null,issue.id)).state,'resolved');
  await l.catalog.assign(f.teacher.id,tenant,{...l.input(['first']),publicationId:release.publicationId});await fail(l.catalog.assign(f.teacher.id,tenant,l.input(['first'])),'CONTENT_UNAVAILABLE');
});
