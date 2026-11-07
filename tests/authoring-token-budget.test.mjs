import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { batchFixture } from './helpers/batch-fixture.mjs';
import { tokenTotal } from '../server/authoring-token-budget.mjs';
import { callAuthoringModel } from '../server/authoring-provider.mjs';

test('课程 token 预算贯穿修改与发布更新，追加仅影响目标课程，无调用次数限制',async t=>{
  const f=await accountFixture(t);let invalid=false,missing=false;
  const h=await batchFixture(f,{pages:2,invoke:async args=>{
    if(invalid&&args.purpose==='generate')return{data:{invalid:true},tokens:{input:40,output:30}};
    if(missing&&args.purpose==='generate')throw Object.assign(new Error('synthetic interrupted'),{code:'AUTHORING_OUTCOME_UNKNOWN'});
  }});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id;
  const selected=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
  const create=()=>h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selected.id});
  let job=await create(),j=await h.authoring.get(actor,tenant,job.id);
  assert.equal(j.budget.limit,500000);assert.equal(j.budget.used,0);
  await assert.rejects(h.authoring.updateBudget(f.teacher.id,tenant,job.id,{limit:70,version:1}),{code:'AUTHORING_FORBIDDEN'});
  await assert.rejects(h.authoring.updateBudget(f.other.id,f.beta.id,job.id,{limit:70,version:1}),{code:'AUTHORING_NOT_FOUND'});
  await h.authoring.updateBudget(actor,tenant,job.id,{limit:70,version:1});
  await h.authoring.runNext();const count=h.calls.length;await h.authoring.runNext();j=await h.authoring.get(actor,tenant,job.id);
  assert.equal(h.calls.length,count);assert.equal(j.status,'waiting_service');assert.equal(j.stage,'generate');assert.equal(j.budget.used,70);
  await assert.rejects(h.authoring.updateBudget(actor,tenant,job.id,{limit:210,version:1}),{code:'AUTHORING_CHANGED'});
  await h.authoring.updateBudget(actor,tenant,job.id,{limit:210,version:j.budget.version});await h.authoring.resume(actor,tenant,job.id,{});await h.drain(h.authoring);
  j=await h.authoring.get(actor,tenant,job.id);assert.equal(j.status,'reviewable');assert.equal(j.budget.used,210);
  const draft=await h.authoring.getDraft(actor,tenant,j.draftId);assert.equal(draft.budget.id,j.budget.id);
  const revision=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selected.id,draftId:draft.id,revision:1,feedback:'缩短对话'});
  assert.equal((await h.authoring.get(actor,tenant,revision.id)).budget.id,j.budget.id);
  await h.authoring.updateBudget(actor,tenant,revision.id,{limit:10000,version:j.budget.version});
  invalid=true;
  // Ten failed paid responses must be counted, while no hidden eight-call cap remains.
  for(let i=0;i<10;i++){
    await h.authoring.runNext();const failed=await h.authoring.get(actor,tenant,revision.id);
    // One automatic structural repair is permitted; subsequent paid failures
    // pause and require an explicit retry, while every response is charged.
    assert.equal(failed.status,i===0?'queued':'failed');
    if(i>0)await h.authoring.resume(actor,tenant,revision.id,{retryConfirmed:true});
  }
  invalid=false;await h.drain(h.authoring);const candidate=await h.authoring.get(actor,tenant,revision.id);
  assert.equal(candidate.status,'reviewable');assert.equal(candidate.budget.used,1050);
  await h.authoring.adopt(actor,tenant,revision.id,{revision:1});const adopted=await h.authoring.getDraft(actor,tenant,draft.id);assert.equal(adopted.budget.id,j.budget.id);assert.equal(adopted.budget.used,1050);
  // Publishing edits reuse the existing work draft and its budget.
  await f.database.query("UPDATE speaking.authoring_drafts SET approval='published' WHERE id=$1",[draft.id]);
  await h.publication.createRevision(actor,tenant,draft.id,{requestId:randomUUID(),revision:2});
  assert.equal((await h.authoring.getDraft(actor,tenant,draft.id)).budget.used,1050);
  const fresh=await create();assert.equal((await h.authoring.get(actor,tenant,fresh.id)).budget.used,0);
  missing=true;await h.authoring.runNext();await h.authoring.runNext();const pending=await h.authoring.get(actor,tenant,fresh.id);
  assert.equal(pending.status,'unknown');assert.equal(pending.budget.remaining,449930);assert.equal(pending.budget.unresolved,1);assert.equal(pending.budget.reserved,50000);
  const unknown=(await h.models.usage(f.platform.id)).find(c=>c.job_id===fresh.id&&c.token_total===null);
  const before=h.calls.length;missing=false;await h.authoring.resume(actor,tenant,fresh.id,{retryConfirmed:true});await h.drain(h.authoring);
  const continued=await h.authoring.get(actor,tenant,fresh.id);assert.equal(continued.status,'reviewable');assert.equal(h.calls.length,before+2);
  assert.equal(continued.budget.used,210);assert.equal(continued.budget.reserved,50000);assert.equal(continued.budget.unresolved,1);
  assert.equal((await h.models.usage(f.platform.id)).find(c=>c.id===unknown.id).token_total,null,'未知实际用量始终保留，继续制作无需编造用量');
  await assert.rejects(h.models.reconcile(actor,unknown.id,{input:1,output:2,note:'fixture evidence'}),{code:'AUTHORING_FORBIDDEN'});
  await h.models.reconcile(f.platform.id,unknown.id,{input:40,output:30,note:'Synthetic request ledger verified'});
  await assert.rejects(h.models.reconcile(f.platform.id,unknown.id,{input:40,output:30,note:'same'}),{code:'AUTHORING_CHANGED'});
  const reconciled=await h.authoring.get(actor,tenant,fresh.id);assert.equal(reconciled.budget.used,280);assert.equal(reconciled.budget.reserved,0);
  assert.equal((await f.database.query("SELECT count(*)::int AS n FROM speaking.audit_events WHERE action='authoring.tokens_reconciled'")).rows[0].n,1);
});

test('token 统计拒绝缺失、负数和溢出；Anthropic 缓存输入只计一次',async()=>{
  for(const tokens of [null,{}, {input:null,output:1},{input:-1,output:1},{input:0.5,output:1},{input:Number.MAX_SAFE_INTEGER,output:1}])assert.equal(tokenTotal(tokens),null);
  assert.equal(tokenTotal({input:0,output:0}),0);
  const r=await callAuthoringModel({connection:{protocol:'anthropic',base_url:'https://example.com',model:'fixture'},key:'fixture',purpose:'understand',input:{},fetchImpl:async()=>new Response(JSON.stringify({content:[{type:'text',text:'{"summary":"fixture"}'}],usage:{input_tokens:20,output_tokens:10,cache_creation_input_tokens:30,cache_read_input_tokens:40}}))});
  assert.deepEqual(r.tokens,{input:90,output:10});
});

test('最后一次响应可超出阈值，取消后进程中断的调用可恢复并核实',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2});t.after(()=>h.close());
  const actor=f.owner.id,tenant=f.alpha.id,selected=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
  const j=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selected.id});
  await h.authoring.updateBudget(actor,tenant,j.id,{limit:1,version:1});await h.authoring.runNext();
  const used=await h.authoring.get(actor,tenant,j.id);assert.equal(used.budget.used,70);assert.equal(used.budget.remaining,0);
  const count=h.calls.length;await h.authoring.runNext();assert.equal(h.calls.length,count);await h.authoring.cancel(actor,tenant,j.id);
  const next=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:selected.id}),callId=randomUUID();
  await f.database.transaction(tx=>h.models.beginCall(tx,{id:callId,connectionId:h.connection.id,purpose:'understand',jobId:next.id,actor,tenant}));
  await h.authoring.cancel(actor,tenant,next.id);
  await f.database.query("UPDATE speaking.authoring_calls SET created_at=now()-interval '4 minutes',deadline_at=now()-interval '1 second' WHERE id=$1",[callId]);
  await h.authoring.recover();assert.equal((await h.models.usage(f.platform.id)).find(c=>c.id===callId).status,'unknown');
  await h.models.finishCall(callId,'succeeded',{input:40,output:30});
  await h.models.finishCall(callId,'succeeded',{input:100,output:100});
  assert.equal((await h.authoring.get(actor,tenant,next.id)).budget.used,70);
  assert.equal((await h.authoring.get(actor,tenant,next.id)).status,'canceled');
});
