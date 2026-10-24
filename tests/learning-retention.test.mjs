import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { insertSyntheticAttempt, syntheticConfig, syntheticResult } from './helpers/feedback.mjs';
import { createLearningRetention } from '../server/learning-retention.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { createServiceUsage } from '../server/service-usage.mjs';

const pronunciation = { config: syntheticConfig, normalize: async audio => audio,
  assessorFactory: async () => ({ assess: async () => syntheticResult() }) };

test('I6 清除学习内容受机构权限限制，保留用量且不能重放原会话', async t => {
  const f = await accountFixture(t), l = await seedLearning(f, { pronunciation });
  const retention = createLearningRetention(f.database), request = { taskId: l.task.id, requestId: randomUUID() };
  const view = await l.learning.start(l.principal, request);
  const input = await insertSyntheticAttempt(f.database, f.alpha.id, view.id);
  await l.learning.assess(l.principal, view.id, input);
  for (const actor of [f.teacher, f.student, f.other, f.platform]) {
    await assert.rejects(retention.preview(actor.id, f.alpha.id, f.studentMember.id));
    await assert.rejects(retention.deleteStudent(actor.id, f.alpha.id, f.studentMember.id, { confirmed: true, before: new Date().toISOString() }));
  }
  await assert.rejects(retention.preview(f.owner.id, f.beta.id, f.studentMember.id));
  const preview = await retention.preview(f.owner.id, f.alpha.id, f.studentMember.id);
  assert.equal(preview.count, 1);
  await assert.rejects(retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { ...preview, confirmed: true }));
  const inputDelete = { confirmed: true, before: preview.before };
  assert.deepEqual(await retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, inputDelete), { deleted: 1 });
  assert.deepEqual(await retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, inputDelete), { deleted: 0 });
  const tombstone = (await f.database.query('SELECT * FROM speaking.learning_sessions WHERE id=$1', [view.id])).rows[0];
  assert.equal(tombstone.state, null); assert.equal(tombstone.public_view, null); assert.equal(tombstone.lease_id, null);
  for (const table of ['learning_assessments', 'learning_requests', 'learning_media']) assert.equal((await f.database.query(`SELECT count(*)::int AS n FROM speaking.${table} WHERE session_id=$1`, [view.id])).rows[0].n, 0);
  assert.equal((await l.learning.list(l.principal)).records.length, 0);
  assert.equal((await l.catalog.results(f.teacher.id, f.alpha.id, l.task.id))[0].result, null);
  await assert.rejects(l.learning.get(l.principal, view.id), { code: 'LEARNING_CONTENT_DELETED' });
  await assert.rejects(l.learning.start(l.principal, request), { code: 'LEARNING_CONTENT_DELETED' });
  await assert.rejects(l.learning.assess(l.principal, view.id, input), { code: 'LEARNING_CONTENT_DELETED' });
  const usage = await createServiceUsage(f.database).read(f.platform.id, f.alpha.id);
  assert.equal(usage.periods[0].practicesUsed, 1); assert.equal(usage.periods[0].assessmentsUsed, 1); assert.equal(usage.rows.length, 1);
  const audit = (await f.database.query("SELECT details FROM speaking.audit_events WHERE action='learning.content_deleted'", [])).rows;
  assert.deepEqual(audit.map(row => row.details), [{ reason: 'institution_request' }]);
});

test('I6 到期清理预览不写库，批次只清到期内容并可重复执行', async t => {
  const f = await accountFixture(t), l = await seedLearning(f);
  const first = await l.learning.start(l.principal, { taskId: l.task.id, requestId: randomUUID() });
  await l.learning.stop(l.principal, first.id);
  const second = await l.learning.start(l.principal, { taskId: l.task.id, requestId: randomUUID() });
  await f.database.query("UPDATE speaking.learning_sessions SET started_at=now()-interval '31 days' WHERE id=$1", [first.id]);
  const retention = createLearningRetention(f.database, { days: 30 });
  assert.deepEqual(await retention.sweep({ dryRun: true }), { dryRun: true, days: 30, eligible: 1 });
  assert.ok((await l.learning.get(l.principal, first.id)).id);
  assert.equal((await retention.sweep()).deleted, 1);
  assert.equal((await retention.sweep()).deleted, 0);
  assert.equal((await l.learning.get(l.principal, second.id)).id, second.id);
  assert.equal((await f.database.query("SELECT count(*)::int AS n FROM speaking.audit_events WHERE action='learning.content_deleted' AND actor_id IS NULL")).rows[0].n, 1);
});

test('I6 删除预览时间有效，核对后新建会话不清除；审计失败回滚删除', async t => {
  const f = await accountFixture(t), l = await seedLearning(f);
  const old = await l.learning.start(l.principal, { taskId: l.task.id, requestId: randomUUID() });
  const retention = createLearningRetention(f.database);
  const preview = await retention.preview(f.owner.id, f.alpha.id, f.studentMember.id);
  await l.learning.stop(l.principal, old.id);
  const recent = await l.learning.start(l.principal, { taskId: l.task.id, requestId: randomUUID() });
  // Millisecond precision is sufficient even on a fast test machine.
  await f.database.query('UPDATE speaking.learning_sessions SET started_at=$2 WHERE id=$1', [recent.id, new Date(Date.parse(preview.before) + 1)]);
  await assert.rejects(retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { confirmed: true, before: new Date(Date.now() + 10000).toISOString() }));
  await assert.rejects(retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { confirmed: false, before: preview.before }));
  const failing = createLearningRetention({ ...f.database, transaction: work => f.database.transaction(tx => work({ query: (sql, values) => {
    if (sql.startsWith('INSERT INTO speaking.audit_events')) throw new Error('synthetic audit failure');
    return tx.query(sql, values);
  } })) });
  await assert.rejects(failing.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { confirmed: true, before: preview.before }));
  assert.equal((await l.learning.get(l.principal, old.id)).id, old.id);
  assert.equal((await retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { confirmed: true, before: preview.before })).deleted, 1);
  assert.equal((await l.learning.get(l.principal, recent.id)).id, recent.id);
});

test('I6 评测返回期间删除，迟到结果不能复活内容，实扣仍为未知', async t => {
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const f = await accountFixture(t), l = await seedLearning(f, { pronunciation: { ...pronunciation,
    assessorFactory: async () => ({ assess: async () => { started(); return pending; } }) } });
  const view = await l.learning.start(l.principal, { taskId: l.task.id, requestId: randomUUID() });
  const input = await insertSyntheticAttempt(f.database, f.alpha.id, view.id);
  const feedback = l.learning.assess(l.principal, view.id, input);
  const rejected = assert.rejects(feedback, { code: 'LEARNING_CONTENT_DELETED' });
  await entered;
  const retention = createLearningRetention(f.database), preview = await retention.preview(f.owner.id, f.alpha.id, f.studentMember.id);
  await retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { confirmed: true, before: preview.before });
  release(syntheticResult()); await rejected;
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM speaking.learning_assessments')).rows[0].n, 0);
  assert.equal((await f.database.query('SELECT state FROM speaking.learning_sessions WHERE id=$1', [view.id])).rows[0].state, null);
  const usage = await createServiceUsage(f.database).read(f.platform.id, f.alpha.id);
  assert.equal(usage.rows.length, 1); assert.equal(usage.rows[0].actualCny, null);
});

test('I6 删除 HTTP 接口校验登录、机构选择、CSRF 和负责人权限', async t => {
  const f = await accountFixture(t), l = await seedLearning(f);
  await l.learning.start(l.principal, { taskId: l.task.id, requestId: randomUUID() });
  const server = createWorkspaceApp({ ...f, learning: l.learning, catalog: l.catalog });
  server.listen(Number(new URL(f.baseURL).port), '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const login = await f.signIn(f.owner);
  const request = (path, { cookie = login.cookie, csrf, tenant = f.alpha.id, method = 'GET', body } = {}) => fetch(f.baseURL + path, {
    method, headers: { cookie, origin: f.baseURL, 'content-type': 'application/json', 'x-tenant-id': tenant, ...(csrf ? { 'x-csrf-token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const context = await (await request('/api/workspace/context')).json();
  await request('/api/workspace/switch', { method: 'POST', csrf: context.csrf, body: { tenantId: f.alpha.id } });
  const path = `/api/org/${f.alpha.id}/students/${f.studentMember.id}/learning-records`;
  assert.equal((await request(path, { cookie: '' })).status, 401);
  assert.equal((await request(path, { tenant: f.beta.id })).status, 409);
  const preview = await (await request(path)).json(); assert.equal(preview.count, 1);
  const body = { confirmed: true, before: preview.before };
  assert.equal((await request(path, { method: 'DELETE', body })).status, 403);
  const result = await request(path, { method: 'DELETE', csrf: context.csrf, body });
  assert.equal(result.status, 200); assert.deepEqual(await result.json(), { deleted: 1 });
  assert.deepEqual(await (await request('/health/ready')).json(), { ready: true });
});
