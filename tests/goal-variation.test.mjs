import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createEngine} from '../server/engine.mjs';
import {createProvider} from '../server/providers.mjs';
import {createStore} from '../server/store.mjs';
import {completionEvidence} from '../server/practice-results.mjs';
import {goalVariation, withGoalVariation} from '../server/goal-variation.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';
import {visitingDrinks} from './helpers/visiting-drinks.mjs';

const goalId = 'drinks-2', variantId = 'drink-choice-v1';

test('只在同角色、同来源、同目标的招待对话提供变式，不能通过伪造变式编号或任务编号切换', () => {
  const root = createOralCourse(visitingDrinks()), guest = root.forRole('guest');
  assert.equal(goalVariation(guest, goalId).id, variantId);
  for (const role of [root, root.forRole('host'), root.forRole('mum'), createOralCourse(visitingScene()).forRole('guest')]) {
    assert.equal(goalVariation(role, goalId), null);
    assert.throws(() => withGoalVariation(role, goalId, variantId), {code:'REHEARSAL_UNAVAILABLE'});
  }
  assert.equal(goalVariation(guest, 'drinks-4'), null);
  assert.throws(() => withGoalVariation(guest, goalId, 'incorrect'), {code:'REHEARSAL_UNAVAILABLE'});
  for (const revise of [
    lines => { lines[1].goal.meaningZh = '礼貌拒绝招待。'; },
    lines => { lines[1].goal.meaningZh = '礼貌接受饮料并感谢妈妈。'; },
    lines => { lines[2].text = 'Milk or tea?'; },
    lines => { lines[2].addresseeRoleId = 'mum'; },
    lines => { lines[2].sourceIds = ['unrelated']; }
  ]) {
    const scene = visitingDrinks();
    scene.sources.push({id:'unrelated'});
    revise(scene.turns.filter(t => t.stageId === 'drinks'));
    assert.equal(goalVariation(createOralCourse(scene).forRole('guest'), goalId), null);
  }
});

test('变式只借用主人提问，保留原目标、角色和课程版本，不修改原课程或泄漏后续情节', () => {
  const guest = createOralCourse(visitingDrinks()).forRole('guest');
  const original = structuredClone(guest.definition);
  const practice = withGoalVariation(guest, goalId, variantId);
  assert.deepEqual(guest.definition, original);
  assert.equal(guest.helpText('example', {step:goalId}), 'Oh, yes, please. Thanks.');
  assert.equal(practice.course.version, guest.course.version);
  assert.deepEqual(practice.course.steps, [goalId]);
  assert.equal(practice.initialDialogueTurns[0].turnId, 'drinks-3');
  assert.equal(practice.initialDialogue.speakerRoleId, 'host');
  assert.equal(practice.initialDialogue.addresseeRoleId, 'guest');
  const state = practice.initialState(), context = practice.context(state);
  assert.equal(context.learnerDialogue.speakerRoleId, 'guest');
  assert.deepEqual(context.goalIds, [goalId]);
  assert.match(context.goals[0].meaningZh, /礼貌接受饮料并感谢Aiwen/);
  assert.ok(!context.contextZh.includes('称赞'));
  assert.equal(practice.helpText('example', state), 'A cup of tea, please. Thanks.');
  assert.equal(practice.helpText('example', state, 'drinks-4'), null);
  const answer = (evidence, transcript) => practice.actionFor({intent:'answer', targetExpression:true, goalIds:[goalId],
    goalEvidence:[{goalId, meaningComplete:true, rolesConsistent:true, ...evidence}]}, state, transcript);
  for (const evidence of [
    {}, {evidenceText:'Oh, yes, please. Thanks.'}, {evidenceText:'Water, or tea?'},
    {evidenceText:'Tea, please.'}, {evidenceText:'Water and tea, thank you.'},
    {evidenceText:"I don't want tea, thanks."}, {evidenceText:'No water, thank you.'},
    {evidenceText:'Thank you for the tea.',rolesConsistent:false}, {evidenceText:'Tea.',meaningComplete:false}
  ]) {
    const decision = answer(evidence);
    assert.equal(decision.informationComplete, false);
    assert.equal(decision.next.step, goalId);
  }
  assert.equal(answer({evidenceText:'tea, thanks'}, 'I do not want tea, thanks.').informationComplete, false);
  assert.equal(answer({evidenceText:'water, thanks'}, 'Tea and water, thanks.').informationComplete, false);
  assert.equal(answer({evidenceText:'water, thanks'}, 'Tea. I mean water, thanks!').informationComplete, true);
  assert.equal(answer({evidenceText:'May I have tea?'}, 'May I have tea? Thank you!').informationComplete, true);
  assert.equal(answer({evidenceText:'I would love some water, thank you so much!'}).informationComplete, true);
});

test('只对当前可辨认的半句开放按需提醒，技术失败后不能沿用旧提示', async () => {
  const guest = createOralCourse(visitingDrinks()).forRole('guest');
  const store = createStore();
  let transcript;
  const engine = createEngine({store, courses:{get:() => withGoalVariation(guest, goalId, variantId)},
    providerFactory:() => ({...createProvider({mode:'demo'}), transcribe:async () => {
      if (!transcript) throw Object.assign(new Error(), {code:'ASR_UNCERTAIN'});
      return {text:transcript};
    }})});
  let view = await engine.createSession('student', {courseId:guest.course.id,roleId:'guest'});
  const request = () => ({requestId:crypto.randomUUID(),revision:view.revision});
  const say = async text => {
    transcript = text;
    view = await engine.submit('student', view.id, {...request(),audio:syntheticAudio});
  };
  const hint = target => engine.help('student', view.id, {...request(),kind:'focus',target});
  await assert.rejects(hint(), {code:'INVALID_HELP'});
  for (const [text, cue] of [['Tea, please.',/已经选好饮料/],['Thank you.',/已经道谢/],['Water or tea?',/提到了两种/]]) {
    await say(text);
    assert.equal(view.canFocusHint, true);
    assert.doesNotMatch(view.response.text, cue);
    await assert.rejects(hint('drinks-4'), {code:'INVALID_HELP'});
    view = await hint();
    assert.match(view.response.text, cue);
    assert.equal(view.conversation.at(-2).text, '查看帮助：看看还差什么');
    assert.equal(view.step, goalId);
    assert.deepEqual(view.completedGoals, []);
  }
  for (const text of [null, 'No tea, thanks.', 'I like cats.']) {
    await say(text);
    assert.equal(view.canFocusHint, undefined);
    await assert.rejects(hint(), {code:'INVALID_HELP'});
  }
  await say("I'd like some tea, thank you.");
  assert.equal(view.status, 'completed');
  assert.equal(view.canFocusHint, undefined);
  assert.equal(completionEvidence(store.get(view.id), [{id:goalId}])[0].result, 'assisted');
});

for (const helped of [false, true]) test(`变式单独计入${helped ? '提示后' : '独立'}口语证据，原回答不足以完成新选择`, async () => {
  const original = createOralCourse(visitingDrinks()).forRole('guest');
  const store = createStore();
  const responses = ['Oh, yes, please. Thanks.', 'Tea, please.', helped ? 'A cup of tea, please. Thanks.' : 'I would love some water, thank you so much!'];
  // Rebuild the adapter on every operation as the institution API does.
  const engine = () => createEngine({store, courses:{get:() => withGoalVariation(original, goalId, variantId)},
    providerFactory:() => ({...createProvider({mode:'demo'}), transcribe:async () => ({text:responses.shift()})})});
  let view = await engine().createSession('student', {courseId:original.course.id,roleId:'guest'});
  const request = () => ({requestId:crypto.randomUUID(), revision:view.revision});
  assert.equal(view.response.text, 'Water or tea?');
  for (let i = 0; i < 2; i++) {
    view = await engine().submit('student', view.id, {...request(), audio:syntheticAudio});
    assert.equal(view.step, goalId);
    assert.deepEqual(view.completedGoals, []);
    assert.equal(view.response.recovery.kind, 'goal_unconfirmed');
    assert.equal(view.canFocusHint, true);
    assert.equal(view.helpHistory.length, 0);
  }
  if (helped) {
    view = await engine().help('student', view.id, {...request(), kind:'example'});
    assert.equal(view.response.text, responses[0]);
  }
  view = await engine().submit('student', view.id, {...request(), audio:syntheticAudio});
  assert.equal(view.status, 'completed');
  assert.deepEqual(view.completedGoals, [goalId]);
  assert.equal(view.response.dialogue.speakerRoleId, 'platform');
  const result = completionEvidence(store.get(view.id), [{id:goalId}])[0];
  assert.equal(result.result, helped ? 'assisted' : 'independent');
  assert.equal(result.evidence.length, 1);
});
