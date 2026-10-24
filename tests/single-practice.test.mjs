import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createPracticeSettingsStore } from '../server/practice-settings.mjs';
import { createCourses, partyDraftPath } from '../server/courses.mjs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';

const settings = { provider: 'live', mode: 'dynamic', partyCourseId: 'surprise-party-oral-v1', consent: false, classroomReviewed: false, classroomConsent: false };

test('产品设置只支持最新真实动态，服务缺失也不静默转模拟', () => {
  const store = createPracticeSettingsStore();
  assert.deepEqual(store.get('owner'), settings);
  for (const patch of [{ provider: 'demo' }, { mode: 'fixed' }, { partyCourseId: 'surprise-party-draft' }]) {
    assert.throws(() => store.set('owner', { ...settings, ...patch }), { code: 'INVALID_PRACTICE_SETTINGS' });
  }
});

test('旧文件只读归一，模拟不继承授权，真实确认保留，不删除历史文件', context => {
  const directory = mkdtempSync(join(tmpdir(), 'speaking-single-'));
  context.after(() => { assert.equal(dirname(directory), tmpdir()); rmSync(directory, { recursive: true, force: true }); });
  const file = join(directory, 'settings.json');
  const contents = JSON.stringify({ version: 1, settings: [
    { owner: 'demo', settings: { provider: 'demo', mode: 'fixed', partyCourseId: 'surprise-party-draft', consent: true } },
    { owner: 'live', settings: { provider: 'live', mode: 'fixed', partyCourseId: 'surprise-party-draft', consent: true } }
  ] });
  writeFileSync(file, contents);
  const store = createPracticeSettingsStore({ file });
  assert.deepEqual(store.get('demo'), settings);
  assert.deepEqual(store.get('live'), { ...settings, consent: true });
  assert.equal(readFileSync(file, 'utf8'), contents);
});

test('归档旧课不显示、不能新建，但旧会话仍按原版本读取', { skip: !existsSync(partyDraftPath) }, async () => {
  const courses = createCourses();
  assert.equal(courses.list().some(item => item.id === 'surprise-party-draft'), false);
  const archived = courses.get('surprise-party-draft');
  assert.ok(archived);
  const store = createStore();
  const historicalEngine = createEngine({ store, courses: { get: id => id === archived.course.id ? { ...archived, archived: false } : courses.get(id), list: () => courses.list() }, providerFactory: () => createProvider({ mode: 'demo' }) });
  const historical = await historicalEngine.createSession('owner', { courseId: archived.course.id });
  const engine = createEngine({ store, courses, providerFactory: () => createProvider({ mode: 'demo' }) });
  await assert.rejects(engine.createSession('owner', { courseId: archived.course.id }), { code: 'INVALID_COURSE' });
  assert.equal(engine.get('owner', historical.id).courseVersion, historical.courseVersion);
  assert.equal(engine.get('owner', historical.id).readOnly, true);
  assert.equal(engine.get('owner', historical.id).status, 'stopped');
  for (const action of ['submit', 'help', 'skip']) {
    await assert.rejects(engine[action]('owner', historical.id, { revision: historical.revision, requestId: crypto.randomUUID(), text: 'Calling Mum.', kind: 'example' }), { code: 'COURSE_ARCHIVED' });
  }
  await assert.rejects(engine.translate('owner', historical.id, { messageId: historical.conversation[0].id }), { code: 'COURSE_ARCHIVED' });
  assert.equal(store.get(historical.id).courseId, archived.course.id);
  assert.equal(store.get(historical.id).status, 'active');
});

test('页面移除旧版和模式控件，保留数据确认、语速和开发文字验证', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const pattern of [/id="choose-party-legacy"/u, /id="manage-party-course"/u, /name="mode"/u, /name="provider"/u, /id="management-advanced"/u]) assert.doesNotMatch(html, pattern);
  for (const id of ['live-consent', 'save-settings', 'debug-panel', 'choose-party-warmup']) assert.ok(html.includes(`id="${id}"`));
  assert.match(html, /value="0\.5"/u);
  assert.match(html, /value="0\.75" selected/u);
});
