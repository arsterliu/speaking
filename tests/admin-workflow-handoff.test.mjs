import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';

const fail=(work,code)=>assert.rejects(work,e=>e.code===code);
test('隔离跨角色闭环：教师制作、审核退回、修订重新预演、审核与发布分别交接',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const p=h.publication,a=h.authoring;
  const people={};for(const [name,canReview,canPublish] of [['reviewer',true,false],['publisher',false,true]]){
    const user=await f.account(`${name}_handoff`),member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:user.id,displayName:name,roles:['teacher']});people[name]=user;
    await p.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:member.id,canReview,canPublish});
    assert.equal((await p.publishedList(user.id,f.alpha.id)).capabilities.canAuthor,false);
  }
  assert.equal((await p.publishedList(f.owner.id,f.alpha.id)).capabilities.canAuthor,true);
  const c=await h.make();await h.preview(c);let s=await p.submit(f.teacher.id,f.alpha.id,c.draft.id,h.submission(1));
  await fail(p.decide(people.publisher.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'return',note:'无审核权限'}),'CONTENT_FORBIDDEN');
  await p.decide(people.reviewer.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1,reviewId:s.reviewId,decision:'return',note:'请缩短帮助说明。'});
  const returned=await a.getDraft(f.teacher.id,f.alpha.id,c.draft.id);assert.equal(returned.approval,'returned');assert.match(returned.returnFeedback.note,/缩短/);
  const job=await a.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),selectionId:c.selection.id,draftId:c.draft.id,revision:1,targetActivity:'first',feedback:'缩短帮助说明，保留其他内容'});await a.runNext();await a.runNext();
  await a.adopt(f.teacher.id,f.alpha.id,job.id,{revision:1});assert.equal((await a.getDraft(f.teacher.id,f.alpha.id,c.draft.id)).revision,2);
  await fail(p.submit(f.teacher.id,f.alpha.id,c.draft.id,h.submission(2)),'CONTENT_PREVIEW_REQUIRED');
  await h.preview(c);s=await p.submit(f.teacher.id,f.alpha.id,c.draft.id,h.submission(2));
  await p.decide(people.reviewer.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:2,reviewId:s.reviewId,decision:'approve',note:'修改与预演已核对。',confirmed:true});
  const reviewerView=await p.detail(people.reviewer.id,f.alpha.id,c.draft.id);assert.equal(reviewerView.state,'approved');assert.equal(reviewerView.capabilities.publish,false);
  await fail(p.publish(people.reviewer.id,f.alpha.id,c.draft.id,h.publishInput(2,s.reviewId,f.alpha.id)),'CONTENT_FORBIDDEN');
  const publisherView=await p.detail(people.publisher.id,f.alpha.id,c.draft.id);assert.equal(publisherView.capabilities.review,false);assert.equal(publisherView.capabilities.publish,true);assert.equal(publisherView.publicationReadiness.ready,true);
  const release=await p.publish(people.publisher.id,f.alpha.id,c.draft.id,h.publishInput(2,s.reviewId,f.alpha.id));
  const published=await p.published(f.owner.id,f.alpha.id,release.publicationId);assert.equal(published.visibility,'tenant_private');assert.equal(published.revision,2);assert.equal(published.state,'active');
  assert.equal((await p.queue(people.reviewer.id,f.alpha.id,{status:'todo'})).items.length,0);
  assert.equal((await p.publishedList(f.other.id,f.beta.id)).items.length,0);
  await fail(p.detail(f.platform.id,null,c.draft.id),'CONTENT_NOT_FOUND');
});
