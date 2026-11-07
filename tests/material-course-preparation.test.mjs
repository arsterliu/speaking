import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { batchFixture } from './helpers/batch-fixture.mjs';
import { tinyPdf } from './helpers/material-files.mjs';
import { createAuthoringBatches } from '../server/authoring-batches.mjs';

const input=bytes=>({requestId:randomUUID(),title:'自动准备教材',kind:'pdf',files:[{name:'book.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic self-authored fixture',allowAdapt:true,allowDownload:false,prepareCourses:true});
async function confirmCourse(h,actor,tenant,source,extra={}){
  return h.batches.createPlan(actor,tenant,{requestId:randomUUID(),materialId:source.id,revision:source.revision,preparationId:source.preparation.id,title:'已确认的口语课程',...extra});
}


test('上传后只自动整理：重启和并发等待课程设置，明确命名后才分析且不重复计费',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:26});t.after(()=>h.close());const bytes=tinyPdf(26),actor=f.owner.id,tenant=f.alpha.id,body=input(bytes);
  const a=await h.materials.create(actor,tenant,body),again=await h.materials.create(actor,tenant,body);assert.equal(a.preparation.id,again.preparation.id);
  await h.drain();assert.equal(h.calls.length,0);assert.equal((await h.materials.get(actor,tenant,a.id)).job,null);
  await h.materials.upload(actor,tenant,a.id,a.files[0].id,bytes);await h.batches.runNext();
  let s=await h.materials.get(actor,tenant,a.id);assert.equal(s.preparation.status,'parsing');assert.equal(s.job.status,'queued');assert.equal(h.calls.length,0);
  await h.drain(h.materials);s=await h.materials.get(actor,tenant,a.id);assert.equal(s.job.progress.completed,26);
  // A new worker reads only durable state; no upload-page callback is needed.
  const restarted=createAuthoringBatches(f.database,{...h,models:h.models,autoRun:false});t.after(()=>restarted.close());
  await Promise.all([h.batches.runNext(),restarted.runNext()]);await h.drain();
  s=await h.materials.get(actor,tenant,a.id);assert.equal(s.preparation.status,'awaiting_pages');assert.equal(s.preparation.planId,null);assert.equal(h.calls.length,0);
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.authoring_plans WHERE material_id=$1',[a.id])).rows[0].n,0);
  const request={requestId:randomUUID(),title:'四年级完整情境口语',materialId:a.id,revision:s.revision,preparationId:s.preparation.id,ageNotes:'四年级',goal:'完整情境与可选角色',minutes:12};
  const made=await Promise.all([h.batches.createPlan(actor,tenant,request),restarted.createPlan(actor,tenant,request)]);assert.equal(made[0].id,made[1].id);await h.drain();
  s=await h.materials.get(actor,tenant,a.id);assert.equal(s.preparation.status,'planned');const plan=await h.batches.getPlan(actor,tenant,s.preparation.planId);
  assert.equal(plan.title,request.title);assert.equal(h.calls.find(c=>c.input.workflow==='batch-scan').input.requirements.ageNotes,'四年级');
  assert.equal(plan.revision,1);assert.equal(plan.source.requestedPages.length,26);assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan').length,5);
  const calls=h.calls.length;await h.materials.prepare(actor,tenant,a.id,{version:s.version});await h.drain();assert.equal(h.calls.length,calls);
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.authoring_plans WHERE material_id=$1',[a.id])).rows[0].n,1);
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.authoring_drafts')).rows[0].n,0);
  assert.equal(plan.budget.limit,500000);assert.equal(plan.budget.used,6*70);
  await assert.rejects(h.materials.get(f.other.id,f.beta.id,a.id),e=>e.code==='MATERIAL_NOT_FOUND');
});

test('已有教材无需重传；模型关闭明确暂停，继续沿用同一方案与预算，未知结果不自动重试',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id;
  await f.database.query('DELETE FROM speaking.authoring_bindings');
  const before=await h.materials.get(actor,tenant,h.source.id);assert.equal(before.preparation,null);
  await h.materials.prepare(actor,tenant,before.id,{version:before.version});await h.drain();
  let s=await h.materials.get(actor,tenant,before.id);assert.equal(s.preparation.planId,null);assert.equal(h.calls.length,0);await confirmCourse(h,actor,tenant,s);await h.drain();s=await h.materials.get(actor,tenant,before.id);let plan=await h.batches.getPlan(actor,tenant,s.preparation.planId);assert.equal(plan.jobs[0].status,'waiting_service');assert.equal(h.calls.length,0);
  const budget=plan.budget.id;for(const purpose of ['understand','generate','review'])await h.models.activate(f.platform.id,h.connection.id,purpose);
  await h.batches.jobAction(actor,tenant,plan.id,plan.jobs[0].id,{requestId:randomUUID()},'resume');await h.drain();
  plan=await h.batches.getPlan(actor,tenant,plan.id);assert.equal(plan.revision,1);assert.equal(plan.budget.id,budget);
  await f.database.query("UPDATE speaking.authoring_plan_jobs SET status='unknown' WHERE id=$1",[plan.jobs[0].id]);const count=h.calls.length;
  await h.materials.prepare(actor,tenant,before.id,{version:s.version});await h.drain();assert.equal(h.calls.length,count);
  assert.equal((await h.batches.getPlan(actor,tenant,plan.id)).jobs[0].status,'unknown');
});

test('停止/失败的材料不进入自动模型分析，明确续做后才恢复；不允许改编和失权不会后台调用',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id,bytes=tinyPdf(4);
  await assert.rejects(h.materials.create(actor,tenant,{...input(bytes),allowAdapt:false}),e=>e.code==='INVALID_INPUT');
  const a=await h.materials.create(actor,tenant,input(bytes));await h.materials.upload(actor,tenant,a.id,a.files[0].id,bytes);await h.batches.runNext();
  await h.materials.cancel(actor,tenant,a.id);await h.drain();let s=await h.materials.get(actor,tenant,a.id);assert.equal(s.preparation.status,'blocked');assert.equal(h.calls.length,0);
  await h.materials.resume(actor,tenant,a.id,{jobId:s.job.id,version:s.version});await h.drain(h.materials);await h.drain();
  s=await h.materials.get(actor,tenant,a.id);assert.equal(s.preparation.status,'awaiting_pages');assert.equal(s.preparation.planId,null);assert.equal(h.calls.length,0);
  const teacher=f.teacher.id,b=await h.materials.create(teacher,tenant,input(bytes));await h.materials.upload(teacher,tenant,b.id,b.files[0].id,bytes);
  await h.materials.setAuthor(actor,tenant,{membershipId:f.teacherMember.id,enabled:false});const count=h.calls.length;await h.drain();assert.equal(h.calls.length,count);
  assert.equal((await h.materials.get(actor,tenant,b.id)).preparation.status,'blocked');
});
