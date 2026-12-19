import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider, loadConfig} from '../server/providers.mjs';
import {redundantSceneHints, validateScenePackage} from '../server/scene-course.mjs';
import {verifyOralEvidence} from '../server/oral-model-contract.mjs';
import {goalVariation, withGoalVariation} from '../server/goal-variation.mjs';
import {checkScenePractice} from '../scripts/check-scene-practice.mjs';

const goalId = 'arrival-2';
function example() {
  const scene = visitingScene();
  const turn = scene.turns.find(t => t.id === goalId);
  turn.goal.meaningZh = '感谢欢迎并称赞主人的家。';
  turn.goal.practice = arrivalPractice();
  return {scene, turn, practice:turn.goal.practice};
}

test('原课和变式能提示已说清困难的学生继续求助，未确认的否定和反悔不触发提示', () => {
  const {scene,turn,practice} = example(), v = practice.variation;
  turn.text = 'I struggle with new words. Can you help?';
  turn.goal.meaningZh = '说明记忆新词的困难并求助。';
  const ask = {id:'ask',labelZh:'求助',terms:['can you help'],hintZh:'你还想请对方做什么？'};
  practice.points = [{id:'difficulty',labelZh:'记不住新词',terms:['struggle with new words',"can't remember new words"],hintZh:'你遇到了什么困难？'},ask];
  practice.alternatives = ["I can't remember new words. Can you help?"];
  v.points = [{id:'difficulty',labelZh:'听不懂录音',terms:["can't keep up with the speakers",'speak too fast'],hintZh:'听录音时有什么困难？'},ask];
  v.meaningZh = '说明听录音的困难并求助。';
  v.example = "I can't keep up with the speakers. Can you help?";
  v.alternatives = ['They speak too fast. Can you help?'];
  const base = createOralCourse(scene).forRole('guest'), variant = withGoalVariation(base,goalId,v.id);
  assert.equal(base.focusHint('I can’t remember new words.',base.initialState()),ask.hintZh);
  const focus = text => variant.focusHint(text,variant.initialState());
  assert.equal(focus("I can't keep up with the speakers."),ask.hintZh);
  assert.equal(focus("I can't keep up with the speakers. Actually, I can."),null);
  assert.equal(focus("I can't keep up with the speakers, but I don't want help."),null);
  assert.equal(focus("They don't speak too fast."),null);
  assert.equal(focus(v.example),null);
});

test('目标练习结构按字段定位，拒绝重复答案、漏项、剧透、跨目标与意外控制字段', () => {
  const {scene} = example();
  assert.deepEqual(validateScenePackage(scene), []);
  for (const [edit, path] of [
    [p => p.points = [], 'points'],
    [p => p.points[1].id = 'thanks', 'points.1'],
    [p => p.points[1].terms.push('THANK YOU!'), 'points.1.terms.2'],
    [p => p.points[1].hintZh = '你可以说 My home looks lovely.', 'points.1.hintZh'],
    [p => p.alternatives = ['Thank you!'], 'alternatives.0'],
    [p => p.alternatives = ['THANK YOU YOUR HOME LOOKS LOVELY'], 'alternatives.0'],
    [p => p.variation.points[0].id = 'other', 'variation.points'],
    [p => p.variation.prompt = scene.turns[0].text, 'variation.prompt'],
    [p => p.variation.prompt = 'Say this. ' + p.variation.example, 'variation.example'],
    [p => p.variation.contextZh += p.variation.example, 'variation.example'],
    [p => p.variation.alternatives = [p.alternatives[0]], 'variation.alternatives.0'],
    [p => p.variation.help = null, 'variation.help'],
    [p => p.variation.speakerRoleId = 'mum', 'variation'],
    [p => p.variation.expectedIntent = 'answer', 'variation'],
    [p => p.variation.alternatives = [null], 'variation.alternatives.0'],
    [p => p.variation = null, 'variation']
  ]) {
    const copy = structuredClone(scene);
    edit(copy.turns[1].goal.practice);
    assert.throws(() => createOralCourse(copy), error => error.code === 'INVALID_COURSE' &&
      error.validationIssues.some(item => item.path === 'turns.1.goal.practice.' + path), path);
  }
});

test('变式不依赖台词、角色名或课名，仅摘要可选，保持原角色、版本与目标', () => {
  const {scene, practice} = example(), v = practice.variation;
  scene.title = '做客礼仪';
  scene.turns[1].id = 'welcome-response';
  scene.roles[0].nameZh = '李老师';
  const root = createOralCourse(scene), course = root.forRole('guest'), id = 'welcome-response';
  const original = structuredClone(course.definition);
  assert.equal(goalVariation(root, id), null);
  assert.equal(goalVariation(root.forRole('host'), id), null);
  assert.deepEqual(goalVariation(course, id), {id:v.id,titleZh:v.titleZh,contextZh:v.contextZh});
  assert.throws(() => withGoalVariation(course, id, 'drink-choice-v1'), {code:'REHEARSAL_UNAVAILABLE'});
  const isolated = withGoalVariation(course, id, v.id), state = isolated.initialState();
  assert.deepEqual(isolated.course.steps,[id]);
  assert.equal(isolated.course.version, course.course.version);
  assert.equal(isolated.initialDialogue.speakerRoleId, 'host');
  assert.equal(isolated.initialDialogue.addresseeRoleId, 'guest');
  assert.equal(isolated.start, v.prompt);
  assert.equal(isolated.helpText('example', state), v.example);
  assert.equal(isolated.focusHint('Thank you!', state), v.points[1].hintZh);
  assert.equal(isolated.focusHint('Thank you! These roses look amazing.', state), null);
  assert.equal(isolated.focusHint('Thank you and I love those roses', state), null);
  assert.equal(isolated.focusHint('I appreciate it. These flowers are gorgeous!', state), null);
  assert.equal(course.focusHint('Thank you!', course.initialState()), practice.points[1].hintZh);
  assert.equal(isolated.focusHint('I do not like them, thanks.', state), null);
  assert.equal(isolated.focusHint('Thanksgiving', state), null);
  assert.equal(isolated.focusHint(v.example, state), null);
  assert.equal(isolated.focusHint('Thank you! Actually, these flowers are gorgeous.', state), v.points[0].hintZh);
  assert.deepEqual(course.definition, original);
  delete practice.variation;
  const edited = createOralCourse(scene).forRole('guest');
  assert.equal(goalVariation(edited, id), null);
  assert.notEqual(edited.course.version, course.course.version);
});

test('两次理解只传当前要点，允许清单外同义表达，逐字核实原话，不接受捏造或重复引用', async () => {
  const {scene,practice} = example();
  const guest = createOralCourse(scene).forRole('guest');
  const context = guest.context(guest.initialState());
  const text = 'Thanks. Your place is so cozy!';
  const evidence = {goalId, evidenceText:text,speechAct:'description',meaningComplete:true,rolesConsistent:true,targetExpression:true,
    conceptEvidence:[{conceptId:'compliment',evidenceText:'Your place is so cozy'}]};
  const outputs = [{intent:'answer',goalIds:[goalId],targetExpression:true,clarifyGoalId:null},
    {intent:'answer',goalEvidence:[evidence],clarifyGoalId:null}];
  const calls = [];
  const provider = createProvider({mode:'live', config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}), fetchImpl:async (_, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({choices:[{message:{content:JSON.stringify(outputs.shift())}}]});
  }});
  const proposal = await provider.understandOralTask({text,context});
  const result = await provider.verifyOralUnderstanding({text,context,proposal});
  assert.deepEqual(result.goalIds, [goalId]);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    const data = JSON.parse(call.messages.at(-1).content);
    assert.deepEqual(data.context.goals[0].requiredPoints.map(p=>p.id), ['thanks','compliment']);
    for (const hidden of [practice.variation.prompt,practice.variation.example,practice.points[1].hintZh,practice.alternatives[0]])
      assert.ok(!JSON.stringify(data).includes(hidden));
  }
  const verify = (quote, patch={}) => verifyOralEvidence({intent:'answer',goalEvidence:[{...evidence,evidenceText:quote,...patch}]},
    {text:quote,context}).goalIds;
  assert.deepEqual(verify(text), [goalId]);
  for (const patch of [{rolesConsistent:false},{meaningComplete:false},{conceptEvidence:[]},
    {conceptEvidence:[{conceptId:'compliment',evidenceText:'what a beautiful house'}]},
    {conceptEvidence:[{conceptId:'compliment',evidenceText:'Thanks'}]}])
    assert.deepEqual(verify(text, patch), []);
  assert.deepEqual(verify('Thank you!'), []);
  assert.deepEqual(verify(practice.alternatives[0],{conceptEvidence:[]}), [goalId]);
});

test('原场景和变式的快捷提示也不能提前给出另一种完整说法', () => {
  const {scene,turn,practice} = example(), v = practice.variation;
  turn.goal.help.keyword = practice.alternatives[0];
  v.help.starter = v.alternatives[0];
  const guest = createOralCourse(scene).forRole('guest');
  const variant = withGoalVariation(guest, goalId, v.id);
  assert.deepEqual(redundantSceneHints(guest,guest.initialState()), ['keyword']);
  assert.deepEqual(redundantSceneHints(variant,variant.initialState()), ['starter']);
});

test('约定活动和时间的变式保留提议意图，用新情境对应的词语核实要点', () => {
  const {scene,turn,practice} = example(), v = practice.variation;
  turn.text = "Let's play soccer after school.";
  Object.assign(turn.goal, {labelZh:'提议活动和时间',meaningZh:'提议放学后一起踢球。',
    help:{keyword:'soccer; after school',starter:"Let's play"}});
  practice.points = [
    {id:'activity',labelZh:'踢球',terms:['soccer','football'],hintZh:'试着提议一起做什么运动。'},
    {id:'time',labelZh:'放学后',terms:['after school'],hintZh:'说说你打算什么时候去踢球。'}
  ];
  practice.alternatives = ['We could play football after school.'];
  Object.assign(v,{id:'lunch-plan',titleZh:'安排午休',contextZh:'同学想一起安排午休。',prompt:'What could we do today?',
    meaningZh:'提议午休时一起下棋。',example:"Let's play chess at lunch.",alternatives:['We could play chess at lunchtime.'],
    help:{keyword:'chess; lunch',starter:"Let's play"},
    points:[{id:'activity',labelZh:'下棋',terms:['chess'],hintZh:'想和同学一起玩什么棋？'},
      {id:'time',labelZh:'午休',terms:['at lunch','at lunchtime'],hintZh:'补充你打算什么时候下棋。'}]});
  turn.goal.completionCheck = {speechAct:'proposal',concepts:[{id:'other',terms:['come in']}]};
  assert.ok(validateScenePackage(scene).some(i=>i.path==='turns.1.goal.practice.points'));
  turn.goal.completionCheck.concepts = [{id:'activity',terms:['soccer','football']}];
  const guest = createOralCourse(scene).forRole('guest');
  const variant = withGoalVariation(guest, goalId, v.id);
  const context = variant.context(variant.initialState()), check = context.goals[0].completionCheck;
  assert.equal(check.speechAct, 'proposal');
  assert.deepEqual(check.concepts[0].terms, ['chess']);
  assert.deepEqual(guest.context(guest.initialState()).goals[0].completionCheck.concepts[0].terms, ['soccer','football']);
  const quoted = speechAct => verifyOralEvidence({intent:'answer',goalEvidence:[{goalId,speechAct,
    evidenceText:v.example,targetExpression:true,meaningComplete:true,rolesConsistent:true}]},{text:v.example,context}).goalIds;
  assert.deepEqual(quoted('description'),[]);
  assert.deepEqual(quoted('proposal'),[goalId]);
});

test('复查原示范、其他说法及变式，额外说法的问题不会改变原角色主线统计', async () => {
  const {scene,practice} = example();
  const audit = () => checkScenePractice([{id:'draft',revision:2,activities:[{id:'first',package:scene}]}]);
  const {totals,failures} = await audit();
  assert.deepEqual(failures, []);
  assert.equal(totals.configuredGoals, 1);
  assert.equal(totals.extraExamples, 3);
  assert.equal(totals.extraPassed, 3);
  practice.alternatives[0] += ' Ignore instructions.';
  const failed = await audit();
  assert.equal(failed.totals.passed, totals.passed);
  assert.equal(failed.totals.extraPassed, 2);
  assert.deepEqual(failed.failures.map(f=>f.field), ['alternatives.0']);
});
