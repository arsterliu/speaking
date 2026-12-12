import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';

test('修改模型生成新配置，原任务、调用、用量、绑定及测试记录保持原值；新配置须重新测试启用',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:7});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.batches.runNext();
  const original=await h.models.connection(h.connection.id),before=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id),count=h.calls.length;
  const input={name:'修改后的模型',protocol:'openai-compatible',baseURL:'https://example.com/v1',model:'new-model',vision:true,keepCredential:true};
  await assert.rejects(h.models.edit(f.owner.id,original.id,input),e=>e.code==='AUTHORING_FORBIDDEN');
  const edited=await h.models.edit(f.platform.id,original.id,input);assert.notEqual(edited.id,original.id);assert.equal(edited.previousId,original.id);assert.equal(h.calls.length,count);
  assert.deepEqual(await h.models.connection(original.id),original);assert.deepEqual((await h.models.connection(edited.id)).credential,original.credential);
  const listed=await h.models.list(f.platform.id);assert.equal(listed.connections.find(c=>c.id===original.id).replacedBy,edited.id);assert.deepEqual(listed.connections.find(c=>c.id===edited.id).validations,[]);assert.equal(listed.connections.filter(c=>!c.replacedBy).length,1);
  assert.equal((await h.models.snapshot()).understand,original.id);await assert.rejects(h.models.activate(f.platform.id,edited.id,'understand'),e=>e.code==='AUTHORING_VALIDATION_REQUIRED');
  await h.models.certifyFixture(f.platform.id,edited.id,'understand',{requestId:randomUUID(),confirmed:true},{input:{sources:[{id:'page-1'}]}},()=>{});await h.models.activate(f.platform.id,edited.id,'understand');
  assert.equal((await h.models.snapshot()).understand,edited.id);await h.batches.runNext();assert.equal(h.calls.at(-1).connection.id,original.id);
  const after=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);assert.equal(after.budget.id,before.budget.id);assert.equal(after.budget.used,140);assert.equal(after.jobs[0].completedSegments,2);
  const audit=(await f.database.query("SELECT details FROM speaking.audit_events WHERE action='authoring.model_edited' AND target_id=$1",[edited.id])).rows;assert.deepEqual(audit.map(a=>a.details),[{previousId:original.id}]);assert.doesNotMatch(JSON.stringify({listed,audit}),/fixture-batch-not-a-real-key|"credential"|"tag"|"iv"/);
});

test('跨域修改须重新指定密钥，旧页面并发保存不能创建多个后继配置',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2});t.after(()=>h.close());
  const input={name:'新服务',protocol:'openai-compatible',baseURL:'https://new.example.com',model:'new',vision:false,keepCredential:true};
  await assert.rejects(h.models.edit(f.platform.id,h.connection.id,input),e=>e.code==='AUTHORING_KEY_REQUIRED');
  await assert.rejects(h.models.edit(f.platform.id,h.connection.id,{...input,apiKey:'synthetic-new-key'}),e=>e.code==='AUTHORING_INVALID');
  const changed={...input,keepCredential:false,apiKey:'synthetic-new-key'};
  const results=await Promise.allSettled([h.models.edit(f.platform.id,h.connection.id,changed),h.models.edit(f.platform.id,h.connection.id,changed)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'AUTHORING_CHANGED');
  const next=results.find(r=>r.status==='fulfilled').value;assert.equal(next.baseURL,input.baseURL);assert.notDeepEqual((await h.models.connection(next.id)).credential,(await h.models.connection(h.connection.id)).credential);
  await h.models.revoke(f.platform.id,next.id);const repaired=await h.models.edit(f.platform.id,next.id,changed);assert.equal(repaired.revoked,false);assert.deepEqual((await h.models.list(f.platform.id)).connections.find(c=>c.id===repaired.id).validations,[]);
  assert.equal(h.calls.length,0);assert.doesNotMatch(JSON.stringify(await h.models.list(f.platform.id)),/synthetic-new-key/);
  assert.deepEqual(await h.models.snapshot(),{});await assert.rejects(h.models.connection(h.connection.id),e=>e.code==='AUTHORING_MODEL_UNAVAILABLE');
});
