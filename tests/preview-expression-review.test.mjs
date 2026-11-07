import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import {skipMissingArt} from './helpers/art-preparation.mjs';
import {reviewInput} from '../server/language-review.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';

test('表达建议输入携带学生实际角色、交流对象与当前目标，不把伙伴示范句当学生回复',()=>{
  const adapter=createOralCourse(visitingScene()).forRole('mum'),target=adapter.definition.tasks[0].goals[0].id;
  const input=reviewInput({learnerRoleId:'mum',attempts:[{id:'a',target,transcript:'I likes flowers.',inputMode:'audio',dialogue:{speakerRoleId:'mum',speakerRoleZh:'妈妈',addresseeRoleId:'guest'}}]},adapter);
  assert.equal(input.context.learnerRole.id,'mum');assert.equal(input.context.roles.length,3);assert.equal(input.attempts[0].text,'I likes flowers.');assert.equal(input.attempts[0].dialogue.addresseeRoleId,'guest');assert.equal(input.attempts[0].transcriptSource,'asr-unverified');assert.ok(input.attempts[0].goal.meaningZh);assert.ok(input.attempts[0].partnerPrompt);
});

test('预演表达建议持久化、独立复核、幂等且不改回复和媒体；读历史及查看各报告不产生调用',async t=>{
  const f=await accountFixture(t);let calls=0,fail=false;
  const options=previewRuntimeOptions({onCall:()=>calls++,beforeCall:async body=>{if(fail&&body.messages){const input=JSON.parse(body.messages.at(-1).content);if(input.attempts)throw Error('synthetic review failure');}},reviewItems:input=>{
    const attempt=input.attempts.find(a=>a.text==='I likes apples.');return attempt?[{attemptId:attempt.id,kind:'correction',original:'I likes apples.',better:'I like apples.',explanationZh:'主语是 I，动词使用原形 like。'}]:[];
  }});
  const h=await publicationFixture(f,{previewOptions:options});t.after(()=>h.close());const c=await h.make(),actor=c.actor.id,tenant=c.tenant,id=c.draft.id;await skipMissingArt(h.db,id);
  const start=()=>h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()});
  const turn=(p,text)=>h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId:randomUUID(),action:'submit',text});
  const review=(p,requestId=randomUUID(),user=actor)=>h.authoring.preview(user,tenant,id,{revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId,action:'review'});
  let p=await start();const activeCalls=calls;await assert.rejects(review(p),{code:'AUTHORING_CHANGED'});assert.equal(calls,activeCalls);
  p=await turn(p,'I likes apples.');for(const text of ['The robot is drawing.','Where are you?','What are you doing?'])p=await turn(p,text);assert.equal(p.status,'completed');
  const before=(await h.db.query('SELECT state,public_view FROM speaking.authoring_previews WHERE id=$1',[p.id])).rows[0],media=(await h.db.query('SELECT * FROM speaking.authoring_preview_media WHERE preview_id=$1',[p.id])).rows;
  const n=calls,requestId=randomUUID();p=await review(p,requestId);assert.equal(calls,n+2);assert.equal(p.practiceView.languageReview.status,'ready');assert.equal(p.practiceView.languageReview.items[0].better,'I like apples.');assert.ok(p.practiceView.languageReview.items[0].messageId);
  assert.equal(p.practiceView.expressionAttempts[0].completed,false);assert.equal(p.practiceView.expressionAttempts[0].text,'I likes apples.');
  const after=(await h.db.query('SELECT state,public_view FROM speaking.authoring_previews WHERE id=$1',[p.id])).rows[0];
  assert.deepEqual(after.state.attempts,before.state.attempts);assert.deepEqual(after.state.response,before.state.response);assert.deepEqual(after.state.previewVerification,before.state.previewVerification);assert.deepEqual(after.public_view,before.public_view);assert.deepEqual((await h.db.query('SELECT * FROM speaking.authoring_preview_media WHERE preview_id=$1',[p.id])).rows,media);
  await review(p,requestId);await review(p);await h.authoring.preview(actor,tenant,id,{previewId:p.id});assert.equal(calls,n+2);
  await assert.rejects(review(p,randomUUID(),f.owner.id),{code:'AUTHORING_NOT_FOUND'});assert.equal(calls,n+2);
  p=await start();for(const text of ['The robot is drawing.','Where are you?','What are you doing?'])p=await turn(p,text);
  fail=true;p=await review(p);assert.equal(p.practiceView.languageReview.status,'unavailable');assert.equal(p.status,'completed');const failedCalls=calls;await review(p);assert.equal(calls,failedCalls,'失败记录保留，不自动重试收费调用');
  await h.db.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) SELECT draft_id,2,job_id,proposal,review FROM speaking.authoring_revisions WHERE draft_id=$1 AND revision=1',[id]);await h.db.query('UPDATE speaking.authoring_drafts SET revision=2 WHERE id=$1',[id]);
  const old=await h.authoring.preview(actor,tenant,id,{previewId:p.id});assert.equal(old.practiceView.canRequestLanguageReview,false);await assert.rejects(review(p),{code:'AUTHORING_CHANGED'});assert.equal(calls,failedCalls);
});
