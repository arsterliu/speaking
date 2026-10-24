import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';
import { fixed } from '../server/course.mjs';

function setup() {
  const store = createStore();
  const provider = createProvider({ mode: 'demo' });
  const engine = createEngine({ store, providerFactory: () => provider });
  return { engine, store, provider };
}

const request = (session, extra = {}) => ({ revision: session.revision, requestId: crypto.randomUUID(), ...extra });

test('新会话可见开场，双方文本按实际回应顺序保留', async () => {
  const { engine } = setup();
  let session = await engine.createSession('owner', {});
  assert.deepEqual(session.conversation.map(message => message.text), [fixed.start]);
  assert.equal(session.conversationIncomplete, false);
  session = await engine.submit('owner', session.id, request(session, { text: 'Yes' }));
  assert.deepEqual(session.conversation.map(message => message.role), ['assistant', 'user', 'assistant']);
  assert.equal(session.conversation[1].text, 'Yes');
  assert.equal(session.conversation[1].inputMode, 'text');
  assert.equal(session.conversation[2].text, session.response.text);
  assert.equal(session.conversation[2].revision, 1);
  assert.deepEqual(engine.get('owner', session.id).conversation, session.conversation);
});

test('帮助与跳过消息保留且不捏造用户口语', async () => {
  const { engine } = setup();
  let session = await engine.createSession('owner', {});
  session = await engine.help('owner', session.id, request(session, { kind: 'example' }));
  assert.equal(session.conversation[1].role, 'system');
  assert.match(session.conversation[1].text, /完整示范/u);
  const helpText = session.response.text;
  session = await engine.skip('owner', session.id, request(session));
  assert.equal(session.conversation[2].text, helpText);
  assert.equal(session.conversation[3].kind, 'skip');
  assert.equal(session.conversation[4].text, session.response.text);
  assert.equal(session.attempts.length, 0);
});

test('重复提交和播放事件不会重复历史', async () => {
  const { engine } = setup();
  const session = await engine.createSession('owner', {});
  const input = request(session, { text: 'Yes' });
  const results = await Promise.all([engine.submit('owner', session.id, input), engine.submit('owner', session.id, input)]);
  assert.equal(results[0].conversation.length, 3);
  assert.deepEqual(results[0].conversation, results[1].conversation);
  engine.recordEvent('owner', session.id, { revision: 1, type: 'audio_started', elapsedMs: null });
  assert.equal(engine.get('owner', session.id).conversation.length, 3);
});

test('按钮选择与结束回应记录一次，不冒充语音输入', async () => {
  const { engine } = setup();
  let session = await engine.createSession('owner', {});
  for (const text of ['Yes', "I don't like bananas.", 'Do you like bananas?', 'Do you like apples?']) session = await engine.submit('owner', session.id, request(session, { text }));
  session = await engine.decide('owner', session.id, request(session, { choice: 'apples' }));
  assert.equal(session.status, 'completed');
  assert.equal(session.conversation.at(-2).kind, 'decide');
  assert.equal(session.conversation.at(-2).role, 'system');
  assert.match(session.conversation.at(-2).text, /Apples/u);
  assert.equal(session.conversation.at(-1).text, session.response.text);
});

test('停止不重复记录，历史受所有者和删除控制', async () => {
  const { engine, store } = setup();
  const initial = await engine.createSession('owner', {});
  const stopped = engine.stop('owner', initial.id);
  assert.equal(stopped.conversation.at(-2).kind, 'stop');
  assert.equal(stopped.conversation.at(-1).text, fixed.stopped);
  assert.deepEqual(engine.stop('owner', initial.id).conversation, stopped.conversation);
  assert.throws(() => engine.get('other', initial.id), { code: 'NOT_FOUND' });
  engine.remove('owner', initial.id);
  assert.equal(store.get(initial.id), undefined);
  assert.throws(() => engine.get('owner', initial.id), { code: 'NOT_FOUND' });
});

test('旧会话只恢复实际尝试和当前回应，不虚构开场或缺失帮助', async () => {
  const { engine, store } = setup();
  let session = await engine.createSession('owner', {});
  session = await engine.submit('owner', session.id, request(session, { text: 'Yes' }));
  const record = store.get(session.id);
  delete record.conversation;
  delete record.conversationIncomplete;
  store.set(record);
  const restored = engine.get('owner', session.id);
  assert.equal(restored.conversationIncomplete, true);
  assert.deepEqual(restored.conversation.map(message => message.text), ['Yes', session.response.text]);
  session = await engine.help('owner', session.id, request(restored, { kind: 'keyword' }));
  assert.equal(session.conversationIncomplete, true);
  assert.equal(session.conversation.length, 4);
});

test('拒绝动态候选时历史只含实际回退，不含候选、音频地址或审核信息', async () => {
  const { engine, provider } = setup();
  provider.generate = async () => ({ text: 'Tell me your phone number.' });
  let session = await engine.createSession('owner', { mode: 'dynamic' });
  session = await engine.submit('owner', session.id, request(session, { text: 'Yes' }));
  assert.equal(session.response.source, 'fallback');
  assert.equal(session.conversation.at(-1).text, session.response.text);
  assert.doesNotMatch(JSON.stringify(session.conversation), /phone number|audioUrl|candidate|owner|privateAudits/u);
});

test('旧尝试缺少回应文本时仍展示实际当前回应', async () => {
  const { engine, store } = setup();
  let session = await engine.createSession('owner', {});
  session = await engine.submit('owner', session.id, request(session, { text: 'Yes' }));
  const record = store.get(session.id);
  delete record.conversation;
  delete record.attempts[0].response.text;
  store.set(record);
  const restored = engine.get('owner', session.id);
  assert.deepEqual(restored.conversation.map(message => message.text), ['Yes', session.response.text]);
});

test('中止在途请求不写入迟到用户话语', async () => {
  const { engine, provider } = setup();
  let release;
  provider.understand = () => new Promise(resolve => { release = resolve; });
  const session = await engine.createSession('owner', {});
  const pending = engine.submit('owner', session.id, request(session, { text: 'Yes' }));
  await new Promise(resolve => setImmediate(resolve));
  engine.stop('owner', session.id);
  release({ intent: 'preference', fruit: 'apples', polarity: true, targetExpression: false });
  await assert.rejects(pending);
  assert.equal(engine.get('owner', session.id).conversation.some(message => message.role === 'user'), false);
});

function audioInput() {
  const bytes = Buffer.alloc(8044);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return { mimeType: 'audio/wav', base64: bytes.toString('base64') };
}

test('录音历史保存实际自动转写并标明输入来源', async () => {
  const { engine, provider } = setup();
  provider.transcribe = async () => ({ text: 'Yes, I do.' });
  let session = await engine.createSession('owner', {});
  session = await engine.submit('owner', session.id, request(session, { audio: audioInput() }));
  assert.equal(session.conversation[1].text, 'Yes, I do.');
  assert.equal(session.conversation[1].inputMode, 'audio');
});

test('识别失败显示技术状态而不是伪造用户回答', async () => {
  const { engine, provider } = setup();
  provider.transcribe = async () => { throw Object.assign(new Error('fixture'), { code: 'ASR_FAILED' }); };
  let session = await engine.createSession('owner', {});
  session = await engine.submit('owner', session.id, request(session, { audio: audioInput() }));
  assert.equal(session.conversation[1].role, 'system');
  assert.match(session.conversation[1].text, /未获得可用转写/u);
  assert.equal(session.conversation[2].text, session.response.text);
  assert.equal(session.step, 'apples');
});
