import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { publicationFixture } from './helpers/publication-fixture.mjs';
import { batchFixture } from './helpers/batch-fixture.mjs';

// Regression cases found during the 2026-10-15 completed-feature review.
test('authoring list does not expose source-derived content after source revocation', async t => {
  const f = await accountFixture(t), h = await publicationFixture(f);
  t.after(() => h.close());
  const course = await h.make({ shared: true });
  const source = await h.materials.get(f.platform.id, null, course.source.id);
  await h.materials.changeState(f.platform.id, null, source.id, { version: source.version, action: 'revoke', confirmed: true });
  await assert.rejects(h.authoring.get(f.teacher.id, f.alpha.id, course.job.id), e => e.code === 'MATERIAL_UNAVAILABLE');
  const list = await h.authoring.list(f.teacher.id, f.alpha.id);
  assert.equal(list.jobs.length, 1, 'retain the progress record');
  assert.doesNotMatch(JSON.stringify(list), /The robot is drawing|packageSource|"candidate"|"understanding"/);
});

test('a second batch cannot silently restart a lesson that already has unfinished work', async t => {
  const f = await accountFixture(t);
  let fail = true;
  const h = await batchFixture(f, { pages: 2, invoke: async args => {
    if (fail && args.input.requirements?.coursePlan) { fail = false; throw Object.assign(Error('synthetic uncertain result'), { code: 'AUTHORING_OUTCOME_UNKNOWN' }); }
  } });
  t.after(() => h.close());
  const actor = f.owner.id, tenant = f.alpha.id;
  const plan = await h.batches.createPlan(actor, tenant, h.planInput());
  await h.drain();
  const input = { revision: 1, lessonIds: ['lesson-1'] };
  const batch = await h.batches.createBatch(actor, tenant, plan.id, { ...input, requestId: randomUUID() });
  const before = h.calls.length;
  await assert.rejects(h.batches.createBatch(actor, tenant, plan.id, { ...input, requestId: randomUUID() }), e => e.code === 'BATCH_LESSON_IN_PROGRESS');
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM speaking.authoring_jobs')).rows[0].n, 1);
  assert.equal(h.calls.length, before);
  await h.authoring.runNext();
  assert.equal((await h.batches.getBatch(actor, tenant, batch.id)).courses[0].status, 'unknown');
  const calls = h.calls.length;
  for (const regenerateConfirmed of [false, true]) {
    await assert.rejects(h.batches.createBatch(actor, tenant, plan.id, { ...input, requestId: randomUUID(), regenerateConfirmed }), e => e.code === 'BATCH_LESSON_IN_PROGRESS');
  }
  assert.equal(h.calls.length, calls);
  await h.batches.cancelBatch(actor, tenant, batch.id, { requestId: randomUUID(), confirmed: true });
  const next = await h.batches.createBatch(actor, tenant, plan.id, { ...input, requestId: randomUUID() });
  await h.drain(h.authoring);
  assert.equal((await h.batches.getBatch(actor, tenant, next.id)).completed, 1);
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM speaking.authoring_calls WHERE batch_id=$1', [batch.id])).rows[0].n, 1, 'unknown reservation remains on the original batch');
});

test('batch reuse never gives a teacher a link to another author\'s inaccessible draft', async t => {
  const f = await accountFixture(t), h = await batchFixture(f, { pages: 2, actor: f.teacher });
  t.after(() => h.close());
  const tenant = f.alpha.id;
  const plan = await h.batches.createPlan(f.teacher.id, tenant, h.planInput());
  await h.drain();
  const input = { revision: 1, lessonIds: ['lesson-1'] };
  const ownersBatch = await h.batches.createBatch(f.owner.id, tenant, plan.id, { ...input, requestId: randomUUID() });
  await h.drain(h.authoring);
  const owned = await h.batches.getBatch(f.owner.id, tenant, ownersBatch.id);
  await assert.rejects(h.authoring.getDraft(f.teacher.id, tenant, owned.courses[0].draftId), e => e.code === 'AUTHORING_NOT_FOUND');
  const teachersBatch = await h.batches.createBatch(f.teacher.id, tenant, plan.id, { ...input, requestId: randomUUID() });
  await h.drain(h.authoring);
  const result = await h.batches.getBatch(f.teacher.id, tenant, teachersBatch.id);
  assert.notEqual(result.courses[0].draftId, owned.courses[0].draftId);
  assert.equal((await h.authoring.getDraft(f.teacher.id, tenant, result.courses[0].draftId)).id, result.courses[0].draftId);
});

test('retiring a shared source keeps existing batch progress readable while blocking new batches', async t => {
  const f = await accountFixture(t), h = await batchFixture(f, { pages: 2, actor: f.platform, tenant: null, shared: true });
  t.after(() => h.close());
  const actor = f.owner.id, tenant = f.alpha.id;
  const plan = await h.batches.createPlan(actor, tenant, h.planInput());
  await h.drain();
  const batch = await h.batches.createBatch(actor, tenant, plan.id, { requestId: randomUUID(), revision: 1, lessonIds: ['lesson-1'] });
  const source = await h.materials.get(f.platform.id, null, h.source.id);
  await h.materials.changeState(f.platform.id, null, source.id, { version: source.version, action: 'retire', confirmed: true });
  await h.drain(h.authoring);
  const progress = await h.batches.getBatch(actor, tenant, batch.id);
  assert.equal(progress.completed, 1);
  assert.equal(progress.sourceAvailable, true, 'retirement preserves existing authorized selections');
  const currentPlan = await h.batches.getPlan(actor, tenant, plan.id);
  assert.equal(currentPlan.sourceAvailable, true);
  assert.equal(currentPlan.canCreateBatch, false);
  assert.equal((await h.authoring.getDraft(actor, tenant, progress.courses[0].draftId)).id, progress.courses[0].draftId);
  await assert.rejects(h.batches.createBatch(actor, tenant, plan.id, { requestId: randomUUID(), revision: 1, lessonIds: ['lesson-1'] }), e => e.code === 'MATERIAL_UNAVAILABLE');
  const retired = await h.materials.get(f.platform.id, null, source.id);
  await h.materials.changeState(f.platform.id, null, source.id, { version: retired.version, action: 'revoke', confirmed: true });
  assert.equal((await h.batches.getBatch(actor, tenant, batch.id)).sourceAvailable, false);
  assert.equal((await h.batches.getPlan(actor, tenant, plan.id)).proposal, null);
});
