import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';

const advisory={category:'language',severity:'suggestion',path:'activities.0.package.tasks.0.goals.0.demoRules',quote:'[{"exact":"drink"}]',problem:'预演表达可以进一步完善',impact:'仅涉及模拟',suggestion:'按需要完善'};
const oldReview={ready:false,issues:[advisory.problem],summary:'仅有可选建议',findings:[advisory],confirmed:[],suggestions:[],unverified:[{...advisory,issue:advisory.problem,reason:'位置或引文与当前课程不符，不能据此自动修改。'}]};

test('继续候选可改变局部范围，保留候选其他内容并以原稿计算采用差异',async t=>{
 let mode='initial';
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1,invoke:async args=>{
  if(args.purpose==='generate'){
   const proposal=mode==='resume'?structuredClone(args.input.existing):syntheticProposal(args.input.sources);
   if(mode!=='resume'){
    proposal.activities.push({...structuredClone(proposal.activities[0]),id:'second',title:mode==='pause'?'已完成的第二活动修改':'第二活动'});
    proposal.samples.push({...structuredClone(proposal.samples[0]),activityId:'second'});
    if(mode==='pause')proposal.description='候选已完善的课程说明';
   }else{
    proposal.description='模型越界改写课程说明';proposal.activities[1].title='模型越界改写第二活动';proposal.activities[0].title='本轮修改的第一活动';
   }
   return{data:proposal,tokens:{input:40,output:30}};
  }
  if(args.purpose==='review'&&mode==='pause')return{data:{ready:false,issues:['待核对学生身份'],summary:'请人工核对'},tokens:{input:40,output:30}};
 }});t.after(()=>h.close());
 const actor=f.owner.id,tenant=f.alpha.id,db=f.database;
 const selection=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
 const created=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id});await h.drain(h.authoring);
 const original=await h.authoring.get(actor,tenant,created.id);mode='pause';
 const revised=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id,draftId:original.draftId,revision:1,feedback:'先完善整课说明和第二活动'});await h.drain(h.authoring);
 const paused=await h.authoring.get(actor,tenant,revised.id);assert.equal(paused.status,'needs_revision');
 await assert.rejects(h.authoring.resume(actor,tenant,revised.id,{feedback:'修改',targetActivity:'missing',retryConfirmed:true}),{code:'AUTHORING_INVALID'});
 await assert.rejects(h.authoring.resume(actor,tenant,revised.id,{targetActivity:'first',retryConfirmed:true}),{code:'AUTHORING_CHANGED'});
 mode='resume';await h.authoring.resume(actor,tenant,revised.id,{feedback:'只调整第一活动',targetActivity:'first',retryConfirmed:true});
 const outputs=(await db.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[revised.id])).rows[0].outputs;
 assert.deepEqual(outputs.scopeBase,paused.candidate);assert.notEqual(outputs.base.description,outputs.scopeBase.description);
 await h.drain(h.authoring);const done=await h.authoring.get(actor,tenant,revised.id);
 assert.equal(done.status,'reviewable');assert.equal(done.targetActivity,'first');assert.equal(done.candidate.description,paused.candidate.description);
 assert.deepEqual(done.candidate.activities[1],paused.candidate.activities[1]);assert.equal(done.candidate.activities[0].title,'本轮修改的第一活动');
 assert.ok(JSON.stringify(done.diff).includes('已完成的第二活动修改'));assert.ok(JSON.stringify(done.diff).includes('候选已完善的课程说明'));
 assert.equal((await h.authoring.getDraft(actor,tenant,original.draftId)).revision,1);
 await h.authoring.adopt(actor,tenant,revised.id,{revision:1});assert.deepEqual((await h.authoring.getDraft(actor,tenant,original.draftId)).proposal,done.candidate);
});

test('persisted advisory-only pauses recover once without generation, adoption, publication or lost audit',async t=>{
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1});t.after(()=>h.close());
 const actor=f.owner.id,tenant=f.alpha.id,db=f.database;
 const selection=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
 const created=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id});await h.drain(h.authoring);
 const original=await h.authoring.get(actor,tenant,created.id),draft=await h.authoring.getDraft(actor,tenant,original.draftId);
 const saved=(await db.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[created.id])).rows[0].outputs;
 await db.query("UPDATE speaking.authoring_jobs SET status='needs_revision',outputs=$2::jsonb WHERE id=$1",[created.id,JSON.stringify({...saved,review:oldReview})]);
 await db.query('UPDATE speaking.authoring_revisions SET review=$2::jsonb WHERE draft_id=$1',[draft.id,JSON.stringify(oldReview)]);
 const rawBefore=(await db.query('SELECT call_id,output FROM speaking.authoring_call_outputs ORDER BY call_id')).rows;
 const calls=h.calls.length;
 await h.authoring.recover();await h.authoring.recover();
 const recovered=await h.authoring.get(actor,tenant,created.id),current=await h.authoring.getDraft(actor,tenant,draft.id);
 assert.equal(recovered.status,'reviewable');assert.equal(recovered.review.ready,true);assert.equal(recovered.review.suggestions.length,1);
 assert.equal(current.review.ready,true);assert.equal(current.productionPause,null);assert.equal(current.revision,1);assert.equal(current.approval,'unreviewed');
 assert.deepEqual(current.proposal,draft.proposal);assert.deepEqual(recovered.budget,original.budget);assert.equal(h.calls.length,calls);
 assert.deepEqual((await db.query('SELECT call_id,output FROM speaking.authoring_call_outputs ORDER BY call_id')).rows,rawBefore);
 assert.equal((await db.query("SELECT count(*)::int n FROM speaking.audit_events WHERE action='authoring.review_reclassified' AND target_id=$1",[created.id])).rows[0].n,1);

 // The same repair must leave the working draft untouched for a revision candidate.
 const revision=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id,draftId:draft.id,revision:1,feedback:'补充说明'});await h.drain(h.authoring);
 const candidate=(await db.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[revision.id])).rows[0].outputs;
 await db.query("UPDATE speaking.authoring_jobs SET status='needs_revision',outputs=$2::jsonb WHERE id=$1",[revision.id,JSON.stringify({...candidate,review:oldReview})]);
 const before=h.calls.length;await h.authoring.recover();
 assert.equal((await h.authoring.get(actor,tenant,revision.id)).status,'reviewable');assert.equal(h.calls.length,before);
 assert.equal((await h.authoring.getDraft(actor,tenant,draft.id)).revision,1);
 await assert.rejects(h.authoring.adopt(f.other.id,f.beta.id,revision.id,{revision:1}),{code:'AUTHORING_NOT_FOUND'});
 await assert.rejects(h.authoring.adopt(actor,tenant,revision.id,{revision:2}),{code:'AUTHORING_CHANGED'});
 const adopted=await h.authoring.adopt(actor,tenant,revision.id,{revision:1});assert.equal(adopted.revision,2);
 assert.equal((await h.authoring.getDraft(actor,tenant,draft.id)).approval,'unreviewed');

 // Neither substantive uncertainty nor an ambiguous paid call may be reclassified.
 for(const kind of ['blocking','legacy','unknown','active']){
  const blocked=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id,draftId:draft.id,revision:2,feedback:'核对内容'});
  const review=kind==='blocking'?{...oldReview,findings:[{...advisory,severity:'blocking'}]}:kind==='legacy'?{ready:false,issues:['待核对'],summary:'旧复核'}:oldReview;
  const call=kind==='active'?(await db.query('SELECT id FROM speaking.authoring_calls LIMIT 1')).rows[0].id:null;
  await db.query('UPDATE speaking.authoring_jobs SET status=$2,stage=\'review\',outputs=$3::jsonb,active_call=$4 WHERE id=$1',[blocked.id,kind==='unknown'?'unknown':'needs_revision',JSON.stringify({...candidate,review}),call]);
  await h.authoring.recover();
  assert.equal((await h.authoring.get(actor,tenant,blocked.id)).status,kind==='unknown'?'unknown':'needs_revision');
 }
 assert.equal(h.calls.length,before);
});

test('a manual handoff continues the latest proposal and optional findings settle after one revision',async t=>{
 let mode='initial',lastInput;
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1,invoke:async args=>{
  if(args.purpose==='generate'&&mode!=='initial'){
   lastInput=structuredClone(args.input);
   const proposal=mode==='resume'?structuredClone(args.input.existing):syntheticProposal(args.input.sources);
   if(mode==='pause')proposal.description='前一轮已完成的有效修改';
   else proposal.learnerNotes='本轮人工补充';
   return{data:proposal,tokens:{input:40,output:30}};
  }
  if(args.purpose==='review'&&mode!=='initial')return{data:{summary:'核对课程',findings:[{...advisory,severity:mode==='pause'?'blocking':'suggestion'}]},tokens:{input:40,output:30}};
 }});t.after(()=>h.close());
 const actor=f.owner.id,tenant=f.alpha.id;
 const selection=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
 const created=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id});await h.drain(h.authoring);
 const original=await h.authoring.get(actor,tenant,created.id);mode='pause';
 const revised=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id,draftId:original.draftId,revision:1,feedback:'修正说明'});await h.drain(h.authoring);
 const paused=await h.authoring.get(actor,tenant,revised.id);assert.equal(paused.status,'needs_revision');assert.equal(paused.candidate.description,'前一轮已完成的有效修改');
 mode='resume';const count=h.calls.length;
 await h.authoring.resume(actor,tenant,revised.id,{feedback:'保留已完成内容，补充学生基础',retryConfirmed:true});await h.drain(h.authoring);
 const done=await h.authoring.get(actor,tenant,revised.id);
 assert.equal(lastInput.existing.description,'前一轮已完成的有效修改');assert.equal(lastInput.requirements.feedback,'保留已完成内容，补充学生基础');
 assert.deepEqual(lastInput.humanReview,paused.review);assert.equal(lastInput.machineReview,undefined);
 assert.equal(h.calls.at(-1).input.humanReview,undefined);
 assert.equal(done.status,'reviewable');assert.equal(done.candidate.description,'前一轮已完成的有效修改');assert.equal(done.candidate.learnerNotes,'本轮人工补充');
 assert.deepEqual(h.calls.slice(count).map(x=>x.purpose),['generate','review']);
 assert.equal((await h.authoring.getDraft(actor,tenant,original.draftId)).revision,1);
});
