import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { createEngine } from '../server/engine.mjs';
import { createCourses } from '../server/courses.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';
import { withInvitation } from '../fixtures/oral-invite-example.mjs';

async function setup(transform = data => data, fixedMedia = new Map()) {
  const moduleUrl = new URL('../server/oral-course.mjs', import.meta.url);
  assert.ok(await access(moduleUrl).then(() => true, () => false), '缺少新版通用适配器');
  const { createOralCourse } = await import(moduleUrl.href);
  const data = transform(JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8')));
  const curriculum = createOralCourse(data);
  const courses = createCourses({ oral: curriculum });
  const provider = createProvider({ mode: 'demo' });
  const store = createStore();
  const engine = createEngine({ store, courses, providerFactory: () => provider, courseMedia: new Map([[data.id, fixedMedia]]) });
  const session = await engine.createSession('owner', { courseId: data.id, mode: 'dynamic' });
  return { engine, provider, store, session, curriculum };
}

const input = (session, extra) => ({ revision: session.revision, requestId: crypto.randomUUID(), ...extra });
const say = (engine, session, text) => engine.submit('owner', session.id, input(session, { text }));

test('模型复述描述时回退到下一阶段招呼，仍保留已完成目标', async () => {
  const { engine, provider, session } = await setup();
  provider.generateOralTask = async () => ({ text: 'The robot is drawing.' });
  const result = await say(engine, session, 'The robot is drawing.');
  assert.equal(result.response.text, 'Hello!');
  assert.equal(result.response.source, 'fallback');
  assert.equal(result.response.fallbackReason, 'learner_echo');
  assert.equal(result.completedGoals.includes('draw'), true);
  assert.equal(result.conversation.at(-1).text, 'Hello!');
});

test('派对练习结束后集中给自然表达建议，不改变目标完成或强迫复述', async () => {
  const { engine, provider, session: first } = await setup(withInvitation);
  let session = await say(engine, first, 'The robot is drawing.');
  session = await say(engine, session, 'Where are you and what are you doing?');
  session = await say(engine, session, 'Invite your friends home.');
  provider.verifyOralUnderstanding = async () => ({ intent: 'answer', goalIds: ['together'], targetExpression: true, goalEvidence: [{ goalId: 'together', targetExpression: true }] });
  session = await say(engine, session, 'We can do a big party.');
  assert.equal(session.status, 'completed');
  assert.deepEqual(session.languageFeedback, []);
  assert.equal(session.attempts.at(-1).informationComplete, true);
  assert.deepEqual(session.completedGoals.includes('together'), true);
  provider.reviewLanguage = async () => ({ items: [{ attemptId: session.attempts.at(-1).id, kind: 'natural', original: 'We can do a big party.', better: 'We can have a big party.', explanationZh: '办派对可以用 have a party，意思没有改变。' }] });
  provider.checkLanguageReview = async () => ({ decisions: [{ index: 0, decision: 'accept', reason: 'natural_expression' }] });
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.items[0].better, 'We can have a big party.');
  assert.deepEqual(engine.get('owner', session.id).completedGoals, session.completedGoals);
  assert.equal(engine.get('owner', session.id).status, 'completed');
});

test('查看课本不推进目标或版本，但后续完成不冒充无提示', async () => {
  const { engine, session } = await setup();
  assert.deepEqual(engine.recordEvent('owner', session.id, { revision: session.revision, type: 'material_opened', elapsedMs: null }), { recorded: true });
  const unchanged = engine.get('owner', session.id);
  assert.equal(unchanged.revision, session.revision);
  assert.deepEqual(unchanged.completedGoals, []);
  assert.equal(unchanged.helpHistory[0].kind, 'material');
  assert.deepEqual(unchanged.helpHistory.map(help => help.target), unchanged.taskView.pendingGoals.map(goal => goal.id));
  engine.recordEvent('owner', session.id, { revision: session.revision, type: 'material_opened', elapsedMs: null });
  assert.equal(engine.get('owner', session.id).helpHistory.length, unchanged.taskView.pendingGoals.length);
  assert.throws(() => engine.recordEvent('owner', session.id, { revision: session.revision, type: 'material_opened', elapsedMs: 1 }), { code: 'INVALID_EVENT' });
  const result = await say(engine, unchanged, 'The robot is drawing.');
  assert.equal(result.attempts[0].goalEvidence[0].unprompted, false);
  assert.equal(result.helpHistory.some(help => result.taskView.pendingGoals.some(goal => goal.id === help.target)), false);
  assert.throws(() => engine.recordEvent('owner', session.id, { revision: session.revision, type: 'material_opened', elapsedMs: null }), { code: 'STALE_TURN' });
  assert.throws(() => engine.recordEvent('other', session.id, { revision: result.revision, type: 'material_opened', elapsedMs: null }), { code: 'NOT_FOUND' });
});

test('技术失败诊断保留在私有记录，不通过学生接口暴露', async () => {
  const { engine, provider, store, session } = await setup();
  provider.understandOralTask = async () => { throw Object.assign(new Error('invalid'), { code: 'PROVIDER_INVALID', diagnostic: { stage: 'oral-understand', fieldTypes: { targetExpression: 'string' } } }); };
  const result = await say(engine, session, 'The robot is drawing.');
  assert.equal(result.attempts[0].technicalError, 'PROVIDER_INVALID');
  assert.equal(result.step, session.step);
  assert.equal(JSON.stringify(result).includes('fieldTypes'), false);
  assert.equal(store.get(session.id).privateAudits[0].diagnostic.fieldTypes.targetExpression, 'string');
});

test('真正判定故障使用独立系统提示，不合成、不推进且重试可继续', async () => {
  const technical = '服务暂时不可用，可以重试或退出。';
  const audio = { bytes: Buffer.from('fixture-wave'), mimeType: 'audio/wav', source: 'oral-fixed', reviewStatus: 'unreviewed' };
  const { engine, provider, store, session } = await setup(data => data, new Map([[technical, audio]]));
  const understand = provider.understandOralTask;
  provider.understandOralTask = async () => { throw Object.assign(new Error('fixture invalid'), { code: 'PROVIDER_INVALID' }); };
  const failed = await say(engine, session, 'The robot is drawing.');
  const expected = '系统暂时未能完成判断，请稍后重试。这不表示你说错了。';
  assert.equal(failed.response.text, expected);
  assert.equal(failed.step, session.step);
  assert.deepEqual(failed.completedGoals, []);
  assert.equal(failed.attempts[0].technicalError, 'PROVIDER_INVALID');
  assert.equal(failed.response.audioUrl, null);
  assert.equal(failed.response.speaker, 'system');
  assert.equal(failed.response.audioSource, undefined);
  assert.equal(failed.response.audioUnavailableReason, undefined);
  provider.understandOralTask = understand;
  const retried = await say(engine, failed, 'The robot is drawing.');
  assert.equal(retried.completedGoals.includes('draw'), true);
  assert.equal(store.get(session.id).attempts.length, 2);
});

test('引擎独立过滤实时适配器误放行，邀请和共同活动可分轮完成', async () => {
  const { engine, provider, store, session: first } = await setup(withInvitation);
  let session = await say(engine, first, 'The robot is drawing.');
  session = await say(engine, session, 'Where are you and what are you doing?');
  provider.mode = 'live';
  provider.verifyOralUnderstanding = async ({ text }) => ({ intent: 'answer', goalIds: ['invite-home', 'together'], targetExpression: true, clarifyGoalId: null,
    goalEvidence: [
      { goalId: 'invite-home', targetExpression: true, evidenceText: text, speechAct: 'request' },
      { goalId: 'together', targetExpression: false, evidenceText: text, speechAct: 'proposal' }
    ] });
  session = await say(engine, session, 'Mom invites friends home.');
  assert.equal(session.status, 'active');
  assert.equal(session.step, 'invite-home');
  assert.equal(session.completedGoals.length, 3);
  assert.equal(session.attempts.at(-1).technicalError, null);
  assert.deepEqual(session.attempts.at(-1).goalEvidence, []);
  assert.equal(store.get(session.id).privateAudits.some(audit => audit.stage === 'oral-evidence'), true);
  session = await say(engine, session, 'Mum, invite your friends home.');
  assert.equal(session.status, 'active');
  assert.equal(session.step, 'together');
  assert.equal(session.completedGoals.length, 4);
  assert.deepEqual(session.attempts.at(-1).goalEvidence.map(item => item.goalId), ['invite-home']);
  assert.equal(session.attempts.at(-1).goalEvidence[0].evidenceText, 'Mum, invite your friends home.');
  session = await say(engine, session, 'One big party.');
  assert.equal(session.status, 'completed');
  assert.equal(session.completedGoals.length, 5);
  assert.equal(session.attempts.at(-1).targetExpression, false);
});

test('澄清后的地点补全邀请，自动提示污染目标证据但不污染共同活动', async () => {
  const { engine, session: first } = await setup(withInvitation);
  let session = await say(engine, first, 'The robot is drawing.');
  session = await say(engine, session, 'Where are you and what are you doing?');
  session = await say(engine, session, 'Invite your friends.');
  assert.equal(session.pendingGoalId, 'invite-home');
  assert.equal(session.response.text, 'Home or work?');
  assert.equal(session.helpHistory.at(-1).source, 'automatic-clarification');
  session = await say(engine, session, 'Home.');
  assert.equal(session.attempts.at(-1).goalEvidence[0].unprompted, false);
  assert.equal(session.attempts.at(-1).targetExpression, false);
  session = await say(engine, session, 'One big party.');
  assert.equal(session.attempts.at(-1).goalEvidence[0].unprompted, true);
  assert.equal(session.status, 'completed');
});

test('否定撤销澄清记忆，Home 不会复活已撤销邀请；跳过不算完成', async () => {
  const { engine, session: first } = await setup(withInvitation);
  let session = await say(engine, first, 'The robot is drawing.');
  session = await say(engine, session, 'Where are you and what are you doing?');
  session = await say(engine, session, 'Invite your friends.');
  session = await say(engine, session, "Don't invite your friends home.");
  assert.equal(session.pendingGoalId, null);
  session = await say(engine, session, 'Home.');
  assert.equal(session.completedGoals.includes('invite-home'), false);
  session = await engine.skip('owner', session.id, input(session, {}));
  session = await say(engine, session, 'One big party.');
  assert.equal(session.endReason, 'skipped');
  assert.equal(session.completedGoals.length, 4);
});

test('中间其他含义或技术失败不会保留可复活的邀请记忆', async () => {
  for (const fail of [false, true]) {
    const { engine, provider, session: first } = await setup(withInvitation);
    let session = await say(engine, first, 'The robot is drawing.');
    session = await say(engine, session, 'Where are you and what are you doing?');
    session = await say(engine, session, 'Invite your friends.');
    provider.verifyOralUnderstanding = fail ? async () => { throw Object.assign(new Error('fixture timeout'), { code: 'PROVIDER_TIMEOUT' }); }
      : async () => ({ intent: 'answer', goalIds: ['together'], targetExpression: true, clarifyGoalId: null });
    session = await say(engine, session, "Don't invite your friends. We can have one big party.");
    assert.equal(session.pendingGoalId, null);
  }
});

test('新话语中否定加求助也清除邀请，帮助按钮不伪造新的话语', async () => {
  for (const text of ["Don't invite your friends home. help.", "Don't invite your friends home. 不会说"]) {
    const { engine, session: first } = await setup(withInvitation);
    let session = await say(engine, first, 'The robot is drawing.');
    session = await say(engine, session, 'Where are you and what are you doing?');
    session = await say(engine, session, 'Invite your friends.');
    session = await say(engine, session, text);
    assert.equal(session.pendingGoalId, null);
    session = await say(engine, session, 'Home.');
    assert.equal(session.completedGoals.includes('invite-home'), false);
  }
});

test('同一句邀请及共同活动直接完成，不需要鼠标确认', async () => {
  const { engine, session: first } = await setup(withInvitation);
  let session = await say(engine, first, 'The robot is drawing.');
  session = await say(engine, session, 'Where are you and what are you doing?');
  session = await say(engine, session, 'Invite your friends home. We can have one big party.');
  assert.equal(session.status, 'completed');
  assert.equal(session.completedGoals.length, 5);
});

test('独立复核在更新状态前执行，并按每目标句式证据记录', async () => {
  const { engine, provider, session: first } = await setup();
  provider.verifyOralUnderstanding = async () => ({ intent: 'uncertain', goalIds: [], targetExpression: false, clarifyGoalId: null, goalEvidence: [] });
  const rejected = await say(engine, first, 'The robot is drawing.');
  assert.equal(rejected.completedGoals.length, 0);
  provider.verifyOralUnderstanding = async input => input.proposal;
  let session = await say(engine, rejected, 'The robot is drawing.');
  provider.verifyOralUnderstanding = async () => ({ intent: 'question', goalIds: ['ask-location', 'ask-action'], targetExpression: false, clarifyGoalId: null,
    goalEvidence: [{ goalId: 'ask-location', targetExpression: true }, { goalId: 'ask-action', targetExpression: false }] });
  session = await say(engine, session, 'Where are you? Doing?');
  assert.equal(session.attempts.at(-1).goalEvidence.find(item => item.goalId === 'ask-location').targetExpression, true);
  assert.equal(session.attempts.at(-1).goalEvidence.find(item => item.goalId === 'ask-action').targetExpression, false);
});

test('引擎接入通用任务与学生可见材料，换序提问并显示角色回答', async () => {
  const { engine, session: first } = await setup();
  assert.equal(first.taskView.titleZh, '说说机器人');
  let session = await say(engine, first, 'The robot is drawing.');
  session = await say(engine, session, 'What are you doing?');
  assert.equal(session.progress.current, 2);
  assert.match(session.response.text, /reading/u);
  session = await say(engine, session, 'Where are you?');
  assert.equal(session.status, 'completed');
  assert.equal(session.completedGoals.length, 3);
  assert.equal(session.summary.oralAttempts, 0);
  assert.equal(session.conversation.at(-1).text, session.response.text);
});

test('目标选择帮助只作用当前任务，不污染另一目标', async () => {
  const { engine, session: first } = await setup();
  let session = await say(engine, first, 'The robot is drawing.');
  await assert.rejects(engine.help('owner', session.id, input(session, { kind: 'example', target: 'draw' })), { code: 'INVALID_HELP' });
  session = await engine.help('owner', session.id, input(session, { kind: 'example', target: 'ask-action' }));
  session = await say(engine, session, 'Where are you?');
  assert.equal(session.attempts.at(-1).goalEvidence[0].unprompted, true);
  session = await say(engine, session, 'What are you doing?');
  assert.equal(session.attempts.at(-1).goalEvidence[0].unprompted, false);
});

test('合并目标按每目标分类提示证据，不能用统一布尔夸大', async () => {
  const { engine, session: first } = await setup();
  let session = await say(engine, first, 'The robot is drawing.');
  session = await engine.help('owner', session.id, input(session, { kind: 'keyword', target: 'ask-action' }));
  session = await say(engine, session, 'Where are you and what are you doing?');
  const evidence = session.attempts.at(-1).goalEvidence;
  assert.equal(evidence.find(item => item.goalId === 'ask-location').unprompted, true);
  assert.equal(evidence.find(item => item.goalId === 'ask-action').unprompted, false);
  assert.equal(session.attempts.at(-1).unprompted, false);
  assert.equal(session.status, 'completed');
});

test('拒绝或合成失败只能回退实际动作，角色信息不会丢失', async () => {
  const { engine, provider, session: first } = await setup();
  let session = await say(engine, first, 'The robot is drawing.');
  provider.generateOralTask = async () => ({ text: 'Tell me your phone number.' });
  session = await say(engine, session, 'Where are you?');
  assert.equal(session.response.source, 'fallback');
  assert.match(session.response.text, /classroom/u);
  assert.equal(session.conversation.at(-1).text, session.response.text);
});

test('默认旧课程不能新建，主动交流测试课与水果进度独立', async () => {
  const { engine, curriculum } = await setup();
  await assert.rejects(engine.createSession('owner', { courseId: 'surprise-party-draft' }), { code: 'INVALID_COURSE' });
  const fruit = await engine.createSession('owner', {});
  assert.equal(fruit.steps.length, 4);
  assert.equal(fruit.taskView, undefined);
  assert.equal(curriculum.course.steps.length, 3);
});
