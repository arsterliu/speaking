import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {compactPageRange} from '../public/workspace-batches.js';

async function replaceModel(f,h,{revoke=true}={}){
  const c=await h.models.save(f.platform.id,{name:'replacement',protocol:'openai-compatible',baseURL:'https://example.com',model:'fixture-new',vision:false,apiKey:'synthetic-replacement-key'});
  for(const purpose of ['understand','generate','review']){await h.models.certifyFixture(f.platform.id,c.id,purpose,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await h.models.activate(f.platform.id,c.id,purpose);}
  if(revoke)await h.models.revoke(f.platform.id,h.connection.id);return c;
}

test('制作进度按当前机构服务返回只读能力，恢复后重新开放，不发起模型调用',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2});t.after(()=>h.close());
  const actor=f.owner.id,tenant=f.alpha.id,selection=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
  const job=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selection.id});
  await f.database.query("UPDATE speaking.authoring_jobs SET status='waiting_service' WHERE id=$1",[job.id]);
  assert.equal((await h.authoring.get(actor,tenant,job.id)).writable,true);
  await f.tenants.setTenantState(f.platform.id,tenant,{status:'suspended',serviceUntil:null});
  const readonly=await h.authoring.get(actor,tenant,job.id);assert.equal(readonly.writable,false);assert.equal(readonly.canManageBudget,false);
  await assert.rejects(h.authoring.resume(actor,tenant,job.id,{}),e=>e.code==='AUTHORING_UNAVAILABLE');
  await assert.rejects(h.authoring.updateBudget(actor,tenant,job.id,{limit:600000,version:readonly.budget.version}),e=>e.code==='AUTHORING_FORBIDDEN');
  await f.tenants.setTenantState(f.platform.id,tenant,{status:'active',serviceUntil:null});
  const restored=await h.authoring.get(actor,tenant,job.id);assert.equal(restored.writable,true);assert.equal(restored.canManageBudget,true);
  assert.equal(restored.budget.id,readonly.budget.id);assert.equal(restored.budget.used,readonly.budget.used);assert.equal(h.calls.length,0);
});

test('同一材料创建的独立课程不合并；已停止记录保留，未启用模型给出明确阻碍',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id;
  await f.database.query('DELETE FROM speaking.authoring_bindings');await h.materials.prepare(actor,tenant,h.source.id,{version:h.source.version});await h.drain();let m=await h.materials.get(actor,tenant,h.source.id);await h.batches.createPlan(actor,tenant,{requestId:randomUUID(),title:'旧课程',materialId:m.id,revision:m.revision,preparationId:m.preparation.id});await h.drain();m=await h.materials.get(actor,tenant,m.id);const old=m.preparation.planId;
  m=await h.materials.prepare(actor,tenant,m.id,{version:m.version,reviewPages:true});await h.materials.confirmScope(actor,tenant,m.id,{version:m.version,preparationId:m.preparation.id,excludedPages:[1,4]});await h.drain();m=await h.materials.get(actor,tenant,m.id);assert.equal(m.preparation.planId,null);await h.batches.createPlan(actor,tenant,{requestId:randomUUID(),title:'重新设置的课程',materialId:m.id,revision:m.revision,preparationId:m.preparation.id,pages:[2,3]});await h.drain();m=await h.materials.get(actor,tenant,m.id);const latest=m.preparation.planId;
  const list=await h.batches.list(actor,tenant);assert.equal(list.plans.length,2);assert.equal(list.groups.length,2);
  const active=list.groups.find(g=>g.current.id===latest),stopped=list.groups.find(g=>g.current.id===old);
  assert.deepEqual(active.current.pages,[2,3]);assert.equal(active.current.status,'waiting_service');assert.equal(stopped.current.status,'canceled');assert.notEqual(active.curriculumId,stopped.curriculumId);
  const history=await h.batches.getPlan(actor,tenant,old),current=await h.batches.getPlan(actor,tenant,latest);assert.equal(history.currentPlan,null);assert.equal(current.currentPlan,null);assert.deepEqual(current.models.missing,['understand']);assert.equal(current.models.currentAvailable,false);assert.equal(current.models.savedAvailable,false);assert.equal(current.budget.used,0);assert.equal(h.calls.length,0);
  await assert.rejects(h.batches.jobAction(actor,tenant,old,history.jobs[0].id,{requestId:randomUUID(),useCurrentModels:true},'resume'),e=>e.code==='BATCH_CHANGED');
  assert.equal((await h.batches.list(f.other.id,f.beta.id)).groups.length,0);assert.equal(compactPageRange([1,2,3,5,7,8]),'1—3、5、7—8');
});

test('拆课中途更换模型：明确采用当前模型后只继续剩余段，保持预算和历史调用',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:7});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id,p=await h.batches.createPlan(actor,tenant,h.planInput());await h.batches.runNext();let d=await h.batches.getPlan(actor,tenant,p.id);const budget=d.budget.id;assert.equal(d.jobs[0].completedSegments,1);
  await replaceModel(f,h);await h.batches.runNext();d=await h.batches.getPlan(actor,tenant,p.id);assert.equal(d.jobs[0].status,'waiting_service');assert.equal(d.models.changed,true);assert.equal(d.models.savedAvailable,false);assert.equal(d.models.currentAvailable,true);
  const request={requestId:randomUUID(),useCurrentModels:true};await h.batches.jobAction(actor,tenant,p.id,d.jobs[0].id,request,'resume');await h.batches.jobAction(actor,tenant,p.id,d.jobs[0].id,request,'resume');await h.drain();d=await h.batches.getPlan(actor,tenant,p.id);
  assert.equal(d.revision,1);assert.equal(d.budget.id,budget);assert.equal(d.budget.used,210);assert.equal(d.budget.limit,500000);assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan'&&c.input.pages.some(x=>x.number===1)).length,1);
  assert.equal((await f.database.query("SELECT count(*)::int n FROM speaking.audit_events WHERE action='batch.plan_models_updated' AND target_id=$1",[p.id])).rows[0].n,1);
});

test('逐课制作中途采用当前模型保留理解结果，只继续生成与复核，预算不重置',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id,p=await h.batches.createPlan(actor,tenant,h.planInput());await h.drain();const batch=await h.batches.createBatch(actor,tenant,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});await h.authoring.runNext();let b=await h.batches.getBatch(actor,tenant,batch.id),course=b.courses[0],before=await h.authoring.get(actor,tenant,course.jobId);assert.equal(before.stage,'generate');assert.equal(before.budget.used,70);
  const replacement=await replaceModel(f,h);await h.authoring.runNext();b=await h.batches.getBatch(actor,tenant,batch.id);assert.equal(b.courses[0].models.currentAvailable,true);assert.equal(b.courses[0].models.savedAvailable,false);
  await h.batches.resumeCourse(actor,tenant,batch.id,course.id,{requestId:randomUUID(),useCurrentModels:true});await h.drain(h.authoring);const after=await h.authoring.get(actor,tenant,course.jobId);
  assert.equal(after.status,'reviewable');assert.deepEqual(after.understanding,before.understanding);assert.equal(after.budget.id,before.budget.id);assert.equal(after.budget.used,210);
  const calls=(await f.database.query('SELECT purpose,connection_id FROM speaking.authoring_calls WHERE job_id=$1 ORDER BY created_at',[course.jobId])).rows;assert.deepEqual(calls.map(c=>c.purpose),['understand','generate','review']);assert.equal(calls[0].connection_id,h.connection.id);assert.ok(calls.slice(1).every(c=>c.connection_id===replacement.id));
});

test('未知用量保留预算预留，明确更换模型后可继续且不清除原调用和进度',async t=>{
  const f=await accountFixture(t);let broken=true;const h=await batchFixture(f,{pages:2,invoke:async args=>{if(broken&&args.input.workflow==='batch-scan')throw Object.assign(Error('transport'),{code:'AUTHORING_OUTCOME_UNKNOWN'});}});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id,p=await h.batches.createPlan(actor,tenant,h.planInput());await h.drain();let d=await h.batches.getPlan(actor,tenant,p.id);assert.equal(d.jobs[0].status,'unknown');
  await replaceModel(f,h);const request={requestId:randomUUID(),useCurrentModels:true,retryConfirmed:true};const count=h.calls.length;broken=false;
  await h.batches.jobAction(actor,tenant,p.id,d.jobs[0].id,request,'resume');await h.drain();d=await h.batches.getPlan(actor,tenant,p.id);
  assert.equal(d.revision,1);assert.equal(d.budget.used,140);assert.equal(d.budget.reserved,20000);assert.equal(h.calls.length,count+2);
  const unknown=(await h.models.usage(f.platform.id)).find(c=>c.plan_job_id===d.jobs[0].id&&c.status==='unknown');assert.equal(unknown.token_total,null);

});

test('仅更新全局模型不静默切换已有完整配置，未执行任务也可明确按原模型继续',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id,s=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1,2]});
  const j=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:s.id});let policy=(await h.models.list(f.platform.id)).policy;await h.models.updatePolicy(f.platform.id,{version:policy.version,enabled:false,defaultTokenBudget:500000});await h.authoring.runNext();assert.equal((await h.authoring.get(actor,tenant,j.id)).status,'waiting_service');
  await replaceModel(f,h,{revoke:false});policy=(await h.models.list(f.platform.id)).policy;await h.models.updatePolicy(f.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000});
  const waiting=await h.authoring.get(actor,tenant,j.id);assert.equal(waiting.models.savedAvailable,true);assert.equal(waiting.models.changed,true);
  await h.authoring.resume(actor,tenant,j.id,{});await h.drain(h.authoring);assert.equal((await h.authoring.get(actor,tenant,j.id)).status,'reviewable');
  const calls=(await f.database.query('SELECT connection_id FROM speaking.authoring_calls WHERE job_id=$1',[j.id])).rows;assert.equal(calls.length,3);assert.ok(calls.every(c=>c.connection_id===h.connection.id));
});
