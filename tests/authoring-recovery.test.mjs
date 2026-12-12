import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {validateWorkflowStage} from '../server/authoring-workflow.mjs';
import {callDiagnostic} from '../server/authoring-call-diagnostics.mjs';

async function start(f,h){
 const actor=f.owner.id,tenant=f.alpha.id;
 const s=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
 return{actor,tenant,job:await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:s.id})};
}

test('等待上限可单独修改，不需要重新认证；调用和任务使用相同的持久截止时间',async t=>{
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1});t.after(()=>h.close());const {actor,tenant,job}=await start(f,h);
 const snapshot=await h.models.snapshot();
 await assert.rejects(h.models.setTimeoutSeconds(actor,h.connection.id,{timeoutSeconds:1800}),{code:'AUTHORING_FORBIDDEN'});
 for(const value of [29,3601,1.5,'600',null,undefined])await assert.rejects(h.models.setTimeoutSeconds(f.platform.id,h.connection.id,{timeoutSeconds:value}),{code:'AUTHORING_INVALID'});
 await h.models.setTimeoutSeconds(f.platform.id,h.connection.id,{timeoutSeconds:1800});assert.deepEqual(await h.models.snapshot(),snapshot);assert.equal(h.calls.length,0);
 const callId=randomUUID();await f.database.transaction(tx=>h.models.beginCall(tx,{id:callId,connectionId:h.connection.id,purpose:'understand',jobId:job.id,actor,tenant}));
 const c=(await f.database.query('SELECT * FROM speaking.authoring_calls WHERE id=$1',[callId])).rows[0];
 assert.equal(Math.round((new Date(c.deadline_at)-new Date(c.created_at))/1000),1860);
 const deadline=(await f.database.query('SELECT lease_until FROM speaking.authoring_jobs WHERE id=$1',[job.id])).rows[0].lease_until;assert.equal(new Date(deadline).getTime(),new Date(c.deadline_at).getTime());
 await h.models.setTimeoutSeconds(f.platform.id,h.connection.id,{timeoutSeconds:30});
 await f.database.query("UPDATE speaking.authoring_calls SET created_at=now()-interval '4 minutes' WHERE id=$1",[callId]);await h.authoring.recover();
 assert.equal((await h.models.usage(f.platform.id)).find(x=>x.id===callId).status,'running','旧的三分钟判断不能中断仍在等待范围内的调用');
 await f.database.query("UPDATE speaking.authoring_calls SET deadline_at=now()-interval '1 second' WHERE id=$1",[callId]);await h.authoring.recover();
 assert.equal((await h.models.usage(f.platform.id)).find(x=>x.id===callId).status,'unknown');assert.equal(h.calls.length,0);
});

test('恢复先沿用已校验的完整结果，不重复生成，不自动采用或发布',async t=>{
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1});t.after(()=>h.close());const {actor,tenant,job}=await start(f,h);
 await h.authoring.runNext();const raw=(await f.database.query('SELECT * FROM speaking.authoring_jobs WHERE id=$1',[job.id])).rows[0],result=validateWorkflowStage('generate',syntheticProposal(raw.source_snapshot.sources),raw.source_snapshot.sources,raw.outputs,undefined,raw.requirements),callId=randomUUID();
 await f.database.transaction(tx=>h.models.beginCall(tx,{id:callId,connectionId:h.connection.id,purpose:'generate',jobId:job.id,actor,tenant}));
 await h.models.finishCall(callId,'succeeded',{input:40,output:30});
 await f.database.query('INSERT INTO speaking.authoring_call_outputs(call_id,output) VALUES($1,$2::jsonb)',[callId,JSON.stringify(result)]);
 await f.database.query("UPDATE speaking.authoring_jobs SET status='unknown',active_call=$2 WHERE id=$1",[job.id,callId]);
 const replacement=await h.models.save(f.platform.id,{name:'恢复后的模型',protocol:'openai-compatible',baseURL:'https://example.com',model:'fixture-new',vision:false,apiKey:'synthetic-recovery-key'});
 for(const purpose of ['understand','generate','review']){await h.models.certifyFixture(f.platform.id,replacement.id,purpose,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await h.models.activate(f.platform.id,replacement.id,purpose);}
 const count=h.calls.length;
 const attempts=await Promise.allSettled([h.authoring.resume(actor,tenant,job.id,{useCurrentModels:true}),h.authoring.resume(actor,tenant,job.id,{useCurrentModels:true})]);
 assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);assert.equal(h.calls.length,count);
 let resumed=await h.authoring.get(actor,tenant,job.id);assert.equal(resumed.stage,'review');assert.equal(resumed.status,'queued');assert.deepEqual(resumed.candidate,result);
 await h.drain(h.authoring);resumed=await h.authoring.get(actor,tenant,job.id);assert.equal(resumed.status,'reviewable');assert.deepEqual(h.calls.slice(count).map(x=>x.purpose),['review']);
 assert.equal(h.calls.at(-1).connection.id,replacement.id,'沿用已保存结果后，剩余环节按明确选择使用当前模型');
 assert.equal((await h.authoring.getDraft(actor,tenant,resumed.draftId)).approval,'unreviewed');
 assert.equal((await f.database.query("SELECT count(*)::int AS n FROM speaking.audit_events WHERE action='authoring.result_restored' AND target_id=$1",[job.id])).rows[0].n,1);
});

test('未知用量预留仍受课程预算约束，增加预算后能继续，无需手填用量',async t=>{
 let interrupted=false;
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1,invoke:async args=>{if(interrupted&&args.purpose==='generate')throw Object.assign(new Error('synthetic timeout'),{code:'AUTHORING_OUTCOME_UNKNOWN',timedOut:true});}});t.after(()=>h.close());
 const {actor,tenant,job}=await start(f,h);interrupted=true;await h.authoring.updateBudget(actor,tenant,job.id,{limit:100,version:1});await h.drain(h.authoring);
 let paused=await h.authoring.get(actor,tenant,job.id);assert.equal(paused.status,'unknown');assert.equal(paused.budget.used,70);assert.equal(paused.budget.reserved,30);assert.equal(paused.budget.remaining,0);assert.equal(paused.diagnostic.kind,'timeout');
 const count=h.calls.length;await assert.rejects(h.authoring.resume(actor,tenant,job.id,{}),{code:'AUTHORING_CONFIRM_REQUIRED'});
 await h.authoring.resume(actor,tenant,job.id,{retryConfirmed:true});await h.drain(h.authoring);assert.equal(h.calls.length,count);paused=await h.authoring.get(actor,tenant,job.id);assert.equal(paused.status,'waiting_service');
 interrupted=false;await h.authoring.updateBudget(actor,tenant,job.id,{limit:100000,version:paused.budget.version});await h.authoring.resume(actor,tenant,job.id,{});await h.drain(h.authoring);
 const done=await h.authoring.get(actor,tenant,job.id);assert.equal(done.status,'reviewable');assert.equal(done.budget.used,210);assert.equal(done.budget.reserved,30);assert.equal(done.budget.unresolved,1);
 assert.equal(callDiagnostic({code:'AUTHORING_OUTCOME_UNKNOWN',timedOut:true}).kind,'timeout');
});
