import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';

async function setup({ dynamic = false, translate } = {}) {
  const provider = createProvider({ mode: 'demo' });
  let calls = 0;
  provider.translate = async input => {
    calls++;
    provider.usage.push({ stage: 'translation', model: 'qwen-plus', ok: true, usage: { prompt_tokens: 100, completion_tokens: 10 } });
    return translate ? translate(input) : { textZh: '好的，我们继续聊。' };
  };
  if (dynamic) provider.generate = async () => ({ text: 'Good! Do you like bananas too?' });
  const store = createStore();
  const engine = createEngine({ store, providerFactory: () => provider });
  let session = await engine.createSession('owner', { mode: 'dynamic' });
  if (dynamic) session = await engine.submit('owner', session.id, { revision: 0, requestId: 'one', text: 'I like apples.' });
  const messageId = session.conversation.at(-1).id;
  return { provider, engine, store, session, messageId, calls: () => calls };
}

test('固定中文零调用，不推进任务、不换音频；成功查看记录理解帮助', async () => {
  const { engine, session, messageId, calls } = await setup();
  const translated = await engine.translate('owner', session.id, { messageId });
  assert.equal(translated.textZh, '你喜欢苹果吗？');
  assert.equal(translated.source, 'fixed');
  const result = engine.get('owner', session.id);
  assert.equal(result.revision, session.revision);
  assert.equal(result.step, session.step);
  assert.equal(result.response.audioUrl, session.response.audioUrl);
  assert.equal(result.attempts.length, 0);
  assert.equal(result.helpHistory[0].kind, 'translation');
  assert.equal(calls(), 0);
  assert.equal(JSON.stringify(result).includes('chineseTranslations'), false);
});

test('动态并发查看、重复查看和引擎重建共用私有成功缓存', async () => {
  const { engine, store, session, messageId, calls } = await setup({ dynamic: true });
  const results = await Promise.all([engine.translate('owner', session.id, { messageId }), engine.translate('owner', session.id, { messageId })]);
  assert.equal(results[0].textZh, results[1].textZh);
  assert.equal(calls(), 1);
  await engine.translate('owner', session.id, { messageId });
  const restarted = createEngine({ store, providerFactory: () => assert.fail('缓存不应重新创建供应商') });
  assert.equal((await restarted.translate('owner', session.id, { messageId })).textZh, results[0].textZh);
  assert.equal(calls(), 1);
  assert.equal(engine.get('owner', session.id).costs.stages.translation.calls, 1);
  assert.equal(engine.get('owner', session.id).costs.stages.translation.knownEstimatedCny, 0.0001);
});

test('翻译中禁止新提交，播放事件保持；停止可取消，不丢已发生用量', async () => {
  let release;
  const { engine, session, messageId } = await setup({ dynamic: true, translate: () => new Promise(resolve => { release = () => resolve({ textZh: '好的，我们继续聊。' }); }) });
  const pending = engine.translate('owner', session.id, { messageId });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(engine.submit('owner', session.id, { revision: session.revision, requestId: 'while-translation', text: 'I like bananas.' }), { code: 'TRANSLATION_BUSY' });
  engine.recordEvent('owner', session.id, { revision: session.revision, type: 'audio_started', elapsedMs: null });
  engine.stop('owner', session.id);
  release();
  await assert.rejects(pending, { code: 'TRANSLATION_CANCELLED' });
  const result = engine.get('owner', session.id);
  assert.equal(result.status, 'stopped');
  assert.equal(result.attempts.length, session.attempts.length);
  assert.equal(result.playbackEvents[0].type, 'audio_started');
  assert.equal(result.costs.stages.translation.calls, 1);
});

test('删除过程中取消翻译，不复活会话和私有缓存', async () => {
  let release;
  const { engine, store, session, messageId } = await setup({ dynamic: true, translate: () => new Promise(resolve => { release = () => resolve({ textZh: '旧中文' }); }) });
  const pending = engine.translate('owner', session.id, { messageId });
  await new Promise(resolve => setImmediate(resolve));
  engine.remove('owner', session.id);
  release();
  await assert.rejects(pending, { code: 'TRANSLATION_CANCELLED' });
  assert.equal(store.get(session.id), undefined);
});

test('新模型翻译包含失败最多20次，达到预算后固定句和已存中文仍可查看', async () => {
  const { engine, store, session, messageId, calls } = await setup({ dynamic: true, translate: () => { throw Object.assign(new Error('failed'), { code: 'PROVIDER_FAILED' }); } });
  for (let attempt = 0; attempt < 20; attempt++) await assert.rejects(engine.translate('owner', session.id, { messageId }), { code: 'PROVIDER_FAILED' });
  await assert.rejects(engine.translate('owner', session.id, { messageId }), { code: 'TRANSLATION_LIMIT' });
  assert.equal(calls(), 20);
  assert.equal((await engine.translate('owner', session.id, { messageId: session.conversation[0].id })).source, 'fixed');
  const record = store.get(session.id);
  record.chineseTranslations[messageId] = { ...record.chineseTranslations[session.conversation[0].id], textHash: 'wrong' };
  store.set(record);
  await assert.rejects(engine.translate('owner', session.id, { messageId }), { code: 'TRANSLATION_LIMIT' });
});

test('他人、学生转写和任意正文不能用于翻译', async () => {
  const { engine, session, messageId, calls } = await setup({ dynamic: true });
  await assert.rejects(engine.translate('other', session.id, { messageId }), { code: 'NOT_FOUND' });
  await assert.rejects(engine.translate('owner', session.id, { messageId: session.conversation.find(item => item.role === 'user').id }), { code: 'INVALID_TRANSLATION' });
  await assert.rejects(engine.translate('owner', session.id, { messageId, text: 'injected text' }), { code: 'INVALID_TRANSLATION' });
  assert.equal(calls(), 0);
});

test('翻译失败不缓存不推进，不自动重试，已发生用量保留', async () => {
  const { engine, session, messageId, calls } = await setup({ dynamic: true, translate: () => { throw Object.assign(new Error('test failure'), { code: 'PROVIDER_FAILED' }); } });
  await assert.rejects(engine.translate('owner', session.id, { messageId }), { code: 'PROVIDER_FAILED' });
  assert.equal(calls(), 1);
  const result = engine.get('owner', session.id);
  assert.equal(result.revision, session.revision);
  assert.equal(result.costs.stages.translation.calls, 1);
  assert.equal(result.helpHistory.length, 0);
});
