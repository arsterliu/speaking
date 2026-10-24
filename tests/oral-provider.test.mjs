import test from 'node:test';
import assert from 'node:assert/strict';
import { createProvider, loadConfig } from '../server/providers.mjs';
import { readFile } from 'node:fs/promises';
import { createOralCourse } from '../server/oral-course.mjs';
import { withInvitation } from '../fixtures/oral-invite-example.mjs';

const context = { goalIds: ['ask-place', 'ask-action'], goals: [{ id: 'ask-place', expectedIntent: 'question', meaningZh: '问角色位置' }, { id: 'ask-action', expectedIntent: 'question', meaningZh: '问角色动作' }], taskId: 'phone', role: 'learner-asks-story-role-not-personal-location', facts: [] };
function providerFor(results) {
  const calls = [];
  const provider = createProvider({ mode: 'live', config: loadConfig({ SPEAKING_TEXT_API_KEY: 'fixture-key' }), fetchImpl: async (url, options) => {
    calls.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(results.shift()) } }], usage: { prompt_tokens: 100, completion_tokens: 25 } }), { status: 200 });
  } });
  return { provider, calls };
}

const evidenceContext = {
  taskType: 'invite', taskId: 'invite', goalIds: ['invite-home', 'together'], completedGoalIds: [], pendingGoalId: null,
  goals: [
    { id: 'invite-home', expectedIntent: 'answer', meaningZh: '请妈妈邀请朋友来家里，不是描述妈妈的行为。', completionCheck: {
      speechAct: 'request', concepts: [
        { id: 'action', terms: ['invite', 'bring', 'ask', 'come', 'join', 'welcome', 'let', 'have', 'get'] },
        { id: 'guests', terms: ['friend', 'friends', 'them', 'they', 'colleagues', 'pals'] },
        { id: 'destination', terms: ['home', 'house', 'place', 'here', 'over'] }
      ]
    } },
    { id: 'together', expectedIntent: 'answer', meaningZh: '明确提出大家一起聚会，不能从邀请推断。', completionCheck: {
      speechAct: 'proposal', concepts: [
        { id: 'activity', terms: ['party', 'celebrate', 'celebration', 'get-together', 'gathering'] },
        { id: 'shared', terms: ['we', 'us', "let's", 'together', 'all', 'everyone', 'one'] }
      ]
    } }
  ]
};

const acceptedProposal = { intent: 'answer', goalIds: ['invite-home', 'together'], targetExpression: true, clarifyGoalId: null };

test('双模型误把描述当邀请且补共同活动时，不完成任一目标', async () => {
  const text = 'Mom invites friends home.';
  const { provider } = providerFor([{ intent: 'answer', clarifyGoalId: null, goalEvidence: [
    { goalId: 'invite-home', targetExpression: true, evidenceText: text, speechAct: 'request' },
    { goalId: 'together', targetExpression: false, evidenceText: text, speechAct: 'proposal' }
  ] }]);
  const result = await provider.verifyOralUnderstanding({ text, context: evidenceContext, proposal: acceptedProposal });
  assert.deepEqual(result.goalIds, []);
  assert.equal(result.intent, 'uncertain');
  assert.equal(result.targetExpression, false);
});

test('邀请只能完成邀请，复核虚构共同活动引用也不能补目标', async () => {
  for (const evidenceText of ['Invite your friends home.', 'We can have one big party.']) {
    const { provider } = providerFor([{ intent: 'answer', clarifyGoalId: null, goalEvidence: [
      { goalId: 'invite-home', targetExpression: true, evidenceText: 'Invite your friends home.', speechAct: 'request' },
      { goalId: 'together', targetExpression: true, evidenceText, speechAct: 'proposal' }
    ] }]);
    const result = await provider.verifyOralUnderstanding({ text: 'Invite your friends home.', context: evidenceContext, proposal: acceptedProposal });
    assert.deepEqual(result.goalIds, ['invite-home']);
    assert.equal(result.goalEvidence[0].evidenceText, 'Invite your friends home.');
  }
});

test('原话证据接受礼貌、同义、合并、短句及改口，不要求固定示范', async () => {
  const examples = [
    { text: 'Could you invite them to our place?', goalId: 'invite-home', speechAct: 'request', targetExpression: true },
    { text: 'Mum, please bring your friends home.', goalId: 'invite-home', speechAct: 'request', targetExpression: true },
    { text: "Let's celebrate together!", goalId: 'together', speechAct: 'proposal', targetExpression: true },
    { text: 'One big party.', goalId: 'together', speechAct: 'proposal', targetExpression: false },
    { text: 'Do not invite them. I mean, bring your friends home.', evidenceText: 'bring your friends home.', goalId: 'invite-home', speechAct: 'request', targetExpression: true }
  ];
  for (const example of examples) {
    const { provider } = providerFor([{ intent: 'answer', clarifyGoalId: null, goalEvidence: [
      { goalId: example.goalId, targetExpression: example.targetExpression, evidenceText: example.evidenceText ?? example.text, speechAct: example.speechAct }
    ] }]);
    const result = await provider.verifyOralUnderstanding({ text: example.text, context: evidenceContext, proposal: acceptedProposal });
    assert.deepEqual(result.goalIds, [example.goalId], example.text);
    assert.equal(result.targetExpression, example.targetExpression);
  }
  const { provider } = providerFor([{ intent: 'answer', clarifyGoalId: null, goalEvidence: [
    { goalId: 'invite-home', targetExpression: true, evidenceText: 'Invite your friends home.', speechAct: 'request' },
    { goalId: 'together', targetExpression: true, evidenceText: 'We can all have one big party.', speechAct: 'proposal' }
  ] }]);
  const result = await provider.verifyOralUnderstanding({ text: 'Invite your friends home. We can all have one big party.', context: evidenceContext, proposal: acceptedProposal });
  assert.deepEqual(result.goalIds, ['invite-home', 'together']);
});

test('没有原话证据或交流行为不符时保持未完成，不记录语言错误', async () => {
  for (const evidence of [
    { goalId: 'invite-home', targetExpression: true },
    { goalId: 'invite-home', targetExpression: true, evidenceText: 'Invite your friends home.', speechAct: 'description' },
    { goalId: 'together', targetExpression: true, evidenceText: 'We can all have one big party.', speechAct: 'proposal' }
  ]) {
    const { provider } = providerFor([{ intent: 'answer', goalEvidence: [evidence], clarifyGoalId: null }]);
    const result = await provider.verifyOralUnderstanding({ text: 'Invite your friends home.', context: evidenceContext, proposal: acceptedProposal });
    assert.deepEqual(result.goalIds, []);
  }
});

test('证据不能省略原句否定、截取陈述中的邀请或复活最后已撤销的内容', async () => {
  for (const text of [
    "Don't invite your friends home.",
    'Mum is going to invite your friends home.',
    'Invite your friends home. Actually, do not invite your friends home.',
    'Invite your friends home. Do not invite your friends home.'
  ]) {
    const { provider } = providerFor([{ intent: 'answer', clarifyGoalId: null, goalEvidence: [
      { goalId: 'invite-home', targetExpression: true, evidenceText: 'invite your friends home', speechAct: 'request' }
    ] }]);
    const result = await provider.verifyOralUnderstanding({ text, context: evidenceContext, proposal: acceptedProposal });
    assert.deepEqual(result.goalIds, [], text);
  }
});

test('配置澄清后的短地点有原话证据，不因此完成共同活动', async () => {
  const data = withInvitation(JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8')));
  const curriculum = createOralCourse(data);
  const context = curriculum.context({ ...curriculum.initialState(), step: 'invite-home', pendingGoalId: 'invite-home' });
  const { provider, calls } = providerFor([]);
  const proposal = await provider.understandOralTask({ text: 'Home.', context });
  const result = await provider.verifyOralUnderstanding({ text: 'Home.', context, proposal });
  assert.deepEqual(result.goalIds, ['invite-home']);
  assert.equal(result.goalEvidence[0].evidenceText, 'Home.');
  assert.equal(calls.length, 0);
});

test('描述阶段不可用的已知澄清安全放弃，未知澄清仍报告契约错误', async () => {
  const describeContext = { taskType: 'describe', goalIds: ['draw'], goals: [{ id: 'draw', expectedIntent: 'answer', meaningZh: '机器人正在画画' }] };
  const { provider } = providerFor([
    { intent: 'answer', goalIds: [], targetExpression: false, clarifyGoalId: 'draw' },
    { intent: 'answer', goalEvidence: [], clarifyGoalId: 'draw' }
  ]);
  const proposal = await provider.understandOralTask({ text: 'That is drawing man.', context: describeContext });
  const result = await provider.verifyOralUnderstanding({ text: 'That is drawing man.', context: describeContext, proposal });
  assert.equal(result.clarifyGoalId, null);
  assert.equal(result.intent, 'uncertain');
  assert.deepEqual(result.goalIds, []);
  const broken = providerFor([{ intent: 'answer', goalEvidence: [], clarifyGoalId: 'unknown' }]);
  await assert.rejects(broken.provider.verifyOralUnderstanding({ text: 'That is drawing man.', context: describeContext, proposal }), { code: 'PROVIDER_INVALID' });
});

test('礼貌邀请的问句形式规范为交流请求，仍须独立复核', async () => {
  const inviteContext = { taskType: 'invite', taskId: 'invite', goalIds: ['invite-home'], goals: [{ id: 'invite-home', expectedIntent: 'answer', meaningZh: '邀请朋友来家里' }] };
  const { provider, calls } = providerFor([
    { intent: 'question', goalIds: ['invite-home'], targetExpression: true, clarifyGoalId: null },
    { intent: 'question', goalEvidence: [{ goalId: 'invite-home', targetExpression: true, evidenceText: 'Could you invite your friend to our home?', speechAct: 'request' }], clarifyGoalId: null }
  ]);
  const text = 'Could you invite your friend to our home?';
  const proposal = await provider.understandOralTask({ text, context: inviteContext });
  assert.equal(proposal.intent, 'answer');
  const result = await provider.verifyOralUnderstanding({ text, context: inviteContext, proposal });
  assert.deepEqual(result.goalIds, ['invite-home']);
  assert.equal(result.intent, 'answer');
  assert.equal(calls.length, 2);
});

test('邀请规范不补全复核拒绝的目标，也不放行非法字段', async () => {
  const inviteContext = { taskType: 'invite', goalIds: ['invite-home'], goals: [{ id: 'invite-home', expectedIntent: 'answer', meaningZh: '邀请到家' }] };
  const { provider } = providerFor([{ intent: 'uncertain', goalEvidence: [], clarifyGoalId: null }]);
  const result = await provider.verifyOralUnderstanding({ text: "Could you not invite your friend home?", context: inviteContext, proposal: { intent: 'answer', goalIds: ['invite-home'], clarifyGoalId: null } });
  assert.deepEqual(result.goalIds, []);
  const broken = providerFor([{ intent: 'question', goalIds: ['invite-home'], targetExpression: 'true', clarifyGoalId: null }]);
  await assert.rejects(broken.provider.understandOralTask({ text: 'Could you invite them home?', context: inviteContext }), error => {
    assert.equal(error.code, 'PROVIDER_INVALID');
    assert.equal(error.diagnostic.stage, 'oral-understand');
    assert.equal(error.diagnostic.fieldTypes.targetExpression, 'string');
    return true;
  });
});

test('生成和检查不携带帮助答案，明确不复述学生话语', async () => {
  const { provider, calls } = providerFor([{ text: 'Hello!' }, { ok: true, reason: 'greeting' }]);
  const input = { text: 'The robot is drawing.', current: { ...context, goals: [{ ...context.goals[0], help: { example: 'LEAKED-EXAMPLE' }, demoRules: [{ exact: 'LEAKED-RULE' }] }] }, next: context, action: { type: 'oral_continue', baseline: 'Hello!', replyTexts: [] } };
  await provider.generateOralTask(input);
  await provider.checkOralTask({ ...input, candidate: 'Hello!' });
  assert.doesNotMatch(JSON.stringify(calls), /LEAKED-EXAMPLE|LEAKED-RULE/u);
  assert.match(calls[0].messages[0].content, /repeat|echo/iu);
});

test('真实理解契约允许主动询问和合并目标，角色自述不能冒充提问', async () => {
  const { provider, calls } = providerFor([{ intent: 'question', goalIds: ['ask-action', 'ask-place'], targetExpression: true, clarifyGoalId: null }]);
  assert.equal(typeof provider.understandOralTask, 'function');
  const result = await provider.understandOralTask({ text: 'Where are you and what are your friends doing?', context });
  assert.equal(result.intent, 'question');
  assert.equal(result.goalIds.length, 2);
  assert.match(calls[0].messages[0].content, /question|speaker|negation/iu);
});

test('真实理解不发送帮助示范和模拟匹配规则，区分未完成含义与短句证据', async () => {
  const { provider, calls } = providerFor([{ intent: 'uncertain', goalIds: [], targetExpression: false, clarifyGoalId: null }]);
  const enriched = structuredClone(context);
  enriched.goals[0].help = { example: 'LEAKED-ANSWER' };
  enriched.goals[0].demoRules = [{ exact: 'LEAKED-RULE' }];
  await provider.understandOralTask({ text: 'not here', context: enriched });
  const body = JSON.stringify(calls[0]);
  assert.doesNotMatch(body, /LEAKED-ANSWER|LEAKED-RULE/);
  assert.match(calls[0].messages[0].content, /negated|negative/i);
});

test('理解拒绝未允许目标、错误意图类型、重复及伪布尔', async () => {
  for (const result of [
    { intent: 'question', goalIds: ['hidden'], targetExpression: true, clarifyGoalId: null },
    { intent: 'question', goalIds: ['ask-place', 'ask-place'], targetExpression: true, clarifyGoalId: null },
    { intent: 'question', goalIds: ['ask-place'], targetExpression: 'true', clarifyGoalId: null },
    { intent: 'help', goalIds: ['ask-place'], targetExpression: true, clarifyGoalId: null },
    { intent: 'answer', goalIds: ['ask-place'], targetExpression: true, clarifyGoalId: null }
  ]) {
    const { provider } = providerFor([result]);
    assert.equal(typeof provider.understandOralTask, 'function');
    await assert.rejects(provider.understandOralTask({ text: 'sample', context }), { code: 'PROVIDER_INVALID' });
  }
});

test('生成和独立检查接收精确角色回复和动作，不用旧版 next.promptEn 跳过回答', async () => {
  const { provider, calls } = providerFor([{ text: "I'm at work." }, { ok: true, reason: 'approved' }]);
  assert.equal(typeof provider.generateOralTask, 'function');
  assert.equal(typeof provider.checkOralTask, 'function');
  const input = { text: 'Where are you?', current: context, next: context, action: { type: 'oral_continue', baseline: "I'm at work.", replyTexts: ["I'm at work."], answeredGoalIds: ['ask-place'] } };
  const candidate = await provider.generateOralTask(input);
  const checked = await provider.checkOralTask({ ...input, candidate: candidate.text });
  assert.equal(checked.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(JSON.stringify(calls).includes("I'm at work."), true);
});

test('独立含义复核可拒绝错误完成并逐目标返回句式证据', async () => {
  const { provider } = providerFor([{ intent: 'question', goalEvidence: [{ goalId: 'ask-place', targetExpression: true, evidenceText: 'Where are you?', speechAct: 'question' }, { goalId: 'ask-action', targetExpression: false, evidenceText: 'Friends doing?', speechAct: 'question' }], clarifyGoalId: null }]);
  assert.equal(typeof provider.verifyOralUnderstanding, 'function');
  const result = await provider.verifyOralUnderstanding({ text: 'Where are you? Friends doing?', context, proposal: { intent: 'question', goalIds: ['ask-place', 'ask-action'], targetExpression: true, clarifyGoalId: null } });
  assert.equal(result.goalEvidence[0].targetExpression, true);
  assert.equal(result.goalEvidence[1].targetExpression, false);
  assert.equal(result.targetExpression, false);
});

test('已配置的澄清与短地点是确定控制分支，不能依靠模型猜上下文', async () => {
  const data = withInvitation(JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8')));
  const curriculum = createOralCourse(data);
  const state = { ...curriculum.initialState(), step: 'invite-home' };
  const { provider, calls } = providerFor([]);
  const partial = await provider.understandOralTask({ text: 'Invite your friends.', context: curriculum.context(state) });
  assert.equal(partial.clarifyGoalId, 'invite-home');
  const unrelated = await provider.understandOralTask({ text: 'Home.', context: curriculum.context(state) });
  assert.deepEqual(unrelated.goalIds, []);
  assert.equal(unrelated.clarifyGoalId, null);
  const pending = { ...state, pendingGoalId: 'invite-home' };
  const context = curriculum.context(pending);
  const proposal = await provider.understandOralTask({ text: 'Home.', context });
  const reviewed = await provider.verifyOralUnderstanding({ text: 'Home.', context, proposal });
  assert.deepEqual(reviewed.goalIds, ['invite-home']);
  assert.equal(reviewed.targetExpression, false);
  assert.equal(calls.length, 0);
});

test('两次语义判断不一致时不新增目标或猜测澄清', async () => {
  const enriched = structuredClone(context);
  enriched.goals[0].clarification = { meaningZh: '缺信息', continuationMeaningZh: '补全信息' };
  const { provider } = providerFor([{ intent: 'question', goalEvidence: [{ goalId: 'ask-place', targetExpression: true }], clarifyGoalId: 'ask-action' }]);
  enriched.goals[1].clarification = { meaningZh: '缺信息', continuationMeaningZh: '补全信息' };
  const reviewed = await provider.verifyOralUnderstanding({ text: 'sample', context: enriched, proposal: { intent: 'uncertain', goalIds: [], targetExpression: false, clarifyGoalId: null } });
  assert.deepEqual(reviewed.goalIds, []);
  assert.equal(reviewed.clarifyGoalId, null);
});

test('模拟规则保守区分动作角色、主动询问及否定，不证明真实语义质量', async () => {
  const data = withInvitation(JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8')));
  const curriculum = createOralCourse(data);
  const provider = createProvider({ mode: 'demo' });
  for (const item of [{ step: 'draw', text: 'Mum is drawing.' }, { step: 'ask-action', text: 'You are doing reading.' }, { step: 'invite-home', text: "I won't invite your friends home." }]) {
    const result = await provider.understandOralTask({ text: item.text, context: curriculum.context({ ...curriculum.initialState(), step: item.step }) });
    assert.deepEqual(result.goalIds, []);
  }
});
