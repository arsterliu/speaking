import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { accountFixture } from './helpers/accounts.mjs';
import { publicationFixture } from './helpers/publication-fixture.mjs';
import { createCoursePublication,restorePublishedActivities,assertPublicationUsable } from '../server/course-publication.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { syntheticProposal } from './helpers/authoring-fixture.mjs';
import { validateProposal } from '../server/authoring-contract.mjs';
import sharp from 'sharp';
import {skipMissingArt} from './helpers/art-preparation.mjs';

const fail=(work,code)=>assert.rejects(work,e=>e.code===code);
test('I8a3 independent review/publish permission, locked revisions, immutable releases and private scope',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());const {publication:p,authoring:a,db}=h;let course,s,release;
  const reviewer=await f.account('reviewer_alpha'),membership=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:reviewer.id,displayName:'审核老师',roles:['teacher']});
  await p.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:membership.id,canReview:true,canPublish:false});
  await t.test('author/reviewer/publisher are separate; no platform bypass into private tenant content',async()=>{
    course=await h.make();const cap=await p.access(f.teacher.id,f.alpha.id);assert.equal(cap.canAuthor,true);assert.equal(cap.canReview,false);assert.equal(cap.canPublish,false);
    const reviewCap=await p.access(reviewer.id,f.alpha.id);assert.equal(reviewCap.canAuthor,false);assert.equal(reviewCap.canReview,true);assert.equal(reviewCap.canPublish,false);
    await fail(p.detail(f.platform.id,null,course.draft.id),'CONTENT_NOT_FOUND');await fail(p.detail(f.other.id,f.beta.id,course.draft.id),'CONTENT_NOT_FOUND');await fail(p.detail(reviewer.id,f.alpha.id,course.draft.id),'CONTENT_NOT_FOUND');await fail(p.access(f.student.id,f.alpha.id),'CONTENT_FORBIDDEN');
  });
  await t.test('machine review and complete actual preview are mandatory; submit is idempotent and fixes a read-only revision',async()=>{
    await skipMissingArt(db,course.draft.id);
    await fail(p.submit(f.teacher.id,f.alpha.id,course.draft.id,h.submission(1)),'CONTENT_PREVIEW_REQUIRED');
    await h.preview(course);const input=h.submission(1),submissions=await Promise.all(Array.from({length:5},()=>p.submit(f.teacher.id,f.alpha.id,course.draft.id,input)));assert.equal(new Set(submissions.map(x=>x.reviewId)).size,1);s=submissions[0];
    const d=await a.getDraft(f.teacher.id,f.alpha.id,course.draft.id);assert.equal(d.approval,'pending');assert.equal(d.editable,false);
    await fail(a.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),selectionId:course.selection.id,draftId:course.draft.id,revision:1,feedback:'改短一些'}),'COURSE_UNDER_REVIEW');
    const view=await p.detail(reviewer.id,f.alpha.id,course.draft.id);assert.equal(view.latestReview.previews_snapshot[0].kind,'student-runtime');assert.match(view.source.pages[0].text,/robot/);
  });
  await t.test('return requires a reason; resubmission and withdrawal keep decisions; approval never publishes',async()=>{
    await fail(p.decide(reviewer.id,f.alpha.id,course.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'return',note:''}),'AUTHORING_INVALID');
    await p.decide(reviewer.id,f.alpha.id,course.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'return',note:'第一个活动的帮助需要核对。'});assert.equal((await a.getDraft(f.teacher.id,f.alpha.id,course.draft.id)).approval,'returned');
    s=await p.submit(f.teacher.id,f.alpha.id,course.draft.id,h.submission(1));await p.withdraw(f.teacher.id,f.alpha.id,course.draft.id,{requestId:randomUUID(),revision:1});assert.equal((await a.getDraft(f.teacher.id,f.alpha.id,course.draft.id)).approval,'unreviewed');
    s=await p.submit(f.teacher.id,f.alpha.id,course.draft.id,h.submission(1));await fail(p.decide(f.teacher.id,f.alpha.id,course.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'approve',note:'核对通过',confirmed:true}),'CONTENT_FORBIDDEN');
    await p.decide(reviewer.id,f.alpha.id,course.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'approve',note:'材料、目标和帮助适用，有限模拟范围已核对。',confirmed:true});assert.equal((await a.getDraft(f.teacher.id,f.alpha.id,course.draft.id)).approval,'approved');assert.equal((await db.query('SELECT count(*)::integer n FROM speaking.course_publications')).rows[0].n,0);
  });
  await t.test('publish permission/scope/feature gate are enforced; concurrent requests produce one immutable fixed release',async()=>{
    await fail(p.publish(reviewer.id,f.alpha.id,course.draft.id,h.publishInput(1,s.reviewId,f.alpha.id)),'CONTENT_FORBIDDEN');await fail(p.publish(f.owner.id,f.alpha.id,course.draft.id,h.publishInput(1,s.reviewId,null)),'CONTENT_SCOPE_INVALID');
    await fail(createCoursePublication(db).publish(f.owner.id,f.alpha.id,course.draft.id,h.publishInput(1,s.reviewId,f.alpha.id)),'CONTENT_PUBLICATION_DISABLED');assert.equal((await a.getDraft(f.teacher.id,f.alpha.id,course.draft.id)).approval,'approved');
    const results=await Promise.all(Array.from({length:10},()=>p.publish(f.owner.id,f.alpha.id,course.draft.id,h.publishInput(1,s.reviewId,f.alpha.id))));assert.equal(new Set(results.map(r=>r.publicationId)).size,1);release=results[0];
    const row=(await db.query('SELECT * FROM speaking.course_publications WHERE id=$1',[release.publicationId])).rows[0];assert.equal(row.owner_tenant_id,f.alpha.id);assert.equal(row.snapshot.runtime.integration,'activity-learning-v1');assert.equal(restorePublishedActivities(row.snapshot)[0].id,'first');
    await assert.rejects(db.query("UPDATE speaking.course_publications SET snapshot='{}' WHERE id=$1",[release.publicationId]),/immutable/iu);
    await fail(p.published(f.other.id,f.beta.id,release.publicationId),'CONTENT_NOT_FOUND');assert.equal((await p.publishedList(f.platform.id,null)).items.length,0);
    await fail(a.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),selectionId:course.selection.id,draftId:course.draft.id,revision:1,feedback:'修改发布版'}),'COURSE_PUBLISHED');
  });
  await t.test('create revision preserves release; adopting approved changes invalidates approval and old preview cannot satisfy new review',async()=>{
    const before=(await db.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[release.publicationId])).rows[0].snapshot;
    const req={requestId:randomUUID(),revision:1},created=await p.createRevision(f.teacher.id,f.alpha.id,course.draft.id,req);assert.equal(created.revision,2);assert.deepEqual(await p.createRevision(f.teacher.id,f.alpha.id,course.draft.id,req),created);
    await fail(p.detail(reviewer.id,f.alpha.id,course.draft.id),'CONTENT_NOT_FOUND');await fail(p.submit(f.teacher.id,f.alpha.id,course.draft.id,h.submission(2)),'CONTENT_PREVIEW_REQUIRED');
    await h.preview(course);const approved=await h.approve(course);const j=await a.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),selectionId:course.selection.id,draftId:course.draft.id,revision:2,targetActivity:'first',feedback:'只修改这个活动'});await a.runNext();await a.runNext();await a.adopt(f.teacher.id,f.alpha.id,j.id,{revision:2});
    assert.equal((await db.query('SELECT state FROM speaking.authoring_reviews WHERE id=$1',[approved.reviewId])).rows[0].state,'invalidated');assert.equal((await a.getDraft(f.teacher.id,f.alpha.id,course.draft.id)).revision,3);
    assert.deepEqual((await db.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[release.publicationId])).rows[0].snapshot,before);await fail(p.publish(f.owner.id,f.alpha.id,course.draft.id,h.publishInput(3,approved.reviewId,f.alpha.id)),'CONTENT_REVIEW_REQUIRED');
  });
  await t.test('stop preserves continued uses, strong revoke blocks both; all old content snapshots survive',async()=>{
    const releaseId=release.publicationId;await db.transaction(tx=>assertPublicationUsable(tx,releaseId,f.alpha.id));
    await p.changeState(f.owner.id,f.alpha.id,releaseId,{requestId:randomUUID(),version:1,action:'stop',reason:'调整教学安排',confirmed:true});await fail(db.transaction(tx=>assertPublicationUsable(tx,releaseId,f.alpha.id)),'CONTENT_UNAVAILABLE');await db.transaction(tx=>assertPublicationUsable(tx,releaseId,f.alpha.id,{continuation:true}));
    await p.changeState(f.owner.id,f.alpha.id,releaseId,{requestId:randomUUID(),version:2,action:'restore',reason:'已核对可恢复',confirmed:true});await p.changeState(f.owner.id,f.alpha.id,releaseId,{requestId:randomUUID(),version:3,action:'revoke',reason:'发现教学问题',confirmed:true});
    await fail(db.transaction(tx=>assertPublicationUsable(tx,releaseId,f.alpha.id,{continuation:true})),'CONTENT_UNAVAILABLE');const view=await p.published(f.owner.id,f.alpha.id,releaseId);assert.equal(view.proposal,null);assert.match(view.reason,/教学问题/);assert.ok((await db.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[releaseId])).rows[0].snapshot.proposal);
    await fail(p.changeState(f.owner.id,f.alpha.id,releaseId,{requestId:randomUUID(),version:4,action:'restore',reason:'再次恢复',confirmed:true}),'CONTENT_REVOKED');
  });
  await t.test('permission withdrawal takes effect immediately; collaborators see only selected source, not source library',async()=>{
    const privateCourse=await h.make({actor:f.owner}),editor=f.teacher;
    await fail(a.getDraft(editor.id,f.alpha.id,privateCourse.draft.id),'AUTHORING_NOT_FOUND');
    await p.editors(f.owner.id,f.alpha.id,privateCourse.draft.id,{requestId:randomUUID(),revision:1,membershipIds:[f.teacherMember.id]});assert.equal((await a.getDraft(editor.id,f.alpha.id,privateCourse.draft.id)).revision,1);await fail(h.materials.getSelection(editor.id,f.alpha.id,privateCourse.selection.id),'MATERIAL_NOT_FOUND');
    const j=await a.create(editor.id,f.alpha.id,{requestId:randomUUID(),selectionId:privateCourse.selection.id,draftId:privateCourse.draft.id,revision:1,feedback:'缩短这个课程'});await a.runNext();await a.runNext();assert.equal((await a.get(editor.id,f.alpha.id,j.id)).status,'reviewable');
    await p.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:membership.id,canReview:false,canPublish:false});await fail(p.queue(reviewer.id,f.alpha.id),'CONTENT_FORBIDDEN');
    await p.editors(f.owner.id,f.alpha.id,privateCourse.draft.id,{requestId:randomUUID(),revision:1,membershipIds:[]});await fail(a.adopt(editor.id,f.alpha.id,j.id,{revision:1}),'CONTENT_NOT_FOUND');
  });
  await t.test('HTTP uses session identity, current tenant, CSRF and role permissions',async()=>{
    const server=createWorkspaceApp({...f,database:db,materials:h.materials,authoring:a,authoringModels:h.models,publication:p});server.listen(new URL(f.baseURL).port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
    const login=await f.signIn(f.owner),headers={cookie:login.cookie};assert.equal((await fetch(`${f.baseURL}/api/org/${f.alpha.id}/content/reviews`,{headers})).status,409);
    assert.equal((await fetch(`${f.baseURL}/api/org/${f.alpha.id}/content/drafts/${course.draft.id}/publish`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'})).status,403);
    assert.equal((await fetch(`${f.baseURL}/api/platform/content/publications`,{headers})).status,403);
  });
});

test('I8a3 public source revisions stay pinned; revocation fans out, bad structure/unsupported mode cannot enter review',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());const p=h.publication;
  const course=await h.make({actor:f.platform,tenant:null});await h.preview(course);let s=await h.approve(course);await fail(p.publish(f.platform.id,null,course.draft.id,h.publishInput(1,s.reviewId,null)),'CONTENT_SCOPE_INVALID');
  assert.equal((await p.detail(f.platform.id,null,course.draft.id)).publicationReadiness.code,'revision_not_shared');
  await h.materials.changeState(f.platform.id,null,course.source.id,{version:course.source.version,action:'share',confirmed:true});const release=await p.publish(f.platform.id,null,course.draft.id,h.publishInput(1,s.reviewId,null));
  assert.equal((await p.published(f.other.id,f.beta.id,release.publicationId)).visibility,'platform_shared');
  const source=await h.materials.get(f.platform.id,null,course.source.id);await h.materials.savePages(f.platform.id,null,source.id,{version:source.version,pages:[{number:1,text:'The robot is reading.',reviewed:true,excluded:false}]});
  const revised=await h.materials.get(f.platform.id,null,source.id);await h.materials.changeState(f.platform.id,null,source.id,{version:revised.version,action:'share',confirmed:true});assert.equal((await p.published(f.other.id,f.beta.id,release.publicationId)).source.revision,1);
  const ready=(await p.detail(f.platform.id,null,course.draft.id)).publicationReadiness;assert.equal(ready.ready,true);assert.equal(ready.revision,1);assert.ok(ready.publicRevision>ready.revision);
  const current=await h.materials.get(f.platform.id,null,source.id);const result=await h.materials.changeState(f.platform.id,null,source.id,{version:current.version,action:'revoke',confirmed:true});assert.equal(result.affectedPublications,1);const revoked=await p.published(f.other.id,f.beta.id,release.publicationId);assert.equal(revoked.state,'revoked');assert.equal(revoked.proposal,null);
  assert.equal((await p.published(f.platform.id,null,release.publicationId)).canCreateRevision,false);
  const detail=await p.detail(f.platform.id,null,course.draft.id);assert.equal(detail.proposal,null);assert.equal(detail.latestReview.source_snapshot,undefined);await fail(h.db.transaction(tx=>assertPublicationUsable(tx,release.publicationId,f.beta.id,{continuation:true})),'CONTENT_UNAVAILABLE');
  assert.equal(detail.publicationReadiness.code,'source_unavailable');
  const invalid=syntheticProposal();invalid.activities[0].type='retell';assert.throws(()=>validateProposal(invalid,[{id:'page-1'}]),e=>e.code==='AUTHORING_INVALID');
});

test('I8a3 already-generated candidates cannot bypass a submitted review; lost assets and unresolved model review block submission',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{vision:true});t.after(()=>h.close());const c=await h.make();
  const candidate=await h.authoring.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),selectionId:c.selection.id,draftId:c.draft.id,revision:1,feedback:'局部修改这个活动'});await h.authoring.runNext();await h.authoring.runNext();await h.preview(c);
  await h.publication.submit(f.teacher.id,f.alpha.id,c.draft.id,h.submission(1));await fail(h.authoring.adopt(f.teacher.id,f.alpha.id,candidate.id,{revision:1}),'COURSE_UNDER_REVIEW');
  await h.publication.withdraw(f.teacher.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1});await h.authoring.adopt(f.teacher.id,f.alpha.id,candidate.id,{revision:1});assert.equal((await h.authoring.getDraft(f.teacher.id,f.alpha.id,c.draft.id)).revision,2);
  await h.db.query('UPDATE speaking.authoring_revisions SET review=$3::jsonb WHERE draft_id=$1 AND revision=$2',[c.draft.id,2,JSON.stringify({ready:false,issues:['合成测试中尚未解决的教学问题'],summary:'待处理'})]);await fail(h.publication.submit(f.teacher.id,f.alpha.id,c.draft.id,h.submission(2)),'CONTENT_REVIEW_REQUIRED');
  const png=await sharp({create:{width:64,height:64,channels:3,background:'#ff0000'}}).png().toBuffer(),source=await h.materials.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),title:'合成图像资产检查',kind:'images',files:[{name:'test.png',size:png.length,mimeType:'image/png'}],usageNote:'Synthetic asset validation only',allowAdapt:true,allowDownload:false});
  await h.materials.upload(f.teacher.id,f.alpha.id,source.id,source.files[0].id,png);await h.materials.start(f.teacher.id,f.alpha.id,source.id,{requestId:randomUUID(),version:source.version,pages:[1]});await h.materials.runNext();
  const imageCourse=await h.make({source:await h.materials.get(f.teacher.id,f.alpha.id,source.id)});await h.preview(imageCourse);
  const page=(await h.materials.getSelection(f.teacher.id,f.alpha.id,imageCourse.selection.id)).pages[0];await h.db.query('DELETE FROM speaking.material_previews WHERE id=$1',[page.previewId]);await fail(h.publication.submit(f.teacher.id,f.alpha.id,imageCourse.draft.id,h.submission(1)),'CONTENT_SOURCE_INVALID');
  assert.equal((await h.db.query('SELECT approval FROM speaking.authoring_drafts WHERE id=$1',[imageCourse.draft.id])).rows[0].approval,'unreviewed');
});

test('审核队列先按状态名称和机构筛选，再分页，历史不会挤掉待办',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());const c=await h.make(),id=c.draft.id;
  // Synthetic queue rows only: this test does not bypass any submit/publish action.
  await h.db.query("UPDATE speaking.authoring_drafts SET approval='pending',updated_at=now()-interval '1 day' WHERE id=$1",[id]);
  const copies=Array.from({length:205},(_,i)=>({id:randomUUID(),state:i<102?'pending':'published'}));
  await h.db.query(`INSERT INTO speaking.authoring_drafts(id,owner_tenant_id,created_by,selection_id,revision,approval) SELECT x.id,d.owner_tenant_id,d.created_by,d.selection_id,1,x.state FROM speaking.authoring_drafts d CROSS JOIN jsonb_to_recordset($2::jsonb) AS x(id uuid,state text) WHERE d.id=$1`,[id,JSON.stringify(copies)]);
  await h.db.query(`INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) SELECT x.id,1,r.job_id,jsonb_set(r.proposal,'{title}',to_jsonb(CASE WHEN x.state='pending' THEN '做客待办' ELSE '历史课' END::text)),r.review FROM speaking.authoring_revisions r CROSS JOIN jsonb_to_recordset($2::jsonb) AS x(id uuid,state text) WHERE r.draft_id=$1 AND r.revision=1`,[id,JSON.stringify(copies)]);
  const first=await h.publication.queue(f.owner.id,f.alpha.id,{status:'todo',search:'做客'});assert.equal(first.items.length,100);assert.equal(first.hasMore,true);assert.ok(first.items.every(r=>r.approval==='pending'));
  const last=await h.publication.queue(f.owner.id,f.alpha.id,{status:'todo',search:'做客',offset:100});assert.equal(last.items.length,2);assert.equal(last.hasMore,false);assert.equal(new Set([...first.items,...last.items].map(r=>r.id)).size,102);
  const platform=await h.publication.queue(f.platform.id,null,{status:'todo'});assert.equal(platform.items.length,0);
  const history=await h.publication.queue(f.owner.id,f.alpha.id,{status:'published',search:'历史'});assert.equal(history.items.length,100);assert.equal(history.hasMore,true);
  await fail(h.publication.queue(f.teacher.id,f.alpha.id,{status:'todo'}),'CONTENT_FORBIDDEN');await fail(h.publication.queue(f.owner.id,f.alpha.id,{status:'bad'}),'CONTENT_FILTER_INVALID');
  assert.equal((await h.publication.queue(f.owner.id,f.alpha.id,{status:'todo',search:'%'})).items.length,0);
});
