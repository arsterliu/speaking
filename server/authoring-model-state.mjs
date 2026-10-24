import { requireValue } from './errors.mjs';

// No credentials or provider names leave this readiness check. Old requests keep
// their original connection; adopting current bindings is an explicit resume.
export async function authoringModelState(tx,snapshot,purposes) {
  const enabled=(await tx.query('SELECT enabled FROM speaking.authoring_policy WHERE id=1')).rows[0].enabled;
  const bindings=(await tx.query('SELECT purpose,connection_id FROM speaking.authoring_bindings')).rows;
  const current=Object.fromEntries(bindings.map(x=>[x.purpose,x.connection_id]));
  const valid=(await tx.query(`SELECT v.connection_id,v.purpose FROM speaking.authoring_validations v
    JOIN speaking.authoring_connections c ON c.id=v.connection_id WHERE v.passed AND NOT c.revoked`)).rows;
  const available=(config,p)=>!!config?.[p]&&valid.some(v=>v.connection_id===config[p]&&v.purpose===p);
  const missing=purposes.filter(p=>!available(current,p));
  return {current,state:{enabled,currentAvailable:enabled&&!missing.length,savedAvailable:enabled&&purposes.every(p=>available(snapshot,p)),missing,changed:purposes.some(p=>snapshot?.[p]!==current[p])}};
}

export async function currentAuthoringModels(tx,snapshot,purposes,budgetId) {
  const {current,state}=await authoringModelState(tx,snapshot,purposes);
  requireValue(state.enabled,'AUTHORING_MODEL_UNAVAILABLE','课程制作尚未开放，请先开启课程制作设置。',409);
  const names={understand:'材料理解',generate:'课程生成',review:'内容复核'};
  requireValue(state.currentAvailable,'AUTHORING_MODEL_UNAVAILABLE',`请先测试并启用${state.missing.map(p=>names[p]).join('、')}模型，再继续。`,409);
  const usage=(await tx.query("SELECT count(*)::int n FROM speaking.authoring_calls WHERE budget_id=$1 AND (status='running' OR token_total IS NULL)",[budgetId])).rows[0];
  requireValue(!usage.n,'AUTHORING_TOKENS_UNKNOWN','本次制作有正在处理或用量待核实的调用，请先核实；切换模型不会清零用量。',409);
  return current;
}
