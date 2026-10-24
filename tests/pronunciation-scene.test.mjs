import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { pcmFromWave } from '../server/pronunciation-assessment.mjs';
import { createApp } from '../server/http.mjs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';
import { loadTencentConfig, createTencentAssessor } from '../server/pronunciation-tencent.mjs';
import { createPracticeSettingsStore, defaultPracticeSettings } from '../server/practice-settings.mjs';

function wave(seconds = 0.25) {
  const pcm = Math.floor(seconds * 16000) * 2;
  const bytes = Buffer.alloc(44 + pcm);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(pcm, 40);
  return { mimeType: 'audio/wav', base64: bytes.toString('base64') };
}
const result = { status: 'assessed', issues: [], segments: [{ text: 'I like apples.', offset: 0, duration: 2500000,
  accuracy: 86, fluency: 70, words: [{ word: 'apples', accuracy: 65, offset: null, duration: null, phonemes: [], errorType: null }] }] };

async function fixture(context, { assess, reservedUnits = 15, configured = true, normalize } = {}) {
  const store = createStore();
  const config = loadConfig({ DASHSCOPE_API_KEY: 'fixture-only' });
  const provider = createProvider({ mode: 'demo' });
  provider.mode = 'live'; provider.capabilities.speech = true;
  provider.transcribe = async () => ({ text: 'I like apples.' });
  const engine = createEngine({ store, config, providerFactory: () => provider });
  const settings = createPracticeSettingsStore();
  const assessmentConfig = loadTencentConfig({ TENCENT_SOE_APP_ID: '123456', TENCENT_SOE_SECRET_ID: 'fixture-secret-id',
    TENCENT_SOE_SECRET_KEY: 'fixture-secret-key', TENCENT_SOE_UNIT_PRICE: configured ? '0.005' : '', TENCENT_SOE_RESERVED_UNITS: String(reservedUnits) });
  let calls = 0;
  const server = createApp({ store, engine, config, practiceSettingsStore: settings,
    pronunciationOptions: { ...(normalize ? { normalize } : {}), config: () => assessmentConfig, assessorFactory: async () => ({ assess: async (pcm, options) => {
      calls++; assert.ok(pcm.length > 0); return assess ? assess(pcm, options) : result;
    } }) } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const connect = async () => {
    const response = await fetch(`${base}/api/config`);
    const info = await response.json();
    return { info, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': info.csrf,
      Origin: base, 'Content-Type': 'application/json' } };
  };
  const user = await connect();
  const send = (path, body, headers = user.headers, method = 'POST') => fetch(`${base}${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body) });
  await send('/api/practice-settings', { ...defaultPracticeSettings, consent: true });
  let session = await (await send('/api/sessions', { provider: 'live' })).json();
  const turn = async (audio = wave()) => {
    session = await (await send(`/api/sessions/${session.id}/turns`, { audio, revision: session.revision, requestId: randomUUID() })).json();
    return { attemptId: session.attempts.at(-1).id, audio, adultOnly: true, consent: true };
  };
  return { store, engine, connect, send, turn, base, user, assessmentConfig, get session() { return session; }, get calls() { return calls; } };
}

test('场景录音默认不评测；显式评测绑定同一录音、复用结果且不改变对话证据', async context => {
  const f = await fixture(context);
  const input = await f.turn();
  assert.equal(f.calls, 0);
  assert.equal(f.session.attempts[0].inputAudioHash, undefined);
  const before = f.engine.get(f.store.all()[0].owner, f.session.id);
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const response = await f.send(path, input);
  assert.equal(response.status, 200);
  const assessed = await response.json();
  assert.equal(assessed.entry.result.segments[0].accuracy, 86);
  assert.equal(assessed.validation.reservedAmount, 0.075);
  assert.equal(assessed.entry.actualBilledAmount, null);
  assert.equal(f.calls, 1);
  assert.equal((await f.send(path, input)).status, 200);
  assert.equal(f.calls, 1);
  const after = f.engine.get(f.store.all()[0].owner, f.session.id);
  for (const key of ['revision', 'step', 'status', 'attempts', 'conversation', 'summary', 'usage']) assert.deepEqual(after[key], before[key]);
  assert.doesNotMatch(JSON.stringify(assessed), /fixture-secret/u);
  assert.doesNotMatch(JSON.stringify(assessed.validation), /base64/u);
  assert.equal((await fetch(`${f.base}/pronunciation-view.js`)).status, 200);
});

test('句子评测只发送人工确认文本，独立缓存模式和文本且不改写对话转写', async context => {
  const references = [];
  const f = await fixture(context, { assess: async (_, options) => { references.push(options.referenceText); return result; } });
  const input = await f.turn();
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const original = structuredClone(f.session.attempts);
  assert.equal(f.user.info.capabilities.pronunciation.mode, 'sentence');
  assert.deepEqual(f.user.info.capabilities.pronunciation.modes, ['sentence', 'unscripted']);
  for (const referenceText of ['', 123, '苹果', '{::cmd{F_PUNC=true}}hello', Array(31).fill('word').join(' ')]) {
    assert.equal((await f.send(path, { ...input, referenceText })).status, 400);
  }
  assert.equal(f.calls, 0);
  assert.equal(f.store.all()[0].pronunciationValidation, undefined);
  const confirmed = { ...input, referenceText: '  I like bananas.  ' };
  const first = await (await f.send(path, confirmed)).json();
  assert.equal(first.entry.identity.mode, 'sentence');
  assert.equal(first.entry.referenceText, 'I like bananas.');
  assert.deepEqual(references, ['I like bananas.']);
  assert.equal((await f.send(path, { ...input, referenceText: 'I like bananas.' })).status, 200);
  assert.equal(f.calls, 1);
  const edited = await (await f.send(path, { ...input, referenceText: 'I like apples.' })).json();
  assert.notEqual(edited.entry.key, first.entry.key);
  const legacy = await (await f.send(path, input)).json();
  assert.equal(legacy.entry.identity.mode, 'unscripted');
  assert.notEqual(legacy.entry.key, edited.entry.key);
  assert.deepEqual(f.engine.get(f.store.all()[0].owner, f.session.id).attempts, original);
  assert.equal(legacy.validation.reservedAmount, 0.225);
  assert.doesNotMatch(JSON.stringify(first), /fixture-secret/u);
  assert.doesNotMatch(JSON.stringify(first.validation), /base64/u);
});

test('本机试听不调用供应商或预留费用，回放样本逐字节等于实际送评PCM且不持久化', async context => {
  let sentPcm;
  const f = await fixture(context, { assess: async pcm => { sentPcm = Buffer.from(pcm); return result; } });
  const original = wave();
  const bytes = Buffer.from(original.base64, 'base64');
  for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(Math.round(5000 * Math.sin(offset / 11)), offset);
  original.base64 = bytes.toString('base64');
  const input = await f.turn(original);
  const previewInput = { attemptId: input.attemptId, audio: input.audio };
  const previewResponse = await f.send(`/api/sessions/${f.session.id}/pronunciation-audio`, previewInput);
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get('cache-control'), 'no-store');
  const preview = (await previewResponse.json()).playbackAudio;
  assert.equal(preview.durationSeconds, 0.25);
  assert.equal(f.calls, 0);
  assert.equal(f.store.all()[0].pronunciationValidation, undefined);
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const assessed = await (await f.send(path, input)).json();
  assert.deepEqual(pcmFromWave(Buffer.from(preview.base64, 'base64')), sentPcm);
  assert.deepEqual(pcmFromWave(Buffer.from(assessed.playbackAudio.base64, 'base64')), sentPcm);
  assert.equal(assessed.entry.pcmSha256, createHash('sha256').update(sentPcm).digest('hex'));
  assert.equal(preview.pcmSha256, assessed.entry.pcmSha256);
  assert.equal(f.calls, 1);
  assert.equal((await (await f.send(path, input)).json()).playbackAudio, undefined);
  assert.doesNotMatch(JSON.stringify(f.store.all()), /base64|playbackAudio/u);
  assert.doesNotMatch(JSON.stringify(f.engine.get(f.store.all()[0].owner, f.session.id)), /base64|playbackAudio/u);
});

test('试听无需配置评测凭证，但仍验证所有者、CSRF、原录音及当前授权', async context => {
  const f = await fixture(context, { configured: false });
  const input = await f.turn();
  const path = `/api/sessions/${f.session.id}/pronunciation-audio`;
  const body = { attemptId: input.attemptId, audio: input.audio };
  assert.equal((await f.send(path, body)).status, 200);
  const other = await f.connect();
  await f.send('/api/practice-settings', { ...defaultPracticeSettings, consent: true }, other.headers);
  assert.equal((await f.send(path, body, other.headers)).status, 404);
  assert.equal((await f.send(path, body, { ...f.user.headers, 'X-CSRF-Token': 'invalid' })).status, 403);
  assert.equal((await f.send(path, { ...body, audio: wave(0.5) })).status, 400);
  assert.equal((await f.send(path, { ...body, unexpected: true })).status, 400);
  const long = await f.turn(wave(31));
  assert.equal((await f.send(path, { attemptId: long.attemptId, audio: long.audio })).status, 400);
  await f.send('/api/practice-settings', { ...defaultPracticeSettings, consent: false });
  assert.equal((await f.send(path, body)).status, 403);
  assert.equal(f.calls, 0);
  assert.equal(f.store.all()[0].pronunciationValidation, undefined);
});

test('试听准备中删除会话会取消处理，不回传音频、不恢复记录、不产生费用', async context => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const f = await fixture(context, { normalize: async (_, signal) => {
    started();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'AUDIO_CANCELLED', status: 409 })), { once: true }));
  } });
  const input = await f.turn();
  const pending = f.send(`/api/sessions/${f.session.id}/pronunciation-audio`, { attemptId: input.attemptId, audio: input.audio });
  await ready;
  assert.equal((await f.send(`/api/sessions/${f.session.id}`, {}, f.user.headers, 'DELETE')).status, 200);
  const response = await pending;
  assert.equal(response.status, 409);
  assert.doesNotMatch(await response.text(), /base64|playbackAudio/u);
  assert.equal(f.store.all().length, 0);
  assert.equal(f.calls, 0);
});

test('评测接口要求所有者、CSRF、独立成人发送确认和仍有效的练习授权', async context => {
  const f = await fixture(context);
  const input = await f.turn();
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const other = await f.connect();
  assert.equal((await f.send(path, input, other.headers)).status, 404);
  assert.equal((await f.send(path, input, { ...f.user.headers, 'X-CSRF-Token': 'invalid' })).status, 403);
  assert.equal((await f.send(path, { ...input, consent: false })).status, 400);
  assert.equal((await f.send(path, { ...input, adultOnly: false })).status, 400);
  assert.equal((await f.send(path, { ...input, refText: 'answer' })).status, 400);
  assert.equal((await f.send(path, { ...input, attemptId: randomUUID() })).status, 400);
  assert.equal((await f.send(path, { ...input, audio: wave(0.5) })).status, 400);
  await f.send('/api/practice-settings', { ...defaultPracticeSettings, consent: false });
  assert.equal((await f.send(path, input)).status, 403);
  assert.equal(f.calls, 0);
});

test('配置不完整和超过30秒的录音不发送、不计费用、不撤销对话', async context => {
  const unconfigured = await fixture(context, { configured: false });
  const input = await unconfigured.turn();
  assert.equal(unconfigured.user.info.capabilities.pronunciation.ready, false);
  assert.equal((await unconfigured.send(`/api/sessions/${unconfigured.session.id}/pronunciation`, input)).status, 503);
  assert.equal(unconfigured.calls, 0);
  const f = await fixture(context);
  const long = await f.turn(wave(31));
  assert.equal((await f.send(`/api/sessions/${f.session.id}/pronunciation`, long)).status, 400);
  assert.equal(f.calls, 0);
  assert.equal(f.store.all()[0].pronunciationValidation, undefined);
  assert.equal(f.session.attempts.length, 1);
});

test('失败缓存不重试、静音不记零分，失败费用仍占用预算', async context => {
  let shouldFail = true;
  const f = await fixture(context, { reservedUnits: 100, assess: async () => {
    if (shouldFail) throw new Error('private-provider-detail');
    return { status: 'unassessable', segments: [], issues: ['no-match'] };
  } });
  const input = await f.turn();
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const first = await (await f.send(path, input)).json();
  assert.equal(first.entry.status, 'failed');
  assert.equal(first.validation.reservedAmount, 0.5);
  assert.doesNotMatch(JSON.stringify(first), /private-provider-detail/u);
  await f.send(path, input); assert.equal(f.calls, 1);
  shouldFail = false;
  const second = await (await f.send(path, await f.turn(wave(0.3)))).json();
  assert.equal(second.entry.result.status, 'unassessable');
  assert.deepEqual(second.entry.result.segments, []);
  assert.equal(second.validation.reservedAmount, 1);
  assert.equal((await f.send(path, await f.turn(wave(0.4)))).status, 429);
  assert.equal(f.calls, 2);
});

test('场景显示腾讯握手权限错误码，保留预留费用且不回传密钥或原始消息', async context => {
  let connections = 0;
  class RejectedSocket extends EventTarget {
    constructor() {
      super(); connections++;
      queueMicrotask(() => {
        const event = new Event('message');
        event.data = JSON.stringify({ code: 4002, message: '请求未授权。请联系主账号授权 fixture-secret-key signature=private' });
        this.dispatchEvent(event);
      });
    }
    send() { assert.fail('鉴权失败不得发送音频'); }
    close() {}
  }
  const f = await fixture(context, { assess: async (pcm, options) => (await createTencentAssessor(f.assessmentConfig, { WebSocketClass: RejectedSocket })).assess(pcm, options) });
  const input = await f.turn();
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const output = await (await f.send(path, input)).json();
  assert.equal(output.entry.status, 'failed');
  assert.deepEqual(output.entry.diagnostic, { providerCode: 4002, reason: 'unauthorized', stage: 'handshake', audioBytesSent: 0 });
  assert.match(output.entry.message, /4002.*子用户.*权限/u);
  assert.match(output.entry.message, /不会自动重试/u);
  assert.equal(output.validation.reservedAmount, 0.075);
  assert.equal(output.entry.actualBilledAmount, null);
  assert.doesNotMatch(JSON.stringify(output), /fixture-secret|signature|private/u);
  assert.equal((await f.send(path, input)).status, 200);
  assert.equal(connections, 1);
  assert.equal(f.calls, 1);
});

test('正在评测的重复请求只调用一次，评测期间阻止新回合，删除取消且不重建记录', async context => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const f = await fixture(context, { assess: async (_, { signal }) => { started(); return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); } });
  const input = await f.turn();
  const path = `/api/sessions/${f.session.id}/pronunciation`;
  const pending = f.send(path, input);
  await ready;
  const duplicate = f.send(path, input);
  assert.equal((await f.send(`/api/sessions/${f.session.id}/turns`, { text: 'Yes.', revision: f.session.revision, requestId: randomUUID() })).status, 409);
  assert.equal((await f.send(`/api/sessions/${f.session.id}`, {}, f.user.headers, 'DELETE')).status, 200);
  assert.equal((await pending).status, 404);
  assert.ok([404, 409].includes((await duplicate).status));
  assert.equal(f.calls, 1);
  assert.equal(f.store.all().length, 0);
});

test('撤回练习授权会取消评测并保留未知费用，不改变当前对话', async context => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const f = await fixture(context, { assess: async (_, { signal }) => { started(); return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); } });
  const input = await f.turn();
  const pending = f.send(`/api/sessions/${f.session.id}/pronunciation`, input);
  await ready;
  await f.send('/api/practice-settings', { ...defaultPracticeSettings, consent: false });
  const output = await (await pending).json();
  assert.equal(output.entry.status, 'failed');
  assert.equal(output.validation.reservedAmount, 0.075);
  assert.equal(f.calls, 1);
  assert.equal(f.store.all()[0].revision, f.session.revision);
});
