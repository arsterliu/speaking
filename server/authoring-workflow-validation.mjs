import { randomUUID } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { authoringPurposes, uuid } from './authoring-contract.mjs';
import { createTokenBudget } from './authoring-token-budget.mjs';
import { workflowInput, validateWorkflowStage, advanceWorkflow } from './authoring-workflow.mjs';

// Every POST reserves a durable workflow id before sending anything. Replaying
// that id only reads state; a restart or ambiguous remote result never retries.
export function createWorkflowValidation(database, models, access) {
  const running = new Map(); let closed = false;
  const dto = r => ({ id:r.id, status:r.status, passed:r.status==='passed'?true:['queued','running'].includes(r.status)?null:false });
  async function get(actor, id) {
    await access(actor); uuid(id);
    const r = (await database.query('SELECT * FROM speaking.authoring_workflow_tests WHERE id=$1 AND created_by=$2',[id,actor])).rows[0];
    requireValue(r,'AUTHORING_NOT_FOUND','没有这次模型测试。',404);
    if (r.status==='running' && r.lease_until < new Date() || r.status==='queued' && new Date(r.updated_at).getTime()<Date.now()-120000) {
      await database.transaction(async tx=>{
        const changed=await tx.query("UPDATE speaking.authoring_workflow_tests SET status='unknown',updated_at=now() WHERE id=$1 AND ((status='running' AND lease_until<now()) OR (status='queued' AND updated_at<now()-interval '2 minutes')) RETURNING active_call",[id]);
        if(changed.rows[0]?.active_call)await tx.query("UPDATE speaking.authoring_calls SET status='unknown',finished_at=now() WHERE id=$1 AND status='running'",[changed.rows[0].active_call]);
      });
      return get(actor,id);
    }
    return dto(r);
  }
  async function run(id, sample) {
    while (!closed) {
      let callId,tokens;
      try {
        const owner=(await database.query('SELECT created_by FROM speaking.authoring_workflow_tests WHERE id=$1',[id])).rows[0];
        await access(owner.created_by);
        const work=await database.transaction(async tx=>{
          const r=(await tx.query('SELECT * FROM speaking.authoring_workflow_tests WHERE id=$1 FOR UPDATE',[id])).rows[0];
          if(r.status!=='queued')return null;
          callId=randomUUID();
          const c=await models.beginCall(tx,{id:callId,connectionId:r.config_snapshot[r.stage],purpose:r.stage,actor:r.created_by,validation:true,validationBudgetId:r.budget_id});
          await tx.query("UPDATE speaking.authoring_workflow_tests SET status='running',active_call=$2,lease_until=(SELECT deadline_at FROM speaking.authoring_calls WHERE id=$2),updated_at=now() WHERE id=$1",[id,callId]);
          return {r,c};
        });
        if(!work)return;
        const {r,c}=work, {sources,pages,requirements}=r.source_snapshot;
        const input=workflowInput({sources,pages:pages.map(p=>({...p,hasImage:sample.images.length>0&&c.vision,visualContentOmitted:sample.images.length>0&&!c.vision}))},requirements,r.outputs,r.stage);
        const images=c.vision?sample.images:[];
        const returned=await models.execute(c,r.stage,input,images,undefined,{validation:true});tokens=returned.tokens;
        const result=validateWorkflowStage(r.stage,returned.data,sources,r.outputs,undefined,requirements);
        // Persist each schema-checked course artifact, never provider envelopes.
        await database.query('INSERT INTO speaking.authoring_call_outputs(call_id,output) VALUES($1,$2::jsonb)',[callId,JSON.stringify(result)]);
        await models.finishCall(callId,'succeeded',tokens);
        await models.connection(c.id);
        await database.transaction(async tx=>{
          const latest=(await tx.query('SELECT * FROM speaking.authoring_workflow_tests WHERE id=$1 FOR UPDATE',[id])).rows[0];
          if(latest.status!=='running'||latest.active_call!==callId)return;
          const next=advanceWorkflow(r.stage,result,r.outputs);
          next.outputs.callIds={...r.outputs.callIds,[r.stage]:callId};
          const status=next.status==='reviewable'?'passed':next.status;
          await tx.query('UPDATE speaking.authoring_workflow_tests SET status=$2,stage=$3,outputs=$4::jsonb,active_call=NULL,lease_until=NULL,updated_at=now() WHERE id=$1',[id,status,next.stage,JSON.stringify(next.outputs)]);
          // Only a full successful chain certifies these exact pinned services.
          if(status==='passed')for(const use of authoringPurposes)await tx.query('INSERT INTO speaking.authoring_validations(connection_id,purpose,call_id,passed) VALUES($1,$2,$3,true) ON CONFLICT(connection_id,purpose) DO UPDATE SET call_id=$3,passed=true,created_at=now()',[r.config_snapshot[use],use,next.outputs.callIds[use]]);
        });
      } catch(e) {
        // Recording is best effort; a crash leaves the lease for read-side
        // reconciliation, never a queue entry that could dispatch twice.
        if(callId)await models.finishCall(callId,e.code==='AUTHORING_OUTCOME_UNKNOWN'?'unknown':'invalid',tokens??e.tokens,e);
        await database.query("UPDATE speaking.authoring_workflow_tests SET status=$2,updated_at=now() WHERE id=$1 AND status IN ('queued','running')",[id,e.code==='AUTHORING_OUTCOME_UNKNOWN'?'unknown':'failed']);
        return;
      }
    }
  }
  async function start(actor, connectionId, input, sample) {
    await access(actor);uuid(connectionId);uuid(input.requestId);
    requireValue(input.confirmed===true,'AUTHORING_CONFIRM_REQUIRED','测试完整流程将产生 token 消耗，请确认。');
    requireValue(input.purpose===undefined||authoringPurposes.includes(input.purpose),'AUTHORING_INVALID','制作环节无效。');
    const matches=old=>requireValue(old.created_by===actor&&old.connection_id===connectionId&&old.purpose===(input.purpose??null),'REQUEST_CONFLICT','测试请求内容已改变。',409);
    const saved=(await database.query('SELECT * FROM speaking.authoring_workflow_tests WHERE id=$1',[input.requestId])).rows[0];
    if(saved){matches(saved);return get(actor,input.requestId);}
    const configs=input.purpose?await models.snapshot():{};
    for(const use of authoringPurposes)configs[use]=use===input.purpose?connectionId:configs[use]??connectionId;
    let vision=false;
    for(const id of new Set(Object.values(configs))){const c=await models.connection(id);requireValue(c.capability==='text','AUTHORING_CAPABILITY','完整制作流程需要文字模型服务。');vision=vision||c.vision;}
    const r=await database.transaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`authoring-workflow-test:${input.requestId}`]);
      const old=(await tx.query('SELECT * FROM speaking.authoring_workflow_tests WHERE id=$1',[input.requestId])).rows[0];
      if(old){matches(old);return {old};}
      for(const id of [...new Set(Object.values(configs))].sort()){
        const c=(await tx.query('SELECT revoked FROM speaking.authoring_connections WHERE id=$1 FOR UPDATE',[id])).rows[0];
        requireValue(c&&!c.revoked,'AUTHORING_MODEL_UNAVAILABLE','模型服务已停用。',409);
      }
      const budgetId=await createTokenBudget(tx,{actor,tenant:null,kind:'test'});
      const {sources,pages,requirements}=sample.input;
      await tx.query('INSERT INTO speaking.authoring_workflow_tests(id,created_by,connection_id,purpose,config_snapshot,budget_id,vision,source_snapshot,sample_version) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9)',[input.requestId,actor,connectionId,input.purpose??null,JSON.stringify(configs),budgetId,vision,JSON.stringify({sources,pages,requirements}),sample.kind]);
      return {created:true};
    });
    if(r.created){
      const promise=run(input.requestId,sample).catch(()=>{}).finally(()=>running.delete(input.requestId));
      running.set(input.requestId,promise);
    }
    return get(actor,input.requestId);
  }
  async function close(){closed=true;await Promise.allSettled([...running.values()]);}
  return {start,get,close};
}
