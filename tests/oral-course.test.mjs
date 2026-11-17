import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { configuredOralControl } from '../server/oral-course.mjs';
import { verifyOralEvidence } from '../server/oral-model-contract.mjs';
import { withInvitation } from '../fixtures/oral-invite-example.mjs';

export async function fixture() {
  return JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8'));
}

export async function adapter(packageData) {
  const moduleUrl = new URL('../server/oral-course.mjs', import.meta.url);
  assert.ok(await access(moduleUrl).then(() => true, () => false), '必须实现配置化口语课程适配器');
  const { createOralCourse } = await import(moduleUrl.href);
  return createOralCourse(packageData ?? await fixture());
}

const understood = (intent, goalIds, targetExpression = true, clarifyGoalId = null) => ({ intent, goalIds, targetExpression, clarifyGoalId });

test('可配置的最低证据校验不接受空概念、重复概念、非法行为或无词项', async () => {
  const source = withInvitation(await fixture());
  const curriculum = await adapter(source);
  assert.equal(curriculum.context({ ...curriculum.initialState(), step: 'invite-home' }).goals[0].completionCheck.speechAct, 'request');
  for (const completionCheck of [
    null,
    { speechAct: 'description', concepts: [{ id: 'activity', terms: ['party'] }] },
    { speechAct: 'proposal', concepts: [] },
    { speechAct: 'proposal', concepts: [{ id: 'activity', terms: [] }] },
    { speechAct: 'proposal', concepts: [{ id: 'activity', terms: ['/'] }] },
    { speechAct: 'proposal', concepts: [{ id: 'activity', terms: ['party'] }, { id: 'activity', terms: ['celebrate'] }] }
  ]) {
    const data = structuredClone(source);
    data.tasks.at(-1).goals[0].completionCheck = completionCheck;
    await assert.rejects(adapter(data), { code: 'INVALID_COURSE' });
  }
  const changed = structuredClone(source);
  changed.tasks.at(-1).goals[0].completionCheck.concepts[0].terms.push('welcome back');
  assert.notEqual((await adapter(changed)).course.version, curriculum.course.version);
});

test('复述已回答内容不能替代下一阶段招呼，合法招呼与角色回答仍可用', async () => {
  const curriculum = await adapter();
  const state = curriculum.initialState();
  const decision = curriculum.actionFor(understood('answer', ['draw']), state);
  const input = { text: 'The robot is drawing.', action: decision.action, current: curriculum.context(state), next: curriculum.context(decision.next) };
  assert.equal(curriculum.checkCandidate('The robot is drawing.', input).ok, false);
  assert.equal(curriculum.checkCandidate('Hello!', input).ok, true);
  assert.equal(curriculum.checkCandidate('Good!', input).ok, false);
});

test('确定控制分支不丢弃中文否定或额外内容后再匹配 Home', async () => {
  const curriculum = await adapter(withInvitation(await fixture()));
  const context = curriculum.context({ ...curriculum.initialState(), step: 'invite-home', pendingGoalId: 'invite-home' });
  assert.equal(configuredOralControl({ text: '不去 Home', context }), null);
  assert.equal(configuredOralControl({ text: 'Home? I am not sure.', context }), null);
});

test('缺地点的邀请保留待澄清含义，否定后不能再凭地点完成', async () => {
  const data = await fixture();
  data.tasks[0].goals[0].clarification = { prompt: 'Home or work?', meaningZh: '邀请已表达但地点缺失', continuationMeaningZh: '确认地点为家', demoRules: [{ all: ['invite'] }], continuationRules: [{ exact: 'home' }] };
  const curriculum = await adapter(data);
  const partial = curriculum.actionFor(understood('answer', [], false, 'draw'), curriculum.initialState());
  assert.equal(partial.next.pendingGoalId, 'draw');
  assert.deepEqual(partial.autoHelpTargets, ['draw']);
  assert.equal(curriculum.fixedResponse(partial.action), 'Home or work?');
  assert.equal(curriculum.context(partial.next).pendingGoalId, 'draw');
  const negative = curriculum.actionFor(understood('uncertain', [], false), partial.next);
  assert.equal(negative.next.pendingGoalId, null);
  const negativeAnswer = curriculum.actionFor(understood('answer', [], false), partial.next);
  assert.equal(negativeAnswer.next.pendingGoalId, null);
});

test('另一课程名称和三目标由同一配置适配器解释，来源及边界无硬编码', async () => {
  const curriculum = await adapter();
  assert.equal(curriculum.course.id, 'classroom-example');
  assert.equal(curriculum.course.steps.length, 3);
  assert.equal(curriculum.progress(curriculum.initialState()).current, 0);
  assert.equal(curriculum.view(curriculum.initialState()).contextZh.includes('机器人'), true);
  assert.equal(curriculum.context(curriculum.initialState()).goals[0].meaningZh, '机器人正在画画');
});

test('两个询问目标可换序，角色回答不丢失，进度按实际完成数', async () => {
  const curriculum = await adapter();
  const first = curriculum.actionFor(understood('answer', ['draw']), curriculum.initialState());
  assert.equal(curriculum.fixedResponse(first.action), 'Hello!');
  const second = curriculum.actionFor(understood('question', ['ask-action']), first.next);
  assert.equal(second.next.step, 'ask-location');
  assert.equal(curriculum.progress(second.next).current, 2);
  assert.equal(curriculum.fixedResponse(second.action), "I'm reading.");
  const last = curriculum.actionFor(understood('question', ['ask-location']), second.next);
  assert.equal(last.next.status, 'completed');
  assert.ok(curriculum.fixedResponse(last.action).includes("I'm in the classroom."));
});

test('合并提问一次完成多目标，重复提问回答信息但不增加首次成果', async () => {
  const curriculum = await adapter();
  const state = curriculum.actionFor(understood('answer', ['draw']), curriculum.initialState()).next;
  const first = curriculum.actionFor(understood('question', ['ask-location']), state);
  const repeated = curriculum.actionFor(understood('question', ['ask-location']), first.next);
  assert.equal(repeated.informationComplete, false);
  assert.equal(repeated.next.completedGoals.length, 2);
  assert.equal(curriculum.fixedResponse(repeated.action), "I'm in the classroom.");
  const combined = curriculum.actionFor(understood('question', ['ask-action', 'ask-location']), state);
  assert.equal(combined.next.status, 'completed');
  assert.deepEqual(new Set(combined.next.completedGoals), new Set(['draw', 'ask-location', 'ask-action']));
  assert.match(curriculum.fixedResponse(combined.action), /classroom.*reading/u);
});

test('角色自述、跨任务目标、重复编号及否定未知不推进', async () => {
  const curriculum = await adapter();
  const state = curriculum.actionFor(understood('answer', ['draw']), curriculum.initialState()).next;
  const selfStatement=verifyOralEvidence({intent:'answer',clarifyGoalId:null,goalEvidence:[{goalId:'ask-location',evidenceText:'I am in the classroom.',speechAct:'description',targetExpression:true}]},
    {text:'I am in the classroom.',context:curriculum.context(state)});
  for (const input of [selfStatement, understood('question', ['draw']), understood('question', ['ask-location', 'ask-location']), understood('uncertain', [])]) {
    const result = curriculum.actionFor(input, state);
    assert.equal(result.informationComplete, false);
    assert.deepEqual(result.next.completedGoals, ['draw']);
  }
});

test('学生视图不暴露未询问的伙伴事实或英语示范', async () => {
  const curriculum = await adapter();
  const state = curriculum.actionFor(understood('answer', ['draw']), curriculum.initialState()).next;
  const view = JSON.stringify(curriculum.view(state));
  assert.doesNotMatch(view, /I'm in the classroom|I'm reading|Where are you|What are you doing/u);
  assert.equal(curriculum.view(state).pendingGoals.length, 2);
  assert.equal(curriculum.helpText('example', state, 'ask-action'), 'What are you doing?');
  assert.equal(curriculum.helpText('example', state, 'draw'), null);
});

test('跳过按目标记录，缺目标不能伪称任务全部完成', async () => {
  const curriculum = await adapter();
  let state = curriculum.initialState();
  while (state.step !== 'done') state = curriculum.skip(state).next;
  assert.equal(state.endReason, 'skipped');
  assert.equal(state.completedGoals.length, 0);
  assert.equal(state.skipped.length, 3);
});

test('配置格式、来源、意图与语言不完整时拒绝注册', async () => {
  const source = await fixture();
  for (const change of [data => { data.published = true; }, data => { data.tasks[0].goals[0].sourceIds = ['missing']; }, data => { data.tasks[1].goals[0].expectedIntent = 'system'; }, data => { data.tasks[1].goals[0].partnerReply = null; }, data => { data.tasks[0].goals[0].id = 'ask-action'; }]) {
    const copy = structuredClone(source);
    change(copy);
    await assert.rejects(adapter(copy), { code: 'INVALID_COURSE' });
  }
});

test('动态候选拒绝给学生英语提问示范和新增要求', async () => {
  const curriculum = await adapter();
  const state = curriculum.actionFor(understood('answer', ['draw']), curriculum.initialState()).next;
  const action = { type: 'oral_continue', baseline: 'Hello!', replyTexts: [], answeredGoalIds: [] };
  const input = { action, current: curriculum.context(state), next: curriculum.context(state) };
  assert.equal(curriculum.checkCandidate('Hello!', input).ok, true);
  assert.equal(curriculum.checkCandidate('Where are you?', input).ok, false);
  assert.equal(curriculum.checkCandidate('Why are you here?', input).ok, false);
});
test('教材提供通用回顾目标，不再硬编码单个搭配的纠正', async () => {
  const { withInvitation } = await import('../fixtures/oral-invite-example.mjs');
  const data = withInvitation(JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8')));
  const curriculum = await adapter(data);
  assert.equal(curriculum.expressionFeedback, undefined);
  assert.ok(curriculum.reviewContext().length > 0);
  assert.ok(curriculum.reviewContext().every(text => typeof text === 'string' && text.length > 0));
});
