import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';
import { createCourses } from '../server/courses.mjs';
import { createOralCourse } from '../server/oral-course.mjs';
import { verifyOralEvidence } from '../server/oral-model-contract.mjs';
import { withInvitation } from '../fixtures/oral-invite-example.mjs';

async function recoveryModule() {
  const url = new URL('../server/conversation-recovery.mjs', import.meta.url);
  assert.ok(existsSync(url), '需要通用恢复模块，而非单课替换文案');
  return import(url.href);
}

const emptyMeaning = { intent: 'uncertain', goalIds: [], clarifyGoalId: null, targetExpression: false };
const input = (session, text) => ({ text, revision: session.revision, requestId: crypto.randomUUID() });
const say = (engine, session, text) => engine.submit('owner', session.id, input(session, text));
const example = () => JSON.parse(readFileSync(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8'));

test('恢复分类区分无转写、服务失败、含义不明、明确非目标和缺失信息', async () => {
  const { recoveryFor } = await recoveryModule();
  assert.equal(recoveryFor({ stage: 'transcribe', technicalError: 'ASR_UNCERTAIN' }).kind, 'recognition_failed');
  assert.equal(recoveryFor({ stage: 'transcribe', technicalError: 'PROVIDER_TIMEOUT' }).kind, 'service_error');
  assert.equal(recoveryFor({ stage: 'oral-verify', technicalError: 'PROVIDER_INVALID' }).kind, 'service_error');
  assert.equal(recoveryFor({ understanding: emptyMeaning, action: { type: 'uncertain' } }).kind, 'meaning_unclear');
  assert.equal(recoveryFor({ understanding: { ...emptyMeaning, meaningUnderstood: true }, action: { type: 'uncertain' } }).kind, 'conversation');
  assert.equal(recoveryFor({ understanding: { intent: 'question' }, action: { type: 'uncertain' } }).kind, 'conversation');
  assert.equal(recoveryFor({ understanding: emptyMeaning, action: { type: 'clarification', baseline: 'Home or work?' } }).kind, 'missing_information');
  assert.equal(recoveryFor({ understanding: emptyMeaning, action: { type: 'stop' } }), null);
});

test('目标证据拒绝仍保留理解标记，但不能形成完成目标', () => {
  const result = verifyOralEvidence({ intent: 'answer', meaningUnderstood: true, clarifyGoalId: null,
    goalEvidence: [{ goalId: 'draw', evidenceText: 'drawing', targetExpression: true, speechAct: 'description' }] },
  { text: 'I like apples.', context: { goals: [{ id: 'draw', expectedIntent: 'answer' }] } });
  assert.equal(result.meaningUnderstood, true);
  assert.deepEqual(result.goalIds, []);
  assert.equal(result.targetExpression, false);
});

test('三种课程复用恢复：明确非目标自然回应，含义不明才请求换种说法', async () => {
  const oral = createOralCourse(example());
  const courses = createCourses({ oral });
  for (const courseId of ['fruit-picnic', oral.course.id, 'surprise-party-warmup-v1']) {
    const provider = createProvider({ mode: 'demo' });
    const store = createStore();
    const engine = createEngine({ store, courses: courseId === oral.course.id ? courses : createCourses(), providerFactory: () => provider });
    const session = await engine.createSession('owner', { courseId, mode: 'dynamic' });
    provider.understand = provider.understandOralTask = provider.verifyOralUnderstanding = async () => ({ ...emptyMeaning, meaningUnderstood: true });
    provider.generateRecovery = async () => ({ text: "I'm listening." });
    provider.checkRecovery = async () => ({ ok: true });
    const heard = await say(engine, session, 'I like apples.');
    assert.equal(heard.response.recovery?.kind, 'conversation', courseId);
    assert.equal(heard.response.text, "I'm listening.");
    assert.equal(heard.step, session.step);
    assert.equal(heard.attempts.at(-1).informationComplete, false);
    assert.deepEqual(heard.completedGoals ?? [], []);
    provider.understand = provider.understandOralTask = provider.verifyOralUnderstanding = async () => emptyMeaning;
    const unclear = await say(engine, heard, '...');
    assert.equal(unclear.response.recovery?.kind, 'meaning_unclear');
    assert.equal(unclear.response.text, 'Could you say that another way?');
    assert.equal(unclear.attempts.at(-1).technicalError, null);
    assert.doesNotMatch(unclear.response.text, /skip|hint|任务|跳过|不太确定/iu);
  }
});

test('澄清沿用课程缺失信息规则，不补目标，后续补全仍有效', async () => {
  const oral = createOralCourse(withInvitation(example()));
  const provider = createProvider({ mode: 'demo' });
  const engine = createEngine({ store: createStore(), courses: createCourses({ oral }), providerFactory: () => provider });
  let session = await engine.createSession('owner', { courseId: oral.course.id });
  session = await say(engine, session, 'The robot is drawing.');
  session = await say(engine, session, 'Where are you and what are you doing?');
  session = await say(engine, session, 'Invite your friends.');
  assert.equal(session.response.recovery?.kind, 'missing_information');
  assert.equal(session.response.text, 'Home or work?');
  assert.equal(session.completedGoals.includes('invite-home'), false);
  session = await say(engine, session, 'Home.');
  assert.equal(session.completedGoals.includes('invite-home'), true);
  assert.equal(session.status, 'active');
});

test('所有课程的判定故障都是独立系统消息，不合成、不推进，可重试', async () => {
  for (const courseId of ['fruit-picnic', 'surprise-party-oral-v1', 'surprise-party-warmup-v1']) {
    const provider = createProvider({ mode: 'demo' });
    const engine = createEngine({ store: createStore(), providerFactory: () => provider });
    const session = await engine.createSession('owner', { courseId, mode: 'dynamic' });
    let synthesisCalls = 0;
    provider.synthesize = async () => { synthesisCalls++; throw new Error('不得合成系统提示'); };
    provider.understand = provider.understandOralTask = async () => { throw Object.assign(new Error('fixture'), { code: 'PROVIDER_TIMEOUT' }); };
    const request = input(session, 'Hello.');
    const failed = await engine.submit('owner', session.id, request);
    assert.equal(failed.response.recovery?.kind, 'service_error');
    assert.equal(failed.response.speaker, 'system');
    assert.equal(failed.response.audioUrl, null);
    assert.equal(failed.conversation.at(-1).role, 'system');
    assert.equal(failed.step, session.step);
    assert.equal(failed.attempts.at(-1).informationComplete, false);
    assert.equal(synthesisCalls, 0);
    await assert.rejects(engine.submit('other-owner', session.id, input(failed, 'Hello')), { code: 'NOT_FOUND' });
    const replay = await engine.submit('owner', session.id, request);
    assert.equal(replay.revision, failed.revision);
    assert.equal(replay.attempts.length, 1);
  }
});

test('动态恢复候选不泄漏帮助，独立拒绝后仍不改变完成证据', async () => {
  const provider = createProvider({ mode: 'demo' });
  const store = createStore();
  const engine = createEngine({ store, providerFactory: () => provider });
  const session = await engine.createSession('owner', { mode: 'dynamic' });
  provider.understand = async () => ({ intent: 'answer', fruit: 'bananas', polarity: true, targetExpression: true });
  provider.generateRecovery = async () => ({ text: "I'm listening." });
  provider.checkRecovery = async () => ({ ok: false, reason: 'speaker_confusion' });
  const result = await say(engine, session, 'I like bananas.');
  assert.equal(result.response.recovery?.kind, 'conversation');
  assert.equal(result.response.source, 'fallback');
  assert.equal(result.response.fallbackReason, 'semantic_rejected');
  assert.equal(result.step, session.step);
  assert.equal(result.attempts[0].informationComplete, false);
  assert.equal(store.get(session.id).privateAudits[0].semantic.ok, false);
});

function wave() {
  const bytes = Buffer.alloc(8044);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(8000, 40);
  return { mimeType: 'audio/wav', base64: bytes.toString('base64') };
}

test('录音失败有独立提示和唯一历史编号，识别恢复后仍可完成目标', async () => {
  for (const errorCode of ['ASR_UNCERTAIN', 'PROVIDER_TIMEOUT', null]) {
    const provider = createProvider({ mode: 'demo' });
    const engine = createEngine({ store: createStore(), providerFactory: () => provider });
    const session = await engine.createSession('owner', { courseId: 'surprise-party-oral-v1', mode: 'dynamic' });
    provider.transcribe = async () => {
      if (errorCode) throw Object.assign(new Error('fixture'), { code: errorCode });
      return { text: '' };
    };
    const failed = await engine.submit('owner', session.id, { revision: session.revision, requestId: crypto.randomUUID(), audio: wave() });
    assert.equal(failed.response.recovery.kind, errorCode === 'PROVIDER_TIMEOUT' ? 'service_error' : 'recognition_failed');
    assert.equal(failed.response.speaker, 'system');
    assert.equal(failed.response.audioUrl, null);
    assert.equal(failed.attempts.at(-1).oralEvidence, false);
    assert.equal(new Set(failed.conversation.map(message => message.id)).size, failed.conversation.length);
    provider.transcribe = async () => ({ text: 'Where are you?' });
    const retried = await engine.submit('owner', session.id, { revision: failed.revision, requestId: crypto.randomUUID(), audio: wave() });
    assert.equal(retried.completedGoals.length, 1);
    assert.equal(retried.attempts.at(-1).oralEvidence, true);
    assert.equal(retried.response.recovery, undefined);
  }
});

test('恢复生成和合成故障不丢失当前含义，只附独立系统说明', async () => {
  const provider = createProvider({ mode: 'demo' });
  const engine = createEngine({ store: createStore(), providerFactory: () => provider });
  let session = await engine.createSession('owner', { mode: 'dynamic' });
  provider.mode = 'live';
  provider.understand = async () => ({ intent: 'uncertain', meaningUnderstood: true, fruit: null, polarity: null, targetExpression: false });
  provider.generateRecovery = async () => { throw Object.assign(new Error('fixture'), { code: 'PROVIDER_TIMEOUT' }); };
  provider.synthesize = async () => { throw Object.assign(new Error('fixture'), { code: 'PROVIDER_TIMEOUT' }); };
  session = await say(engine, session, 'Hello.');
  assert.equal(session.response.text, "I'm listening.");
  assert.equal(session.response.speaker, 'partner');
  assert.equal(session.response.audioUrl, null);
  assert.equal(session.response.audioUnavailableReason, 'recovery_audio_unavailable');
  assert.equal(session.conversation.at(-1).role, 'system');
  assert.equal(session.conversation.at(-2).role, 'assistant');
  assert.equal(session.attempts.at(-1).technicalError, null);
  assert.equal(session.attempts.at(-1).informationComplete, false);
});

test('理解和独立复核的含义标记分别验证，不接受字符串或用标记完成目标', async () => {
  const context = createOralCourse(example()).context({ step: 'draw' });
  const responses = [
    { ...emptyMeaning, meaningUnderstood: true },
    { intent: 'uncertain', goalEvidence: [], clarifyGoalId: null, meaningUnderstood: true },
    { ...emptyMeaning, meaningUnderstood: 'true' }
  ];
  const calls = [];
  const provider = createProvider({ mode: 'live', config: loadConfig({ SPEAKING_TEXT_API_KEY: 'test-only' }), fetchImpl: async (url, options) => {
    calls.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(responses.shift()) } }] }), { status: 200 });
  } });
  const proposal = await provider.understandOralTask({ text: 'I like apples.', context });
  const verified = await provider.verifyOralUnderstanding({ text: 'I like apples.', context, proposal });
  assert.equal(proposal.meaningUnderstood, true);
  assert.equal(verified.meaningUnderstood, true);
  assert.deepEqual(verified.goalIds, []);
  assert.equal(verified.targetExpression, false);
  await assert.rejects(provider.understandOralTask({ text: 'I like apples.', context }), { code: 'PROVIDER_INVALID' });
  assert.ok(calls.every(call => call.messages[0].content.includes('meaningUnderstood')));
});

test('恢复生成与复核只接收当前角色，不把未完成目标示范作为回应', async () => {
  const { recoveryContext, checkRecoveryCandidate } = await recoveryModule();
  const oral = createOralCourse(example());
  const state = oral.initialState();
  const context = recoveryContext(oral, state);
  assert.equal(context.partnerRoleZh, '练习伙伴');
  assert.equal(JSON.stringify(context).includes('demoRules'), false);
  assert.equal(JSON.stringify(context).includes('help'), false);
  assert.equal(checkRecoveryCandidate('The robot is drawing.', { text: 'Hello', context, curriculum: oral, state }).ok, false);
  const calls = [];
  const provider = createProvider({ mode: 'live', config: loadConfig({ SPEAKING_TEXT_API_KEY: 'test-only' }), fetchImpl: async (url, options) => {
    calls.push(JSON.parse(options.body));
    const result = calls.length === 1 ? { text: "I'm listening." } : { ok: true, reason: 'role_grounded' };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }), { status: 200 });
  } });
  const request = { text: 'Hello.', recovery: { kind: 'conversation' }, context, baseline: "I'm listening." };
  assert.equal((await provider.generateRecovery(request)).text, "I'm listening.");
  assert.equal((await provider.checkRecovery({ ...request, candidate: "I'm listening." })).ok, true);
  assert.equal(calls.length, 2);
  assert.match(calls[0].messages[0].content, /role/iu);
});

test('前端系统恢复与角色对话分开，系统历史不提供翻译', async () => {
  const { recoveryPresentation } = await import('../public/practice-view.js');
  assert.equal(typeof recoveryPresentation, 'function');
  const view = recoveryPresentation({ response: { speaker: 'system', text: '识别服务暂时不可用。', recovery: { kind: 'service_error' } } });
  assert.equal(view.system, true);
  assert.equal(view.notice, '识别服务暂时不可用。');
  assert.equal(recoveryPresentation({ response: { text: 'Could you say that another way?', recovery: { kind: 'meaning_unclear' } } }).system, false);
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="recovery-notice"[^>]*role="status"/u);
});
