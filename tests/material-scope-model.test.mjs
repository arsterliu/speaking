import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {tinyPdf} from './helpers/material-files.mjs';

test('确认范围仅保存选择，填写课程信息后明确分析，排除页不进入扫描或方案',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:7});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id,bytes=tinyPdf(7);
  let s=await h.materials.create(actor,tenant,{requestId:randomUUID(),title:'范围确认测试',kind:'pdf',files:[{name:'scope.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic fixture',allowAdapt:true,allowDownload:false,prepareCourses:true,reviewPages:true});
  await h.materials.upload(actor,tenant,s.id,s.files[0].id,bytes);await h.drain();await h.drain(h.materials);await h.drain();s=await h.materials.get(actor,tenant,s.id);
  assert.equal(s.preparation.status,'awaiting_pages');assert.equal(s.preparation.planId,null);assert.equal(h.calls.length,0);await h.drain();assert.equal(h.calls.length,0);
  const body={version:s.version,preparationId:s.preparation.id,excludedPages:[1,7]};
  for(const excludedPages of [[0],[8],[1,1],[1,2,3,4,5,6,7]])await assert.rejects(h.materials.confirmScope(actor,tenant,s.id,{...body,excludedPages}));
  await assert.rejects(h.materials.confirmScope(f.other.id,f.beta.id,s.id,body),e=>e.code==='MATERIAL_NOT_FOUND');
  await h.materials.confirmScope(actor,tenant,s.id,body);await h.drain();s=await h.materials.get(actor,tenant,s.id);
  assert.deepEqual(s.preparation.excludedPages,[1,7]);assert.equal(s.preparation.status,'awaiting_pages');assert.equal(s.preparation.planId,null);assert.equal(h.calls.length,0);
  const start={requestId:randomUUID(),materialId:s.id,revision:s.revision,preparationId:s.preparation.id,title:'四年级待客口语',pages:[2,3,4,5,6],ageNotes:'四年级',goal:'一次完整做客交流',minutes:12};
  for(const title of [undefined,'','   '])await assert.rejects(h.batches.createPlan(actor,tenant,{...start,title}));
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.authoring_plans WHERE material_id=$1',[s.id])).rows[0].n,0);assert.equal(h.calls.length,0);
  const requested=await h.batches.createPlan(actor,tenant,start);assert.equal(h.calls.length,0);await h.drain();s=await h.materials.get(actor,tenant,s.id);
  assert.equal(s.preparation.planId,requested.id);const plan=await h.batches.getPlan(actor,tenant,s.preparation.planId);assert.deepEqual(plan.source.requestedPages,[2,3,4,5,6]);
  assert.ok(h.calls.filter(c=>c.input.workflow==='batch-scan').every(c=>c.input.pages.every(p=>p.number!==1&&p.number!==7)));
  assert.equal(plan.budget.used,140);assert.equal(s.pageCount,7);assert.equal(s.pages.length,7);
});

test('未调用过的旧方案可回到范围确认；原方案留存，已经发出调用的方案不能追溯排除',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id;
  await f.database.query('DELETE FROM speaking.authoring_bindings');await h.materials.prepare(actor,tenant,h.source.id,{version:h.source.version});await h.drain();let s=await h.materials.get(actor,tenant,h.source.id);await h.batches.createPlan(actor,tenant,{requestId:randomUUID(),title:'旧版课程方案',materialId:s.id,revision:s.revision,preparationId:s.preparation.id});await h.drain();s=await h.materials.get(actor,tenant,s.id);const old=s.preparation.planId;
  s=await h.materials.prepare(actor,tenant,s.id,{version:s.version,reviewPages:true});assert.equal(s.preparation.status,'awaiting_pages');assert.equal(s.revision,h.source.revision+1);assert.equal((await h.batches.getPlan(actor,tenant,old)).jobs[0].status,'canceled');assert.equal(h.calls.length,0);
  for(const use of ['understand','generate','review'])await h.models.activate(f.platform.id,h.connection.id,use);
  await h.materials.confirmScope(actor,tenant,s.id,{version:s.version,preparationId:s.preparation.id,excludedPages:[1]});await h.drain();s=await h.materials.get(actor,tenant,s.id);assert.equal(s.preparation.planId,null);await h.batches.createPlan(actor,tenant,{requestId:randomUUID(),title:'重新确认范围的课程',materialId:s.id,revision:s.revision,preparationId:s.preparation.id,pages:[2,3,4]});await h.drain();s=await h.materials.get(actor,tenant,s.id);assert.notEqual(s.preparation.planId,old);
  const before=h.calls.length;await assert.rejects(h.materials.prepare(actor,tenant,s.id,{version:s.version,reviewPages:true}),e=>e.code==='MATERIAL_ANALYSIS_STARTED');assert.equal(h.calls.length,before);
});

test('PDF文字页兼容纯文本模型，扫描页暂停；多模态模型接收页面图像数据',async t=>{
  const f=await accountFixture(t);let scan=false;const h=await batchFixture(f,{pages:2,parser:async()=>({pageCount:2,pages:[1,2].map(number=>({number,state:'ready',kind:scan?'image':'text_image',text:scan?'':'The robot is drawing.',preview:Buffer.from('synthetic-preview')}))})});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id;
  let p=await h.batches.createPlan(actor,tenant,h.planInput());await h.drain();let plan=await h.batches.getPlan(actor,tenant,p.id);assert.equal(plan.revision,1);
  const request=h.calls.find(c=>c.input.workflow==='batch-scan');assert.equal(request.images.length,0);assert.ok(request.input.pages.every(p=>p.visualContentOmitted&&!p.hasImage));
  const b=await h.batches.createBatch(actor,tenant,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});await h.drain(h.authoring);assert.equal((await h.batches.getBatch(actor,tenant,b.id)).status,'drafts_ready');assert.ok(h.calls.every(c=>c.images.length===0));
  scan=true;const bytes=tinyPdf(2);let s=await h.materials.create(actor,tenant,{requestId:randomUUID(),title:'扫描页验证',kind:'pdf',files:[{name:'scan.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic fixture',allowAdapt:true,allowDownload:false});await h.materials.upload(actor,tenant,s.id,s.files[0].id,bytes);await h.materials.start(actor,tenant,s.id,{requestId:randomUUID(),version:s.version,pages:[]});await h.drain(h.materials);s=await h.materials.get(actor,tenant,s.id);h.calls.length=0;
  p=await h.batches.createPlan(actor,tenant,{requestId:randomUUID(),materialId:s.id,revision:s.revision});await h.drain();plan=await h.batches.getPlan(actor,tenant,p.id);assert.equal(plan.jobs[0].status,'waiting_service');assert.equal(h.calls.length,0);
  await f.database.query('UPDATE speaking.authoring_connections SET vision=true WHERE id=$1',[h.connection.id]);await h.batches.jobAction(actor,tenant,p.id,plan.jobs[0].id,{requestId:randomUUID()},'resume');await h.drain();assert.equal((await h.batches.getPlan(actor,tenant,p.id)).revision,1);assert.equal(h.calls.find(c=>c.input.workflow==='batch-scan').images.length,2);
});
