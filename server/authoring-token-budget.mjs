import { randomUUID } from 'node:crypto';
import { requireValue } from './errors.mjs';

export function validTokenLimit(value) {
  requireValue(Number.isSafeInteger(value) && value >= 1 && value <= 1000000000, 'AUTHORING_INVALID', 'token 预算须为 1—10 亿的整数。');
  return value;
}
export function tokenTotal(tokens) {
  return tokens && ['input','output'].every(k => Number.isSafeInteger(tokens[k]) && tokens[k] >= 0)
    && Number.isSafeInteger(tokens.input + tokens.output) ? tokens.input + tokens.output : null;
}
export async function createTokenBudget(tx, { actor, tenant, kind = 'course', limit }) {
  const id = randomUUID();
  const policy = (await tx.query('SELECT default_token_budget FROM speaking.authoring_policy WHERE id=1')).rows[0];
  await tx.query('INSERT INTO speaking.authoring_token_budgets(id,kind,owner_tenant_id,created_by,token_limit) VALUES($1,$2,$3,$4,$5)', [id,kind,tenant,actor,validTokenLimit(limit ?? policy.default_token_budget)]);
  return id;
}
export async function tokenBudget(tx, id) {
  const r = (await tx.query(`SELECT b.id,b.kind,b.token_limit,b.version,
    coalesce(sum(c.token_total),0) AS used,
    coalesce(sum(c.reserved_tokens) FILTER(WHERE c.token_total IS NULL),0) AS reserved,
    count(c.id) FILTER(WHERE c.status='running')::int AS running,
    count(c.id) FILTER(WHERE c.status<>'running' AND c.token_total IS NULL)::int AS unresolved
    FROM speaking.authoring_token_budgets b LEFT JOIN speaking.authoring_calls c ON c.budget_id=b.id
    WHERE b.id=$1 GROUP BY b.id`, [id])).rows[0];
  if (!r) return null;
  const used=Number(r.used),reserved=Number(r.reserved),charged=used+reserved;
  return { id:r.id, kind:r.kind, limit:r.token_limit, used,reserved,charged, remaining:Math.max(0,r.token_limit-charged), running:r.running, unresolved:r.unresolved, version:r.version };
}
export async function changeTokenBudget(tx, { actor, tenant, id, limit, version }) {
  validTokenLimit(limit);
  const r = (await tx.query('UPDATE speaking.authoring_token_budgets SET token_limit=$4,version=version+1 WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND version=$3 RETURNING id', [id,tenant,version,limit])).rows[0];
  requireValue(r, 'AUTHORING_CHANGED', '预算已变化，请刷新后重新保存。', 409);
  await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [randomUUID(),actor,tenant,'authoring.token_budget_changed',id,JSON.stringify({limit,version})]);
  return tokenBudget(tx,id);
}
