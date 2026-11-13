import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {courseWorkflow} from '../public/course-workflow.js';
import {readDraftReadiness} from '../server/course-readiness.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {skipMissingArt} from './helpers/art-preparation.mjs';
import {createWorkspaceHome} from '../server/workspace-home.mjs';

test('当前任务由真实准备情况决定，退回和审核状态优先于旧的预演完成',()=>{
  const base={revision:2,approval:'unreviewed',review:{ready:true},artPreparation:{ready:false,resolved:0,total:4},previewProgress:[{completed:false,roles:[{completed:false},{completed:false}]}]};
  assert.equal(courseWorkflow(base).key,'preparation');
  const prepared={...base,artPreparation:{...base.artPreparation,ready:true}};
  assert.equal(courseWorkflow(prepared).key,'preview');
  const done={...prepared,previewProgress:[{completed:true,roles:[{completed:true},{completed:true}]}]};
  assert.equal(courseWorkflow(done).key,'submit');assert.equal(courseWorkflow(done).verification.rolesCompleted,2);
  for(const state of ['returned','pending','approved','published'])assert.equal(courseWorkflow({...done,approval:state}).key,state);
  assert.equal(courseWorkflow({...done,review:{ready:false}}).key,'needs_revision');
  assert.equal(courseWorkflow({...done,revisionStatus:'reviewable',baseRevision:2}).key,'candidate');
  assert.equal(courseWorkflow({...done,approval:'returned',revisionStatus:'failed',baseRevision:2}).key,'failed');
  assert.equal(courseWorkflow({...done,revisionStatus:'reviewable',baseRevision:1}).key,'submit');
  assert.equal(courseWorkflow({...done,approval:'pending',revisionStatus:'reviewable',baseRevision:2}).key,'pending');
  const facts=courseWorkflow(base);facts.stage=3;assert.deepEqual(facts.steps.map(s=>s.complete),[true,false,false,false]);
});

test('列表、详情和工作台共用配图与预演事实，读取次数不随课时数增加，不回传课程正文',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const a=await h.make(),b=await h.make(),actor=f.teacher.id,tenant=f.alpha.id,home=createWorkspaceHome(f.database);
  const current=async()=>{
    const list=await h.authoring.list(actor,tenant),row=list.courses.find(c=>c.draftId===a.draft.id),detail=await h.authoring.getDraft(actor,tenant,a.draft.id);
    assert.deepEqual(row.workflow,detail.workflow);assert.equal(row.label,detail.workflow.label);
    const view=await home.read(actor,{area:'teach',tenantId:tenant}),todo=view.courseTodos.flatMap(c=>c.items).find(c=>c.id===row.id);
    if(todo)assert.equal(todo.status,row.label);
    assert.equal(JSON.stringify(row).includes('The robot is drawing.'),false);assert.equal('_proposal' in row,false);
    return row;
  };
  assert.equal((await current()).workflow.key,'preparation');
  await skipMissingArt(f.database,a.draft.id);assert.equal((await current()).workflow.key,'preview');
  await h.preview(a);assert.equal((await current()).workflow.key,'submit');
  const submit=await h.publication.submit(actor,tenant,a.draft.id,h.submission(1));assert.equal((await current()).workflow.key,'pending');
  await h.publication.decide(f.owner.id,tenant,a.draft.id,{requestId:randomUUID(),revision:1,reviewId:submit.reviewId,decision:'return',note:'请核对帮助提示。'});
  assert.equal((await current()).workflow.key,'returned');
  const candidate=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:a.selection.id,draftId:a.draft.id,revision:1,feedback:'缩短当前课时。'});await h.authoring.runNext();await h.authoring.runNext();
  assert.equal((await current()).workflow.key,'candidate');
  const candidateDraft=await h.authoring.getDraft(actor,tenant,a.draft.id);assert.equal(candidateDraft.revisionTask.id,candidate.id);
  assert.deepEqual((await h.publication.detail(actor,tenant,a.draft.id)).workflow,candidateDraft.workflow);
  const inputs=[a,b].map(c=>({id:c.draft.id,revision:1,approval:c===a?'returned':'unreviewed',proposal:c.draft.proposal}));
  for(const size of [1,2]){let reads=0;const db={query:(...args)=>{reads++;return f.database.query(...args);}};await readDraftReadiness(db,inputs.slice(0,size),{actor});assert.equal(reads,4);}
});

test('批量就绪度仍拒绝试对话、旧语音签名和旧配图签名的完成记录',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const c=await h.make();await h.preview(c);
  const signature=(await h.authoring.getDraft(f.teacher.id,f.alpha.id,c.draft.id)).artPreparation.signature;
  const read=async()=>(await h.authoring.list(f.teacher.id,f.alpha.id)).courses.find(r=>r.draftId===c.draft.id).workflow.key;
  assert.equal(await read(),'submit');
  await f.database.query("UPDATE speaking.authoring_previews SET state=jsonb_set(state,'{previewMode}','\"trial\"'::jsonb) WHERE draft_id=$1",[c.draft.id]);
  assert.equal(await read(),'preview');
  await f.database.query("UPDATE speaking.authoring_previews SET state=jsonb_set(jsonb_set(state,'{previewMode}','\"formal\"'::jsonb),'{previewArtSignature}','\"old-art\"'::jsonb) WHERE draft_id=$1",[c.draft.id]);
  assert.equal(await read(),'preview');
  await f.database.query("UPDATE speaking.authoring_previews SET state=jsonb_set(state,'{previewArtSignature}',to_jsonb($2::text)) WHERE draft_id=$1",[c.draft.id,signature]);
  assert.equal(await read(),'submit');
  await f.database.query("INSERT INTO speaking.authoring_revision_speech(draft_id,revision,profile,settings,signature,change_kind,created_by) VALUES($1,1,'{}'::jsonb,'{}'::jsonb,'new-voice-signature','voice',$2)",[c.draft.id,f.teacher.id]);
  assert.equal(await read(),'preview');
});
