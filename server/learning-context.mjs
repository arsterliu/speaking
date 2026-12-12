import {randomUUID} from 'node:crypto';
import {requireValue} from './errors.mjs';
export const within = tx => ({ query: (...args) => tx.query(...args), transaction: work => work(tx) });
export function learningId(value) { requireValue(typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value),'INVALID_ID','标识无效。'); return value; }
export function learningText(value, max=120) { requireValue(typeof value==='string' && value.trim() && value.length<=max && !/[\u0000-\u001f]/u.test(value),'INVALID_INPUT','请填写有效文本。'); return value.trim(); }
export async function learningAudit(tx,actor,tenant,action,target,details={}) {
  await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[randomUUID(),actor,tenant,action,target,JSON.stringify(details)]);
}
