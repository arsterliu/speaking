import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/http.mjs';
import { createStore } from '../server/store.mjs';
import { loadConfig } from '../server/providers.mjs';
import { createPracticeSettingsStore } from '../server/practice-settings.mjs';

async function app(context) {
  const server = createApp({ store: createStore(), config: loadConfig({}), practiceSettingsStore: createPracticeSettingsStore() });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function client(base) {
  const response = await fetch(`${base}/api/config`);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const config = await response.json();
  return { config, cookie, headers: { Cookie: cookie, 'X-CSRF-Token': config.csrf, Origin: base, 'Content-Type': 'application/json' } };
}

test('HTTP正常任务、跨身份隔离、CSRF和私有文件限制', async context => {
  const base = await app(context);
  const first = await client(base);
  const second = await client(base);
  assert.equal(first.config.capabilities.live, false);
  assert.equal(JSON.stringify(first.config).includes('API_KEY'), false);
  const created = await fetch(`${base}/api/sessions`, { method: 'POST', headers: first.headers, body: JSON.stringify({ mode: 'dynamic', provider: 'demo' }) });
  assert.equal(created.status, 201);
  const session = await created.json();
  assert.equal((await fetch(`${base}/api/sessions/${session.id}`, { headers: { Cookie: second.cookie } })).status, 404);
  assert.equal((await fetch(`${base}/api/sessions/${session.id}/stop`, { method: 'POST', headers: { ...first.headers, Origin: 'https://malicious.example' }, body: '{}' })).status, 403);
  assert.equal((await fetch(`${base}/api/sessions/${session.id}/stop`, { method: 'POST', headers: { Cookie: first.cookie }, body: '{}' })).status, 403);
  assert.equal((await fetch(`${base}/.env.local`)).status, 404);
  const viewScript = await fetch(`${base}/practice-view.js`);
  assert.equal(viewScript.status, 200);
  assert.match(viewScript.headers.get('content-type'), /javascript/u);
  assert.equal((await fetch(`${base}/conversation.mjs`)).status, 404);
  const advanced = await fetch(`${base}/api/sessions/${session.id}/turns`, { method: 'POST', headers: first.headers, body: JSON.stringify({ text: 'Yes', revision: 0, requestId: 'first' }) });
  assert.equal((await advanced.json()).step, 'bananas');
  assert.equal((await fetch(`${base}/api/sessions/${session.id}`, { method: 'DELETE', headers: first.headers })).status, 200);
  assert.equal((await fetch(`${base}/api/sessions/${session.id}`, { headers: first.headers })).status, 404);
});

test('未知字段类型、超大请求、无效JSON和未配置真实服务不会崩溃', async context => {
  const base = await app(context);
  const user = await client(base);
  const send = body => fetch(`${base}/api/sessions`, { method: 'POST', headers: user.headers, body });
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('null')).status, 400);
  assert.equal((await send(JSON.stringify({ provider: 'live', mode: 'dynamic' }))).status, 503);
  assert.equal((await send(JSON.stringify({ mode: 'oops' }))).status, 400);
  assert.equal((await send(' '.repeat(12 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await fetch(`${base}/api/config`)).status, 200);
});

test('有效45秒大录音不触发Base64校验栈溢出，畸形填充仍被拒绝', async context => {
  const base = await app(context);
  const user = await client(base);
  const initial = await fetch(`${base}/api/sessions`, { method: 'POST', headers: user.headers, body: '{}' });
  const session = await initial.json();
  const frames = 45 * 48000;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  const send = base64 => fetch(`${base}/api/sessions/${session.id}/turns`, { method: 'POST', headers: user.headers, body: JSON.stringify({ revision: 0, requestId: 'long-audio', audio: { mimeType: 'audio/wav', base64 } }) });
  for (const base64 of ['AB=C', 'YWJjZA===', 'YWJjZA=!', 'YWJjZA==\n']) assert.equal((await send(base64)).status, 400);
  const uploaded = await send(bytes.toString('base64'));
  assert.equal(uploaded.status, 200);
  const result = await uploaded.json();
  assert.equal(result.attempts[0].technicalError, 'SPEECH_NOT_CONFIGURED');
  assert.equal(result.step, 'apples');
});
