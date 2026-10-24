import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import sharp from 'sharp';
import { accountFixture } from './helpers/accounts.mjs';
import { createContentMaterials } from '../server/content-materials.mjs';
import { parseMaterialFile } from '../server/material-parser.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { parseMaterialPageRange } from '../public/workspace-materials.js';
import { tinyPdf } from './helpers/material-files.mjs';

const fail = (work, code) => assert.rejects(work, error => error.code === code);
const source = (extra = {}) => ({ requestId: randomUUID(), title: 'Fruit lesson', kind: 'text', text: 'I like apples. Do you like bananas?',
  files: [], usageNote: 'Synthetic self-authored test material', allowAdapt: true, allowDownload: false, ...extra });

test('I8a1 real local parsers: image, PDF text/page rendering, invalid input and cancellation', async t => {
  const png = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const image = await parseMaterialFile({ bytes: png, mimeType: 'image/png' });
  assert.equal(image.pages[0].kind, 'image'); assert.equal(image.pages[0].text, ''); assert.ok(image.pages[0].preview.length);
  const pdf = await parseMaterialFile({ bytes: tinyPdf(), mimeType: 'application/pdf', selectedPages: [2] });
  assert.equal(pdf.pageCount, 2); assert.deepEqual(pdf.pages.map(p => p.number), [2]);
  assert.match(pdf.pages[0].text, /Lesson 2 apples/); assert.ok(pdf.pages[0].preview.length);
  await fail(parseMaterialFile({ bytes: Buffer.from('not a pdf'), mimeType: 'application/pdf' }), 'INVALID_PDF');
  await fail(parseMaterialFile({ bytes: tinyPdf(), mimeType: 'application/pdf', selectedPages: [3] }), 'INVALID_PAGE_RANGE');
  await fail(parseMaterialFile({ bytes: tinyPdf(501), mimeType: 'application/pdf' }), 'TOO_MANY_PAGES');
  await fail(parseMaterialFile({ bytes: png, mimeType: 'image/jpeg' }), 'INVALID_IMAGE');
  await fail(parseMaterialFile({ bytes: png, mimeType: 'image/png' }, { signal: AbortSignal.abort() }), 'PARSE_CANCELED');
});

test('I8a1 material ownership, revisions, durable jobs and HTTP boundaries', async t => {
  const f = await accountFixture(t), { database: db, platform, owner, other, teacher, student, alpha, beta } = f;
  let calls = 0;
  const parse = async ({ mimeType,selectedPages=[] }) => { calls++; return { pageCount: 2, pages: mimeType === 'application/pdf'
    ? [{ number: 1, kind: 'text_image', state: 'ready', text: `Extracted ${calls}`, preview: Buffer.from('fixture-png') }, { number: 2, state: 'failed', text: '', note: 'Synthetic page failure' }].filter(p=>!selectedPages.length||selectedPages.includes(p.number))
    : [{ number: 1, state: 'ready', kind: 'image', text: '', preview: Buffer.from('fixture-png') }] }; };
  const service = createContentMaterials(db, { autoRun: false, parser: parse }); t.after(() => service.close());
  let shared, own, fileSource;
  await t.test('platform internal stays private; explicit sharing lets two institutions reuse one version', async () => {
    shared = await service.create(platform.id, null, source());
    assert.equal(shared.visibility, 'platform_internal');
    assert.equal((await service.list(owner.id, alpha.id, { scope: 'public' })).items.length, 0);
    await fail(service.get(owner.id, alpha.id, shared.id), 'MATERIAL_NOT_FOUND');
    await service.changeState(platform.id, null, shared.id, { version: shared.version, action: 'share', confirmed: true });
    shared = await service.get(platform.id, null, shared.id);
    for (const [actor, tenant] of [[owner, alpha], [other, beta]]) {
      const read = await service.get(actor.id, tenant.id, shared.id); assert.equal(read.canEdit, false);
      await service.select(actor.id, tenant.id, shared.id, { requestId: randomUUID(), revision: 1, pages: [1] });
    }
    assert.equal((await service.selections(owner.id, alpha.id)).length, 1);
    assert.equal((await service.selections(other.id, beta.id)).length, 1);
    assert.notEqual((await service.selections(owner.id, alpha.id))[0].id, (await service.selections(other.id, beta.id))[0].id);
    await fail(service.savePages(owner.id, alpha.id, shared.id, { version: shared.version, pages: [{ number: 1, text: 'overwrite' }] }), 'MATERIAL_NOT_FOUND');
  });
  await t.test('private sources and author permission: no platform bypass, students denied, scoped teacher sharing', async () => {
    own = await service.create(owner.id, alpha.id, source({ title: 'Private lesson' }));
    await fail(service.get(other.id, beta.id, own.id), 'MATERIAL_NOT_FOUND');
    await fail(service.get(platform.id, null, own.id), 'MATERIAL_NOT_FOUND');
    await fail(service.list(student.id, alpha.id), 'MATERIAL_FORBIDDEN');
    await fail(service.list(teacher.id, alpha.id), 'MATERIAL_FORBIDDEN');
    await service.setAuthor(owner.id, alpha.id, { membershipId: f.teacherMember.id, enabled: true });
    await fail(service.get(teacher.id, alpha.id, own.id), 'MATERIAL_NOT_FOUND');
    await service.setEditors(owner.id, alpha.id, own.id, { version: own.version, membershipIds: [f.teacherMember.id] });
    assert.equal((await service.get(teacher.id, alpha.id, own.id)).canEdit, true);
    await fail(service.changeState(teacher.id, alpha.id, own.id, { action: 'share', confirmed: true, version: 2 }), 'MATERIAL_FORBIDDEN');
    await service.setAuthor(owner.id, alpha.id, { membershipId: f.teacherMember.id, enabled: false });
    await fail(service.get(teacher.id, alpha.id, own.id), 'MATERIAL_FORBIDDEN');
  });
  await t.test('create/upload idempotency, actual file type, incomplete upload and durable metadata', async () => {
    const args = source({ kind: 'pdf', text: undefined, files: [{ name: 'lesson.pdf', mimeType: 'application/pdf', size: tinyPdf().length }] });
    fileSource = await service.create(owner.id, alpha.id, args);
    assert.equal((await service.create(owner.id, alpha.id, args)).id, fileSource.id);
    await fail(service.create(owner.id, alpha.id, { ...args, title: 'Changed' }), 'REQUEST_CONFLICT');
    await fail(service.start(owner.id, alpha.id, fileSource.id, { requestId: randomUUID(), version: fileSource.version }), 'UPLOAD_INCOMPLETE');
    await fail(service.upload(owner.id, alpha.id, fileSource.id, fileSource.files[0].id, Buffer.alloc(tinyPdf().length)), 'INVALID_FORMAT');
    await service.upload(owner.id, alpha.id, fileSource.id, fileSource.files[0].id, tinyPdf());
    await service.upload(owner.id, alpha.id, fileSource.id, fileSource.files[0].id, tinyPdf());
    const different = tinyPdf(); different[different.length - 1] = 32;
    await fail(service.upload(owner.id, alpha.id, fileSource.id, fileSource.files[0].id, different), 'FILE_CHANGED');
  });
  await t.test('jobs save partial results; retry produces candidate instead of overwriting teacher text', async () => {
    const jobInput = { requestId: randomUUID(), version: fileSource.version, pages: [1, 2] };
    const started = await service.start(owner.id, alpha.id, fileSource.id, jobInput);
    assert.equal((await service.start(owner.id, alpha.id, fileSource.id, jobInput)).id, started.id);
    assert.equal(calls, 0); await service.runNext(); assert.equal(calls, 1);
    let detail = await service.get(owner.id, alpha.id, fileSource.id); assert.equal(detail.job.status, 'partial');
    assert.equal(detail.pages[0].text, 'Extracted 1');
    detail = await service.savePages(owner.id, alpha.id, detail.id, { version: detail.version, pages: [{ number: 1, text: 'Teacher correction', reviewed: true }, { number: 2, excluded: true }] });
    await fail(service.savePages(owner.id, alpha.id, detail.id, { version: 1, pages: [{ number: 1, text: 'stale' }] }), 'MATERIAL_CHANGED');
    await service.start(owner.id, alpha.id, detail.id, { requestId: randomUUID(), version: detail.version, pages: [1] }); await service.runNext();
    detail = await service.get(owner.id, alpha.id, detail.id);
    assert.equal(detail.pages[0].text, 'Teacher correction'); assert.equal(detail.pages[0].candidateText, 'Extracted 2');
    await fail(service.select(owner.id, alpha.id, detail.id, { requestId: randomUUID(), revision: detail.revision, pages: [1] }), 'MATERIAL_NOT_READY');
    detail = await service.savePages(owner.id, alpha.id, detail.id, { version: detail.version, pages: [{ number: 1, candidateAction: 'discard' }] });
    await service.select(owner.id, alpha.id, detail.id, { requestId: randomUUID(), revision: detail.revision, pages: [1] });
    await fail(service.changeState(owner.id, alpha.id, detail.id, { version: detail.version, action: 'delete', confirmed: true }), 'MATERIAL_REFERENCED');
  });
  await t.test('published material revision stays pinned while platform corrects a new draft', async () => {
    const updated = await service.savePages(platform.id, null, shared.id, { version: shared.version, pages: [{ number: 1, text: 'New platform draft' }] });
    assert.equal((await service.get(owner.id, alpha.id, shared.id)).pages[0].text, 'I like apples. Do you like bananas?');
    await fail(service.binary(other.id, beta.id, fileSource.id, fileSource.files[0].id, 'files', 1), 'MATERIAL_NOT_FOUND');
    await service.changeState(platform.id, null, shared.id, { version: updated.version, action: 'share', confirmed: true });
    assert.equal((await service.get(other.id, beta.id, shared.id)).pages[0].text, 'New platform draft');
    const old = (await db.query('SELECT pages FROM speaking.material_revisions WHERE material_id=$1 AND revision=1', [shared.id])).rows[0];
    assert.match(old.pages[0].text, /I like apples/);
    const selected = (await service.selections(owner.id, alpha.id)).find(x => x.materialId === shared.id);
    assert.match((await service.getSelection(owner.id, alpha.id, selected.id)).pages[0].text, /I like apples/);
    await fail(service.getSelection(other.id, beta.id, selected.id), 'MATERIAL_NOT_FOUND');
  });
  await t.test('cancel/restart and overdue leases never rerun completed work automatically', async () => {
    let row = await service.get(owner.id, alpha.id, fileSource.id);
    await service.start(owner.id, alpha.id, row.id, { requestId: randomUUID(), version: row.version, pages: [1] });
    await service.cancel(owner.id, alpha.id, row.id); const before = calls;
    const restarted = createContentMaterials(db, { autoRun: false, parser: parse });
    assert.equal(await restarted.runNext(), false); assert.equal(calls, before);
    row = await restarted.get(owner.id, alpha.id, row.id); assert.equal(row.job.status, 'canceled');
    await restarted.start(owner.id, alpha.id, row.id, { requestId: randomUUID(), version: row.version, pages: [1] });
    await db.query("UPDATE speaking.material_jobs SET status='running',lease_until=now()-interval '1 minute' WHERE status='queued'");
    await restarted.runNext(); assert.equal((await restarted.get(owner.id, alpha.id, row.id)).job.status, 'interrupted'); assert.equal(calls, before); await restarted.close();
  });
  await t.test('binary and preview endpoints enforce login, tenant selection, author rights and CSRF', async () => {
    const app = createWorkspaceApp({ ...f, materials: service }); app.listen(Number(new URL(f.baseURL).port), '127.0.0.1'); await once(app, 'listening');
    t.after(() => new Promise(resolve => { app.closeAllConnections(); app.close(resolve); }));
    const session = await f.signIn(owner);
    const request = (path, { method = 'GET', body, token, tenant = alpha.id, cookie = session.cookie } = {}) => fetch(`${f.baseURL}${path}`, { method, headers: { cookie, 'Content-Type': 'application/json', Origin: f.baseURL, 'X-Tenant-Id': tenant, ...(token ? { 'X-CSRF-Token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ctx = await (await request('/api/workspace/context')).json();
    await request('/api/workspace/switch', { method: 'POST', token: ctx.csrf, body: { tenantId: alpha.id } });
    const path = `/api/org/${alpha.id}/materials`;
    assert.equal((await request(path)).status, 200);
    assert.equal((await request(path, { tenant: beta.id })).status, 409);
    assert.equal((await request(path, { cookie: '' })).status, 401);
    assert.equal((await request(path, { method: 'POST', body: source() })).status, 403);
    const file = await request(`${path}/${fileSource.id}/files/${fileSource.files[0].id}`);
    assert.equal(file.status, 200); assert.equal(file.headers.get('cache-control'), 'private, no-store'); assert.match(file.headers.get('content-disposition'), /^attachment/);
    const publicResult = await request(`/api/platform/materials/${shared.id}`); assert.equal(publicResult.status, 403);
    const pending=await service.get(owner.id,alpha.id,fileSource.id),resumeBody={jobId:pending.job.id,version:pending.version};
    assert.equal((await request(`${path}/${fileSource.id}/resume`,{method:'POST',body:resumeBody})).status,403);
    assert.equal((await request(`${path}/${fileSource.id}/resume`,{method:'POST',body:resumeBody,token:ctx.csrf})).status,202);
    await service.cancel(owner.id,alpha.id,fileSource.id);
    const preparedVersion=(await service.get(owner.id,alpha.id,fileSource.id)).version;
    const preparePath=`${path}/${fileSource.id}/prepare`,prepareBody={version:preparedVersion};
    assert.equal((await request(preparePath,{method:'POST',body:prepareBody})).status,403);
    assert.equal((await request(preparePath,{method:'POST',body:prepareBody,token:ctx.csrf,tenant:beta.id})).status,409);
    assert.equal((await request(preparePath,{method:'POST',body:{...prepareBody,studentText:'private'},token:ctx.csrf})).status,400);
    const prepared=await request(preparePath,{method:'POST',body:prepareBody,token:ctx.csrf});assert.equal(prepared.status,202);
    assert.ok((await prepared.json()).preparation);
    const scopePath=`${path}/${fileSource.id}/scope`,scopeBody={version:preparedVersion,preparationId:randomUUID(),excludedPages:[]};
    assert.equal((await request(scopePath,{method:'POST',body:scopeBody})).status,403);
    assert.equal((await request(scopePath,{method:'POST',body:scopeBody,token:ctx.csrf,tenant:beta.id})).status,409);
    assert.equal((await request(scopePath,{method:'POST',body:{...scopeBody,model:'injected'},token:ctx.csrf})).status,400);
  });
  await t.test('material status and duplicate search never expose other tenant private originals', async () => {
    const privateCopy = await service.create(other.id, beta.id, source({ kind: 'pdf', files: [{ name: 'beta.pdf', size: tinyPdf().length, mimeType: 'application/pdf' }] }));
    await service.upload(other.id, beta.id, privateCopy.id, privateCopy.files[0].id, tinyPdf());
    assert.deepEqual(await service.duplicates(owner.id, alpha.id, fileSource.id), []);
    let row = await service.get(platform.id, null, shared.id);
    await service.changeState(platform.id, null, shared.id, { version: row.version, action: 'retire', confirmed: true });
    await fail(service.get(owner.id, alpha.id, shared.id), 'MATERIAL_NOT_FOUND');
    assert.equal((await service.selections(owner.id, alpha.id)).find(x => x.materialId === shared.id).state, 'retired');
    const selected = (await service.selections(owner.id, alpha.id)).find(x => x.materialId === shared.id);
    assert.match((await service.getSelection(owner.id, alpha.id, selected.id)).pages[0].text, /I like apples/);
    row = await service.get(platform.id, null, shared.id);
    await service.changeState(platform.id, null, shared.id, { version: row.version, action: 'revoke', confirmed: true });
    await fail(service.getSelection(owner.id, alpha.id, selected.id), 'MATERIAL_UNAVAILABLE');
    const disposable = await service.create(owner.id, alpha.id, source());
    await service.changeState(owner.id, alpha.id, disposable.id, { version: 1, action: 'delete', confirmed: true });
    await fail(service.get(owner.id, alpha.id, disposable.id), 'MATERIAL_NOT_FOUND');
    assert.deepEqual((await db.query('SELECT pages FROM speaking.material_revisions WHERE material_id=$1', [disposable.id])).rows[0].pages, []);
  });
});

test('page range accepts single pages/ranges and refuses excessive, invalid or unbounded expansion', () => {
  assert.deepEqual(parseMaterialPageRange('1-3, 5，3', 100), [1, 2, 3, 5]);
  for (const value of ['', '0', '4-2', '1-1000000000', '21', 'a', '1-20,21']) assert.throws(() => parseMaterialPageRange(value, 20));
});
