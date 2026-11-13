import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {authoringBatchesHttp} from '../server/authoring-batches-http.mjs';

test('分析预算只读核对受编课权限约束，预算或页面变化阻止创建，重试不重复建课',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:3});t.after(()=>h.close());
  const counts=async()=>(await f.database.query('SELECT (SELECT count(*) FROM speaking.authoring_plans)::int AS plans,(SELECT count(*) FROM speaking.authoring_token_budgets)::int AS budgets,(SELECT count(*) FROM speaking.material_selections)::int AS selections')).rows[0];
  const before=await counts();assert.deepEqual(await h.batches.setup(f.owner.id,f.alpha.id),{analysisTokenBudget:500000,writable:true});assert.deepEqual(await counts(),before);assert.equal(h.calls.length,0);
  await assert.rejects(h.batches.setup(f.student.id,f.alpha.id),e=>e.code==='MATERIAL_FORBIDDEN');await assert.rejects(h.batches.setup(f.teacher.id,f.beta.id));
  let reply;await authoringBatchesHttp({req:{method:'GET'},res:{},path:'/api/platform/authoring-batches/setup',login:{actorId:f.platform.id},service:h.batches,json:(_,data)=>reply=data});assert.equal(reply.analysisTokenBudget,500000);assert.equal(Object.keys(reply).length,2);
  await assert.rejects(h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput({pages:[1,2],confirmedTokenBudget:123})),e=>e.code==='BATCH_BUDGET_CHANGED');assert.deepEqual(await counts(),before);
  const pages=h.source.pages.map(p=>({...p,excluded:p.number===2}));await f.database.query('UPDATE speaking.material_revisions SET pages=$3::jsonb WHERE material_id=$1 AND revision=$2',[h.source.id,h.source.revision,JSON.stringify(pages)]);
  await assert.rejects(h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput({pages:[1,2],confirmedTokenBudget:500000})),e=>e.code==='MATERIAL_INCOMPLETE');assert.deepEqual(await counts(),before);
  const input=h.planInput({title:'确认范围课程',pages:[1,3],confirmedTokenBudget:500000}),created=await h.batches.createPlan(f.owner.id,f.alpha.id,input),again=await h.batches.createPlan(f.owner.id,f.alpha.id,input);assert.equal(created.id,again.id);
  const plan=await h.batches.getPlan(f.owner.id,f.alpha.id,created.id);assert.deepEqual(plan.source.requestedPages,[1,3]);assert.equal(plan.budget.limit,500000);assert.equal(plan.publicationReadiness.scope,'tenant_private');assert.equal(plan.publicationReadiness.ready,true);assert.equal(h.calls.length,0);
  const after=await counts();assert.equal(after.plans,before.plans+1);assert.equal(after.budgets,before.budgets+1);
});

test('公开最新材料不能补足旧课时引用，管理入口按实际材料归属提供',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const course=await h.make({actor:f.platform,tenant:null});
  const original=await h.materials.get(f.platform.id,null,course.source.id);
  await h.materials.savePages(f.platform.id,null,original.id,{version:original.version,pages:[{number:1,text:'The robot is reading.',reviewed:true,excluded:false}]});
  const latest=await h.materials.get(f.platform.id,null,original.id);await h.materials.changeState(f.platform.id,null,original.id,{version:latest.version,action:'share',confirmed:true});
  const d=await h.publication.detail(f.platform.id,null,course.draft.id);assert.equal(d.publicationReadiness.ready,false);assert.equal(d.publicationReadiness.code,'revision_not_shared');assert.equal(d.publicationReadiness.revision,1);assert.equal(d.publicationReadiness.publicRevision,2);assert.equal(d.publicationReadiness.canManageMaterial,true);
  const privateCourse=await h.make();const privateDetail=await h.publication.detail(f.teacher.id,f.alpha.id,privateCourse.draft.id);assert.equal(privateDetail.publicationReadiness.ready,true);assert.equal(privateDetail.publicationReadiness.canManageMaterial,false);
  await assert.rejects(h.publication.detail(f.other.id,f.beta.id,course.draft.id));
});
