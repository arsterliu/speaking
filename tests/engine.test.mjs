import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';
import { fixed } from '../server/course.mjs';

function setup(provider = createProvider({ mode: 'demo' }), options = {}) {
  return createEngine({ store: createStore({ now: options.now }), providerFactory: () => provider, ...options });
}

async function turn(engine, session, text, requestId = crypto.randomUUID()) {
  return engine.submit('family-a', session.id, { text, requestId, revision: session.revision });
}

test('完整任务区分信息完成、文字输入、主动提问与点击选择', async () => {
  const engine = setup();
  let session = await engine.createSession('family-a', { mode: 'dynamic', provider: 'demo' });
  session = await turn(engine, session, 'Yes');
  assert.equal(session.step, 'bananas');
  assert.equal(session.attempts[0].informationComplete, true);
  assert.equal(session.attempts[0].targetExpression, false);
  assert.equal(session.attempts[0].oralEvidence, false);
  session = await turn(engine, session, "I don't like bananas.");
  assert.equal(session.preferences.bananas, false);
  assert.equal(session.step, 'ask');
  session = await turn(engine, session, 'Do you like bananas?');
  assert.equal(session.step, 'ask');
  session = await turn(engine, session, 'Do you like apples?');
  assert.equal(session.step, 'choose');
  session = await engine.decide('family-a', session.id, { revision: session.revision, requestId: 'choose', choice: 'apples' });
  assert.equal(session.status, 'completed');
  assert.equal(session.summary.oralAttempts, 0);
  assert.equal(session.attempts.length, 4);
});

test('完整示范污染本目标后续尝试，重听不推进', async () => {
  const engine = setup();
  let session = await engine.createSession('family-a', {});
  session = await engine.help('family-a', session.id, { kind: 'example', revision: session.revision, requestId: 'help' });
  session = await turn(engine, session, 'Yes, I do.');
  assert.equal(session.attempts[0].unprompted, false);
  assert.equal(session.attempts[0].targetExpression, true);
  const repeated = engine.get('family-a', session.id);
  assert.equal(repeated.revision, session.revision);
});

test('相同幂等键重复提交复用结果，不同正文拒绝', async () => {
  const engine = setup();
  const session = await engine.createSession('family-a', {});
  const input = { text: 'Yes', revision: session.revision, requestId: 'same' };
  const results = await Promise.all([engine.submit('family-a', session.id, input), engine.submit('family-a', session.id, input)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].attempts.length, 1);
  await assert.rejects(engine.submit('family-a', session.id, { ...input, text: 'No' }), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('幂等请求编号不能在帮助和跳过操作间复用', async () => {
  const engine = setup();
  const session = await engine.createSession('family-a', {});
  const input = { revision: 0, requestId: 'shared', kind: 'keyword' };
  await engine.help('family-a', session.id, input);
  await assert.rejects(engine.skip('family-a', session.id, input), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('固定回应优先预制音频，缺失时合成；动态合成失败回退已有媒体', async () => {
  const provider = createProvider({ mode: 'demo' });
  provider.mode = 'live';
  let syntheses = 0;
  provider.synthesize = async () => { syntheses += 1; throw Object.assign(new Error('test'), { code: 'TTS_FAILED' }); };
  const audio = { bytes: Buffer.alloc(100), mimeType: 'audio/wav', source: 'fixed', reviewStatus: 'unreviewed' };
  const engine = setup(provider, { fixedMedia: new Map([[fixed.start, audio], [fixed.bananas, audio]]) });
  const session = await engine.createSession('family-a', { mode: 'dynamic' });
  assert.equal(syntheses, 0);
  const result = await turn(engine, session, 'Yes');
  assert.equal(result.response.source, 'fallback');
  assert.equal(result.response.text, fixed.bananas);
  assert.ok(result.response.audioUrl);
  assert.equal(syntheses, 1);
  const missing = setup(provider);
  const unavailable = await missing.createSession('family-a', {});
  assert.equal(syntheses, 2);
  assert.equal(unavailable.response.audioUrl, null);
  assert.equal(unavailable.response.audioUnavailableReason, 'fixed_audio_missing');
});

test('模拟动态音频显式标注预制来源，不伪装实时合成', async () => {
  const text = 'Apples are nice! Do you like bananas too?';
  const audio = { bytes: Buffer.alloc(100), mimeType: 'audio/wav', source: 'demo-synthetic', reviewStatus: 'unreviewed' };
  const engine = setup(undefined, { fixedMedia: new Map([[text, audio]]) });
  const initial = await engine.createSession('family-a', { mode: 'dynamic' });
  const result = await turn(engine, initial, 'Yes');
  assert.ok(result.response.audioUrl);
  assert.equal(result.response.audioSource, 'demo-synthetic');
});

test('跨身份读取、提交和删除均拒绝', async () => {
  const engine = setup();
  const session = await engine.createSession('family-a', {});
  assert.throws(() => engine.get('family-b', session.id), { code: 'NOT_FOUND' });
  await assert.rejects(engine.submit('family-b', session.id, { text: 'Yes', revision: 0, requestId: 'other' }), { code: 'NOT_FOUND' });
  assert.throws(() => engine.remove('family-b', session.id), { code: 'NOT_FOUND' });
});

test('停止使正在生成的旧结果失效', async () => {
  const provider = createProvider({ mode: 'demo' });
  let resumeGeneration;
  const entered = new Promise(resolve => {
    provider.generate = async () => { resolve(); return new Promise(resume => { resumeGeneration = resume; }); };
  });
  const engine = setup(provider);
  const session = await engine.createSession('family-a', { mode: 'dynamic' });
  const pending = turn(engine, session, 'Yes');
  await entered;
  engine.stop('family-a', session.id);
  resumeGeneration({ text: 'Do you like bananas?' });
  await assert.rejects(pending, { code: 'STALE_TURN' });
  assert.equal(engine.get('family-a', session.id).status, 'stopped');
});

test('非法候选回退，不把候选发给儿童或重复判学习失败', async () => {
  const provider = createProvider({ mode: 'demo' });
  provider.generate = async () => ({ text: 'Why do you like apples?' });
  const engine = setup(provider);
  let session = await engine.createSession('family-a', { mode: 'dynamic' });
  session = await turn(engine, session, 'Yes');
  assert.equal(session.response.source, 'fallback');
  assert.ok(session.response.fallbackReason);
  assert.ok(!JSON.stringify(session).includes('Why do you'));
  assert.equal(session.attempts[0].informationComplete, true);
});

test('逐回合保留获准回应及私有审核证据，拒绝正文不进入公开会话', async () => {
  const store = createStore();
  const provider = createProvider({ mode: 'demo' });
  provider.generate = async () => ({ text: 'Why do you like apples?' });
  const engine = setup(provider, { store });
  let session = await engine.createSession('family-a', { mode: 'dynamic' });
  session = await turn(engine, session, 'Yes');
  assert.equal(session.attempts[0].response.text, fixed.bananas);
  assert.equal(session.attempts[0].response.source, 'fallback');
  assert.equal(store.get(session.id).privateAudits[0].candidate, 'Why do you like apples?');
  assert.equal(JSON.stringify(session).includes('Why do you'), false);
  assert.equal(session.privateAudits, undefined);
  engine.remove('family-a', session.id);
  assert.equal(store.get(session.id), undefined);
});

test('无法判断与范围外不记语言失败，两次不确定可跳过', async () => {
  const engine = setup();
  let session = await engine.createSession('family-a', {});
  session = await turn(engine, session, 'hmm');
  session = await turn(engine, session, 'perhaps');
  assert.equal(session.step, 'apples');
  assert.equal(session.needsHelp, true);
  session = await engine.skip('family-a', session.id, { revision: session.revision, requestId: 'skip' });
  assert.equal(session.step, 'bananas');
  assert.equal(session.summary.informationCompleted, 0);
});

test('删除后正文、媒体与幂等缓存不能恢复会话', async () => {
  const engine = setup();
  const session = await engine.createSession('family-a', {});
  await turn(engine, session, 'Yes', 'deleted');
  engine.remove('family-a', session.id);
  assert.throws(() => engine.get('family-a', session.id), { code: 'NOT_FOUND' });
  await assert.rejects(turn(engine, session, 'Yes', 'deleted'), { code: 'NOT_FOUND' });
});

test('停止后重复旧幂等键也不能重新取得旧活动回应', async () => {
  const engine = setup();
  const session = await engine.createSession('family-a', {});
  await turn(engine, session, 'Yes', 'old-key');
  engine.stop('family-a', session.id);
  await assert.rejects(turn(engine, session, 'Yes', 'old-key'), { code: 'STALE_TURN' });
});

test('音频许可绑定身份与当前回合，重听不产生新媒体', async () => {
  const provider = createProvider({ mode: 'demo' });
  const audio = { bytes: Buffer.alloc(100), mimeType: 'audio/wav', source: 'fixed' };
  const engine = setup(provider, { fixedMedia: new Map([[fixed.start, audio], [fixed.bananas, audio]]) });
  let session = await engine.createSession('family-a', {});
  const oldMedia = session.response.audioUrl.split('/').at(-1);
  assert.equal(engine.getMedia('family-a', session.id, oldMedia).bytes.length, 100);
  assert.throws(() => engine.getMedia('family-b', session.id, oldMedia), { code: 'NOT_FOUND' });
  session = await turn(engine, session, 'Yes');
  assert.throws(() => engine.getMedia('family-a', session.id, oldMedia), { code: 'MEDIA_EXPIRED' });
  const currentMedia = session.response.audioUrl.split('/').at(-1);
  engine.stop('family-a', session.id);
  assert.throws(() => engine.getMedia('family-a', session.id, currentMedia), { code: 'MEDIA_EXPIRED' });
});

test('实际播放事件只作观测，不推进且不能跨回合或身份伪造', async () => {
  const engine = setup();
  const session = await engine.createSession('family-a', {});
  engine.recordEvent('family-a', session.id, { revision: 0, type: 'audio_started', elapsedMs: 1234 });
  const current = engine.get('family-a', session.id);
  assert.equal(current.revision, 0);
  assert.equal(current.playbackEvents[0].elapsedMs, 1234);
  assert.equal(current.attempts.length, 0);
  assert.throws(() => engine.recordEvent('family-b', session.id, { revision: 0, type: 'audio_started', elapsedMs: 1234 }), { code: 'NOT_FOUND' });
  assert.throws(() => engine.recordEvent('family-a', session.id, { revision: 2, type: 'audio_started', elapsedMs: 1234 }), { code: 'STALE_TURN' });
});

test('临时音频总容量受限，淘汰旧媒体不暴露其他身份', async () => {
  const audio = { bytes: Buffer.alloc(100), mimeType: 'audio/wav', source: 'fixed' };
  const engine = setup(undefined, { fixedMedia: new Map([[fixed.start, audio]]), maxMediaBytes: 150 });
  const first = await engine.createSession('family-a', {});
  const oldMedia = first.response.audioUrl.split('/').at(-1);
  const second = await engine.createSession('family-b', {});
  assert.throws(() => engine.getMedia('family-a', first.id, oldMedia), { code: 'MEDIA_EXPIRED' });
  assert.equal(engine.getMedia('family-b', second.id, second.response.audioUrl.split('/').at(-1)).bytes.length, 100);
});

test('15 分钟读取真实结束，保留历史且清理媒体，不记为教学完成', async () => {
  let clock = 0;
  const audio = { bytes: Buffer.alloc(100), mimeType: 'audio/wav', source: 'fixed' };
  const engine = setup(undefined, { now: () => clock, fixedMedia: new Map([[fixed.start, audio], [fixed.bananas, audio]]) });
  let session = await engine.createSession('family-a');
  assert.equal(session.expiresAt, 15 * 60 * 1000);
  assert.equal(session.createdAt, undefined);
  session = await turn(engine, session, 'Yes', 'before-limit');
  const mediaId = session.response.audioUrl.split('/').at(-1);
  clock = 15 * 60 * 1000;
  const expired = engine.get('family-a', session.id);
  assert.equal(expired.status, 'stopped');
  assert.equal(expired.endReason, 'session_limit');
  assert.equal(expired.response.audioUrl, null);
  assert.deepEqual(expired.attempts, session.attempts);
  assert.deepEqual(expired.conversation.slice(0, session.conversation.length), session.conversation);
  assert.equal(expired.step, session.step);
  assert.deepEqual(engine.get('family-a', session.id), expired);
  assert.throws(() => engine.getMedia('family-a', session.id, mediaId), { code: 'MEDIA_EXPIRED' });
  await assert.rejects(engine.submit('family-a', session.id, { text: 'Yes', requestId: 'before-limit', revision: 0 }), { code: 'STALE_TURN' });
});

test('上限后的提交、帮助与跳过先结束，不新增供应商调用或尝试', async () => {
  for (const operation of ['submit', 'help', 'skip', 'decide']) {
    let clock = 0;
    let calls = 0;
    const provider = createProvider({ mode: 'demo' });
    provider.understand = async () => { calls += 1; throw new Error('不应调用'); };
    const engine = setup(provider, { now: () => clock });
    const session = await engine.createSession('family-a');
    clock = 15 * 60 * 1000;
    await assert.rejects(engine[operation]('family-a', session.id, { text: 'Yes', kind: 'keyword', choice: 'apples', requestId: 'expired', revision: 0 }), { code: 'SESSION_LIMIT' });
    assert.equal(engine.get('family-a', session.id).status, 'stopped');
    assert.equal(engine.get('family-a', session.id).attempts.length, 0);
    assert.equal(calls, 0);
  }
});

test('最后允许的回合立即到次数上限，重复幂等结果仍可读取但不重新调用', async () => {
  const engine = setup(undefined, { maxTurns: 1 });
  const session = await engine.createSession('family-a');
  const result = await turn(engine, session, 'Yes', 'last');
  assert.equal(result.status, 'stopped');
  assert.equal(result.endReason, 'session_limit');
  assert.equal(result.attempts.length, 1);
  assert.deepEqual(await turn(engine, session, 'Yes', 'last'), result);
  assert.deepEqual(engine.get('family-a', session.id), result);
  await assert.rejects(turn(engine, result, 'No', 'too-many'), { code: 'SESSION_LIMIT' });
});

test('到期读取取消进行中的生成，不再审核或合成，不落入历史', async () => {
  let clock = 0;
  let resume;
  let observedSignal;
  let checks = 0;
  let syntheses = 0;
  const provider = createProvider({ mode: 'demo' });
  provider.mode = 'live';
  const entered = new Promise(resolve => {
    provider.generate = async (input, signal) => { observedSignal = signal; resolve(); return new Promise(done => { resume = done; }); };
  });
  provider.check = async () => { checks += 1; return { ok: true }; };
  provider.synthesize = async () => { syntheses += 1; return null; };
  const engine = setup(provider, { now: () => clock });
  const session = await engine.createSession('family-a', { mode: 'dynamic' });
  const initialSyntheses = syntheses;
  const pending = turn(engine, session, 'Yes');
  await entered;
  clock = 15 * 60 * 1000;
  assert.equal(engine.get('family-a', session.id).status, 'stopped');
  assert.equal(observedSignal.aborted, true);
  await assert.rejects(turn(engine, session, 'No', 'after-expiry'), { code: 'SESSION_LIMIT' });
  resume({ text: 'Do you like bananas?' });
  await assert.rejects(pending, { code: 'STALE_TURN' });
  const expired = engine.get('family-a', session.id);
  assert.equal(expired.attempts.length, 0);
  assert.equal(expired.usage.length, 0);
  assert.equal(checks, 0);
  assert.equal(syntheses, initialSyntheses);
});

test('回合处理期间跨过时间边界也结束，且已完成会话不改成上限结束', async () => {
  let clock = 0;
  const provider = createProvider({ mode: 'demo' });
  const understand = provider.understand;
  provider.understand = async (...args) => { clock = 15 * 60 * 1000; return understand(...args); };
  const engine = setup(provider, { now: () => clock });
  const session = await engine.createSession('family-a', { mode: 'dynamic' });
  await assert.rejects(turn(engine, session, 'Yes'), { code: 'STALE_TURN' });
  assert.equal(engine.get('family-a', session.id).endReason, 'session_limit');
  assert.equal(engine.get('family-a', session.id).attempts.length, 0);
  clock = 0;
  const completedEngine = setup(undefined, { now: () => clock, maxTurns: 5 });
  let completed = await completedEngine.createSession('family-a');
  for (const text of ['Yes', 'No', 'Do you like apples?', 'Do you like bananas?', 'Apples']) completed = await turn(completedEngine, completed, text);
  assert.equal(completed.status, 'completed');
  clock = 15 * 60 * 1000;
  assert.equal(completedEngine.get('family-a', completed.id).status, 'completed');
});

test('旧活动记录已达次数上限，重启读取结束并使旧结果失效', async () => {
  const store = createStore();
  const firstEngine = setup(undefined, { store });
  const session = await firstEngine.createSession('family-a');
  const result = await turn(firstEngine, session, 'Yes', 'legacy-last');
  const restarted = setup(undefined, { store, maxTurns: 1 });
  const stopped = restarted.get('family-a', session.id);
  assert.equal(stopped.endReason, 'session_limit');
  assert.deepEqual(stopped.attempts, result.attempts);
  await assert.rejects(turn(restarted, session, 'Yes', 'legacy-last'), { code: 'STALE_TURN' });
});

test('媒体、播放事件与停止入口同样触发到期，保持结束原因且不重复历史', async () => {
  for (const operation of ['getMedia', 'recordEvent', 'stop', 'sweep']) {
    let clock = 0;
    const audio = { bytes: Buffer.alloc(100), mimeType: 'audio/wav', source: 'fixed' };
    const store = createStore({ now: () => clock });
    const engine = setup(undefined, { store, now: () => clock, fixedMedia: new Map([[fixed.start, audio]]) });
    const session = await engine.createSession('family-a');
    clock = 15 * 60 * 1000;
    if (operation === 'getMedia') assert.throws(() => engine.getMedia('family-a', session.id, session.response.audioUrl.split('/').at(-1)), { code: 'MEDIA_EXPIRED' });
    if (operation === 'recordEvent') assert.throws(() => engine.recordEvent('family-a', session.id, { revision: 0, type: 'audio_started', elapsedMs: null }), { code: 'STALE_TURN' });
    if (operation === 'stop') engine.stop('family-a', session.id);
    if (operation === 'sweep') engine.sweep();
    assert.equal(store.get(session.id).status, 'stopped');
    assert.equal(store.get(session.id).endReason, 'session_limit');
    const ended = engine.get('family-a', session.id);
    assert.deepEqual(engine.stop('family-a', session.id).conversation, ended.conversation);
  }
});
