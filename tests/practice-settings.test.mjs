import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApp } from '../server/http.mjs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';
import { fruitAdapter } from '../server/courses.mjs';

const defaults = { provider: 'live', mode: 'dynamic', partyCourseId: 'surprise-party-oral-v1', consent: false, classroomReviewed: false, classroomConsent: false };
const live = { ...defaults, provider: 'live', mode: 'dynamic', consent: true, classroomReviewed: true, classroomConsent: true };
const recommended = { ...defaults };

test('旧成人确认不开放课堂；两项教师确认缺一项均在创建前阻止', async context => {
  const { base, calls } = await app(context, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' } });
  const user = await client(base);
  for (const patch of [{ classroomReviewed: false, classroomConsent: false }, { classroomReviewed: true, classroomConsent: false }, { classroomReviewed: false, classroomConsent: true }]) {
    assert.equal((await user.post('/api/practice-settings', { ...live, ...patch })).status, 200);
    const blocked = await user.post('/api/practice/sessions', { courseId: 'fruit-picnic' });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, 'CLASSROOM_NOT_READY');
  }
  assert.equal(calls(), 0);
});

test('课堂会话绑定来源，拒绝成人评测；撤回授权阻止云端操作但允许结束', async context => {
  const { base, calls } = await app(context, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' } });
  const user = await client(base);
  await user.post('/api/practice-settings', live);
  const session = await (await user.post('/api/practice/sessions', { courseId: 'fruit-picnic' })).json();
  assert.equal(session.classroom, true);
  const initialCalls=calls();
  for (const suffix of ['pronunciation', 'pronunciation-audio']) {
    const response = await user.post(`/api/sessions/${session.id}/${suffix}`, { adultOnly: true, consent: true });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'ADULT_ASSESSMENT_ONLY');
  }
  await user.post('/api/practice-settings', { ...live, classroomConsent: false });
  for (const action of ['turns', 'help', 'translations', 'language-review', 'language-review-audio']) {
    const response = await user.post(`/api/sessions/${session.id}/${action}`, {});
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'CLASSROOM_NOT_READY');
  }
  assert.equal((await user.post(`/api/sessions/${session.id}/stop`, {})).status, 200);
  assert.equal(calls(), initialCalls);
});

test('课堂字段必须成对且为布尔值，旧四字段保存不会继承课堂确认', async () => {
  const store = await settingsStore();
  store.set('owner', live);
  for (const patch of [{ classroomConsent: 'true' }, { classroomReviewed: 1 }]) {
    assert.throws(() => store.set('owner', { ...live, ...patch }), { code: 'INVALID_PRACTICE_SETTINGS' });
  }
  const { classroomReviewed, classroomConsent, ...legacy } = live;
  assert.throws(() => store.set('owner', { ...legacy, classroomConsent: true }), { code: 'INVALID_PRACTICE_SETTINGS' });
  store.set('owner', legacy);
  assert.equal(store.get('owner').classroomConsent, false);
  assert.equal(store.get('owner').classroomReviewed, false);
});

test('练习固定真实动态但不默认授权，无配置时不转模拟', async () => {
  const store = await settingsStore();
  const config = { textKey: 'test-only', speechKey: 'test-only' };
  assert.deepEqual(store.get('new', config), recommended);
  for (const partial of [{}, { textKey: 'test-only' }, { speechKey: 'test-only' }]) assert.deepEqual(store.get('new', partial), defaults);
  store.set('saved', defaults);
  assert.deepEqual(store.get('saved', config), defaults);
  assert.deepEqual(store.get('other', config), recommended);
});

async function settingsStore(options) {
  const module = await import('../server/practice-settings.mjs').catch(() => null);
  assert.ok(module?.createPracticeSettingsStore, '缺少独立可注入的练习设置存储');
  return module.createPracticeSettingsStore(options);
}

function temporaryFile(context) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'speaking-settings-'));
  context.after(() => {
    assert.equal(dirname(directory), tmpdir());
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return join(directory, 'settings.json');
}

async function app(context, { config = loadConfig({}), settings, identitySecret = Buffer.alloc(32, 1), speech = true, unavailable = false } = {}) {
  const practiceSettingsStore = settings || await settingsStore();
  const entries = new Map([fruitAdapter, ...['surprise-party-oral-v1', 'surprise-party-draft'].map(id => ({ ...fruitAdapter, course: { ...fruitAdapter.course, id, sceneId: 'surprise-party' } }))].map(adapter => [adapter.course.id, adapter]));
  if (unavailable) entries.delete(defaults.partyCourseId);
  const courses = { get: id => entries.get(id), list: () => [...entries.values()].map(({ course }) => ({ ...course, available: true })) };
  let calls = 0;
  const provider = createProvider({ mode: 'demo', config: loadConfig({}) });
  provider.mode = 'live';
  provider.capabilities.speech = speech;
  provider.synthesize = async () => { calls += 1; throw new Error('禁止供应商调用'); };
  const engine = createEngine({ store: createStore(), config, courses, providerFactory: () => provider });
  const server = createApp({ engine, config, practiceSettingsStore, identitySecret });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, calls: () => calls };
}

async function client(base, cookie) {
  const response = await fetch(`${base}/api/config`, { headers: cookie ? { Cookie: cookie } : {} });
  const config = await response.json();
  cookie ||= response.headers.get('set-cookie').split(';')[0];
  const headers = { Cookie: cookie, 'X-CSRF-Token': config.csrf, Origin: base, 'Content-Type': 'application/json' };
  return { config, cookie, headers, post: (path, body) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }) };
}

test('设置默认低风险，按所有者隔离且读写副本不泄漏', async () => {
  const store = await settingsStore();
  assert.deepEqual(store.get('a'), defaults);
  const input = { ...live };
  store.set('a', input);
  input.mode = 'fixed';
  const result = store.get('a');
  result.consent = false;
  assert.deepEqual(store.get('a'), live);
  assert.deepEqual(store.get('b'), defaults);
});

test('设置白名单拒绝非法字段、枚举与类型，不改已有记录', async () => {
  const store = await settingsStore();
  for (const patch of [{ key: 'secret' }, { provider: 'other' }, { mode: 'other' }, { partyCourseId: 'fruit' }, { consent: 'true' }, { consent: 1 }]) {
    assert.throws(() => store.set('a', { ...defaults, ...patch }), { code: 'INVALID_PRACTICE_SETTINGS' });
  }
  for (const input of [null, [], {}, { provider: 'demo' }]) assert.throws(() => store.set('a', input), { code: 'INVALID_PRACTICE_SETTINGS' });
  assert.deepEqual(store.get('a'), defaults);
});

test('独立设置文件重启可恢复且仅保存白名单，不写会话或密钥', async context => {
  const file = temporaryFile(context);
  const store = await settingsStore({ file });
  store.set('a', live);
  store.set('b', defaults);
  const restarted = await settingsStore({ file });
  assert.deepEqual(restarted.get('a'), live);
  assert.deepEqual(restarted.get('b'), defaults);
  const serialized = fs.readFileSync(file, 'utf8');
  assert.equal(/textKey|speechKey|transcript|requests/u.test(serialized), false);
});

test('持久化失败不得提前更新内存，损坏文件不得静默覆盖', async context => {
  const file = temporaryFile(context);
  let fail = false;
  const fsImpl = { ...fs, renameSync: (...args) => { if (fail) throw new Error('injected rename'); return fs.renameSync(...args); } };
  const store = await settingsStore({ file, fsImpl });
  store.set('a', defaults);
  const before = fs.readFileSync(file, 'utf8');
  fail = true;
  assert.throws(() => store.set('a', live), /injected rename/u);
  assert.deepEqual(store.get('a'), defaults);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dirname(file)), ['settings.json']);
  fs.writeFileSync(file, '{broken');
  await assert.rejects(settingsStore({ file }), { code: 'PRACTICE_SETTINGS_INVALID' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('config 返回当前 owner 设置，保存不调用服务；跨 owner 和 CSRF 不可写', async context => {
  const { base, calls } = await app(context, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' } });
  const first = await client(base);
  const second = await client(base);
  assert.deepEqual(first.config.practiceSettings, recommended);
  const saved = await first.post('/api/practice-settings', live);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), live);
  assert.deepEqual((await client(base, first.cookie)).config.practiceSettings, live);
  assert.deepEqual((await client(base, second.cookie)).config.practiceSettings, recommended);
  const blocked = await fetch(`${base}/api/practice-settings`, { method: 'POST', headers: { ...first.headers, Origin: 'http://evil.test' }, body: JSON.stringify(defaults) });
  assert.equal(blocked.status, 403);
  assert.equal((await first.post('/api/practice-settings', { ...live, textKey: 'forbidden' })).status, 400);
  assert.equal(calls(), 0);
});

test('同一签名身份跨临时服务重启恢复设置，但不会暴露其他 owner 或配置秘密', async context => {
  const file = temporaryFile(context);
  const config = { ...loadConfig({}), textKey: 'test-text-secret', speechKey: 'test-speech-secret' };
  const first = await app(context, { config, settings: await settingsStore({ file }) });
  const user = await client(first.base);
  await user.post('/api/practice-settings', live);
  const restarted = await app(context, { config, settings: await settingsStore({ file }) });
  const restored = await client(restarted.base, user.cookie);
  assert.deepEqual(restored.config.practiceSettings, live);
  assert.deepEqual((await client(restarted.base)).config.practiceSettings, recommended);
  assert.equal(/test-text-secret|test-speech-secret|settings.*owner/u.test(JSON.stringify(restored.config)), false);
});

test('无授权或缺少文字语音能力不得开始真实练习，允许撤回授权', async context => {
  for (const config of [loadConfig({}), { ...loadConfig({}), textKey: 'test-only' }, { ...loadConfig({}), speechKey: 'test-only' }]) {
    const { base, calls } = await app(context, { config });
    const user = await client(base);
    assert.equal((await user.post('/api/practice/sessions', { courseId: fruitAdapter.course.id })).status, 403);
    assert.equal((await user.post('/api/practice-settings', live)).status, 503);
    assert.deepEqual((await client(base, user.cookie)).config.practiceSettings, defaults);
    assert.equal(calls(), 0);
  }
  const { base } = await app(context, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' } });
  const user = await client(base);
  assert.equal((await user.post('/api/practice-settings', { ...live, consent: false })).status, 200);
});

test('练习创建只接受 courseId，固定当前真实动态；撤回不改已有会话', async context => {
  const { base, calls } = await app(context, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' } });
  const user = await client(base);
  assert.equal((await user.post('/api/practice-settings', live)).status, 200);
  for (const body of [{}, { courseId: defaults.partyCourseId, provider: 'demo' }, { courseId: defaults.partyCourseId, mode: 'fixed' }, { courseId: 'surprise-party-draft' }, { courseId: 'unknown' }]) {
    assert.equal((await user.post('/api/practice/sessions', body)).status, 400);
  }
  const created = await user.post('/api/practice/sessions', { courseId: defaults.partyCourseId });
  assert.equal(created.status, 201);
  const session = await created.json();
  assert.equal(session.provider, 'live');
  assert.equal(session.mode, 'dynamic');
  assert.equal(session.courseId, defaults.partyCourseId);
  assert.equal((await user.post('/api/practice-settings', { ...live, mode: 'fixed', partyCourseId: 'surprise-party-draft' })).status, 400);
  const next = await user.post('/api/practice/sessions', { courseId: 'surprise-party-draft' });
  assert.equal(next.status, 400);
  assert.equal((await user.post('/api/practice-settings', defaults)).status, 200);
  assert.equal((await user.post('/api/practice/sessions', { courseId: defaults.partyCourseId })).status, 403);
  const old = await fetch(`${base}/api/sessions/${session.id}`, { headers: user.headers }).then(response => response.json());
  assert.equal(old.mode, 'dynamic');
  assert.equal(old.courseId, defaults.partyCourseId);
  assert.equal((await user.post('/api/sessions', { provider: 'demo', mode: 'fixed', courseId: fruitAdapter.course.id })).status, 201);
  assert.equal(calls(), 2); // Both accepted starts synthesize missing opening audio.
});

test('练习入口重新检查已保存授权、当前配置能力及供应商语音能力', async context => {
  for (const options of [{ config: loadConfig({}) }, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' }, speech: false }]) {
    const settings = await settingsStore();
    const { base, calls } = await app(context, { ...options, settings });
    const user = await client(base);
    settings.set(user.cookie.split('=')[1].split('.')[0], live);
    assert.equal((await user.post('/api/practice/sessions', { courseId: fruitAdapter.course.id })).status, 503);
    assert.equal(calls(), 0);
  }
  const settings = await settingsStore();
  const { base } = await app(context, { settings, config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' } });
  const user = await client(base);
  settings.set(user.cookie.split('=')[1].split('.')[0], { ...live, consent: false });
  assert.equal((await user.post('/api/practice/sessions', { courseId: fruitAdapter.course.id })).status, 403);
});

test('已授权用户在服务配置缺失时也可以撤回，不调用供应商', async context => {
  const settings = await settingsStore();
  const { base, calls } = await app(context, { settings });
  const user = await client(base);
  settings.set(user.cookie.split('=')[1].split('.')[0], live);
  assert.equal((await user.post('/api/practice-settings', defaults)).status, 200);
  assert.equal((await client(base, user.cookie)).config.practiceSettings.consent, false);
  assert.equal((await user.post('/api/practice/sessions', { courseId: fruitAdapter.course.id })).status, 403);
  assert.equal(calls(), 0);
});

test('选定版本不可用时不偷偷换课，管理与脚本静态路由使用安全头', async context => {
  const { base } = await app(context, { config: { ...loadConfig({}), textKey: 'test-only', speechKey: 'test-only' }, unavailable: true });
  const user = await client(base);
  await user.post('/api/practice-settings', live);
  assert.equal((await user.post('/api/practice/sessions', { courseId: defaults.partyCourseId })).status, 400);
  const manage = await fetch(`${base}/manage`);
  assert.equal(manage.status, 200);
  assert.match(manage.headers.get('content-security-policy'), /frame-ancestors 'none'/u);
  assert.equal(await manage.text(), await fetch(`${base}/`).then(response => response.text()));
  const script = await fetch(`${base}/child-view.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/u);
});
