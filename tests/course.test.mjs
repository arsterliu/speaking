import test from 'node:test';
import assert from 'node:assert/strict';
import { actionFor, course, fixed, fixedResponse, initialState } from '../server/course.mjs';
import { createEngine, produceResponse } from '../server/engine.mjs';
import { checkCandidate } from '../server/policy.mjs';
import { createProvider } from '../server/providers.mjs';
import { createStore } from '../server/store.mjs';

function recordedState(step, preferences = {}) {
  return {
    ...initialState(), step,
    preferences: { apples: true, bananas: step === 'bananas' ? null : false, ...preferences },
    asked: step === 'choose' ? ['bananas', 'apples'] : step === 'ask' ? ['bananas'] : [],
    helpHistory: [{ id: 'prior-help', kind: 'example', target: 'apples' }],
    unknownCount: 2,
  };
}

function answer(fruit, polarity) {
  return { intent: 'answer', fruit, polarity, targetExpression: true };
}

test('固定结束说明区分证据不足与跳过，不声称任务成功完成', () => {
  assert.equal(fixed.insufficient, '本次任务结束啦。因为有信息跳过，暂时不能判断共同喜好。');
  assert.equal(fixed.skipped, '本次练习结束啦。跳过的内容不会记为完成。');
});

for (const step of ['bananas', 'ask', 'choose']) {
  for (const polarity of [false, true]) {
    test(`${step} 阶段明确改口 apples 为 ${polarity}，保留当前任务与帮助历史`, () => {
      const state = recordedState(step, { apples: !polarity });
      const before = structuredClone(state);
      const decision = actionFor(answer('apples', polarity), state);

      assert.equal(decision.next.preferences.apples, polarity);
      assert.equal(decision.next.preferences.bananas, state.preferences.bananas);
      assert.equal(decision.next.step, step);
      assert.deepEqual(decision.next.asked, state.asked);
      assert.deepEqual(decision.next.helpHistory, state.helpHistory);
      assert.equal(decision.next.unknownCount, 0);
      assert.deepEqual(state, before);
      assert.deepEqual(decision.action, { type: 'correction', fruit: 'apples', polarity, step });
      assert.equal(decision.evidenceTarget, 'apples');
      assert.equal(decision.informationComplete, true);
      assert.equal(decision.targetExpression, true);
      const response = fixedResponse(decision.action);
      assert.match(response, /已更新/);
      assert.ok(response.includes(course.instructions[step]));
      assert.ok(Object.values(fixed).includes(response));
      assert.doesNotMatch(response, /Do you like/i);
    });
  }
}

for (const step of ['ask', 'choose']) {
  test(`${step} 阶段也能更正已记录的 bananas，不能代替主动提问`, () => {
    const state = recordedState(step);
    const decision = actionFor(answer('bananas', true), state);
    assert.deepEqual(decision.next.preferences, { apples: true, bananas: true });
    assert.equal(decision.next.step, step);
    assert.deepEqual(decision.next.asked, state.asked);
    assert.equal(decision.evidenceTarget, 'bananas');
    assert.equal(decision.informationComplete, true);
    assert.equal(decision.targetExpression, true);
  });
}

test('苹果步骤抢答未记录的香蕉不能写入偏好或推进', () => {
  const state = initialState();
  const decision = actionFor(answer('bananas', false), state);
  assert.deepEqual(decision.next.preferences, state.preferences);
  assert.equal(decision.next.step, 'apples');
  assert.equal(decision.action.type, 'uncertain');
  assert.equal(decision.informationComplete, false);
  assert.equal(decision.targetExpression, false);
});

for (const step of ['bananas', 'ask', 'choose']) {
  test(`${step} 阶段不能把跳过或未知的苹果偏好伪装成改口`, () => {
    const state = recordedState(step, { apples: null });
    const decision = actionFor(answer('apples', false), state);
    assert.deepEqual(decision.next.preferences, state.preferences);
    assert.equal(decision.next.step, step);
    assert.equal(decision.action.type, 'uncertain');
    assert.equal(decision.informationComplete, false);
  });
}

test('不确定、求助、停止、安全及范围外意图优先于偏好更正', () => {
  for (const intent of ['uncertain', 'help', 'stop', 'safety', 'out_of_scope']) {
    const state = recordedState('ask');
    const decision = actionFor({ ...answer('apples', false), intent }, state);
    assert.deepEqual(decision.next.preferences, state.preferences);
    assert.equal(decision.next.step, 'ask');
    assert.equal(decision.action.type, intent);
    assert.equal(decision.informationComplete, false);
  }
});

test('缺失或非布尔极性、未知水果不能更正已记录偏好', () => {
  const inputs = [
    ...[null, undefined, 'false', 0].map(polarity => answer('apples', polarity)),
    ...[null, 'mango', '__proto__', 'constructor'].map(fruit => answer(fruit, false)),
  ];
  for (const understanding of inputs) {
    const state = recordedState('ask');
    const decision = actionFor(understanding, state);
    assert.deepEqual(decision.next.preferences, state.preferences);
    assert.equal(decision.next.step, 'ask');
    assert.equal(decision.action.type, 'uncertain');
    assert.equal(decision.informationComplete, false);
  }
});

test('重复旧偏好不声称已更正，也不完成当前提问目标', () => {
  const state = recordedState('ask');
  const decision = actionFor(answer('apples', true), state);
  assert.deepEqual(decision.next.preferences, state.preferences);
  assert.equal(decision.next.step, 'ask');
  assert.deepEqual(decision.next.asked, state.asked);
  assert.equal(decision.action.type, 'uncertain');
  assert.equal(decision.informationComplete, false);
});

test('改口可以完成原水果信息修正，但不能凭空补出完整句式证据', () => {
  const state = recordedState('ask');
  const decision = actionFor({ ...answer('apples', false), targetExpression: false }, state);
  assert.equal(decision.next.preferences.apples, false);
  assert.equal(decision.evidenceTarget, 'apples');
  assert.equal(decision.informationComplete, true);
  assert.equal(decision.targetExpression, false);
  assert.equal(decision.next.step, 'ask');
  assert.deepEqual(decision.next.asked, state.asked);
});

test('已结束的任务不能通过改口修改偏好或恢复任务', () => {
  const state = recordedState('done');
  const decision = actionFor(answer('apples', false), state);
  assert.deepEqual(decision.next.preferences, state.preferences);
  assert.equal(decision.next.step, 'done');
  assert.equal(decision.informationComplete, false);
});

test('回答当前尚未记录的目标仍正常推进，短答仍与句式证据分开', () => {
  const apples = actionFor({ ...answer('apples', false), targetExpression: false }, initialState());
  assert.equal(apples.next.step, 'bananas');
  assert.equal(apples.next.preferences.apples, false);
  assert.equal(apples.informationComplete, true);
  assert.equal(apples.targetExpression, false);
  const bananas = actionFor(answer('bananas', true), apples.next);
  assert.equal(bananas.next.step, 'ask');
  assert.equal(bananas.informationComplete, true);
  assert.equal(bananas.targetExpression, true);
});

test('更正动作只返回固定回应，不需要扩大动态候选规则', async () => {
  const state = recordedState('ask');
  const decision = actionFor(answer('apples', false), state);
  const provider = {
    generate: async () => assert.fail('偏好更正不能调用动态生成'),
    check: async () => assert.fail('偏好更正不能调用动态语义检查'),
  };
  const response = await produceResponse(provider, "Actually, I don't like apples.", decision, state);
  assert.equal(decision.action.type, 'correction');
  assert.deepEqual(response, { text: fixedResponse(decision.action), source: 'fixed', fallbackReason: null });
  assert.deepEqual(checkCandidate('Okay! Do you like bananas?', { action: decision.action }), { ok: false, reason: 'fixed_only_action' });
});

for (const polarity of [false, true]) {
  test(`最终选择读取更正后的 apples:${polarity}，不沿用旧偏好`, async () => {
    const store = createStore();
    const provider = createProvider({ mode: 'demo' });
    provider.understand = async () => answer('apples', polarity);
    const engine = createEngine({ store, providerFactory: () => provider });
    const session = await engine.createSession('course-test', { provider: 'demo', mode: 'dynamic' });
    const state = { ...store.get(session.id), ...recordedState('choose', { apples: !polarity }) };
    store.set(state);
    const correction = await engine.submit('course-test', session.id, {
      requestId: 'correction', revision: 0, text: polarity ? 'Actually, I like apples.' : "Actually, I don't like apples.",
    });
    assert.equal(correction.step, 'choose');
    assert.equal(correction.response.source, 'fixed');
    assert.equal(correction.attempts.at(-1).target, 'apples');
    assert.equal(correction.attempts.at(-1).unprompted, false);
    assert.deepEqual(correction.attempts.at(-1).helpIds, ['prior-help']);
    assert.deepEqual(correction.asked, state.asked);

    const obsolete = await engine.decide('course-test', session.id, {
      requestId: 'obsolete-choice', revision: correction.revision, choice: polarity ? 'none' : 'apples',
    });
    assert.equal(obsolete.status, 'active');
    assert.equal(obsolete.decision.supported, false);
    const updated = await engine.decide('course-test', session.id, {
      requestId: 'updated-choice', revision: obsolete.revision, choice: polarity ? 'apples' : 'none',
    });
    assert.equal(updated.status, 'completed');
    assert.equal(updated.decision.supported, true);
    assert.equal(updated.preferences.apples, polarity);
  });
}
