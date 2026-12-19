import test from 'node:test';
import assert from 'node:assert/strict';
import {checkScenePractice} from '../scripts/check-scene-practice.mjs';
import {visitingDrinks} from './helpers/visiting-drinks.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createProvider} from '../server/providers.mjs';
import {practiceSessionView} from '../server/practice-session-view.mjs';
import {validateProposal} from '../server/authoring-contract.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';

const check = scene => checkScenePractice([{id:'draft',revision:1,activities:[{id:'visit',package:scene}]}]);

test('制作和发布共用课堂校验，能拦截 demo 接受的否定示范，缺少同义引文只提示',async()=>{
  const proposal=syntheticProposal(),scene=visitingScene();
  proposal.activities[0].package=scene;
  proposal.samples=scene.roles.map(r=>({...proposal.samples[0],roleId:r.id}));
  const turn=scene.turns[0];
  turn.text="Let's not open the door.";
  scene.outputVocabulary.push('let','s','not','open','the','door');
  turn.goal.completionCheck={speechAct:'proposal',concepts:[{id:'open',terms:['open the door']}]};
  const failed=await check(scene);
  assert.deepEqual(failed.failures.map(f=>[f.roleId,f.turnId,f.reason]),[['host',turn.id,'negated']]);
  assert.equal(failed.totals.passed,scene.turns.length-1);
  for(const generated of [true,false])
    assert.throws(()=>validateProposal(proposal,scene.sources,{generated}),e=>
      e.code==='AUTHORING_INVALID' && e.validationIssues[0].path==='activities.0.package.turns.0.text' &&
      e.validationIssues[0].reason==='negated');
  turn.text="Let's open the door.";
  turn.goal.completionCheck.concepts[0].terms=['open this door'];
  assert.doesNotThrow(()=>validateProposal(proposal,scene.sources));
  const ok=await check(scene);
  assert.deepEqual(ok.failures,[]);
  assert.deepEqual(ok.evidenceWarnings.map(w=>w.issue),['no_citation']);
});

test('逐角色回放能找出未通过的示范，跳过后继续核对后续目标，课稿保持不变', async () => {
  const scene = visitingDrinks();
  const {totals, failures} = await check(scene);
  assert.deepEqual(failures, []);
  assert.equal(totals.variations, 1);
  assert.equal(totals.replayed, 1);
  assert.equal(totals.replayRejected, 1);
  assert.equal(totals.splitChecks, 0);
  assert.equal(totals.rolesPassed, totals.roles);
  assert.equal(totals.passed, totals.turns);
  const first = scene.turns[0];
  first.goal.expectedIntent = 'question';
  const before = structuredClone(scene);
  const report = await check(scene);
  assert.equal(report.totals.rolesPassed, totals.roles-1);
  assert.equal(report.totals.passed, totals.turns-1);
  assert.deepEqual(report.failures.map(row=>row.turnId), [first.id]);
  assert.deepEqual(scene, before);
});

test('练习稿核对真实分句、追问和补答，并将原句及其他说法逐一带入新情境', async () => {
  const scene = visitingScene();
  const turn = scene.turns.find(t => t.id === 'arrival-2');
  turn.goal.practice = arrivalPractice();
  const before = structuredClone(scene);
  const {totals,failures,exchanges} = await check(scene);
  assert.deepEqual(failures, []);
  assert.deepEqual(exchanges.map(x => [x.turnId,x.missingPointId,x.cue]), [
    [turn.id,'compliment','place'],[turn.id,'compliment','opinion']
  ]);
  assert.equal(totals.splitChecks, 2);
  assert.equal(totals.followUps, 2);
  assert.equal(totals.followUpsPassed, 2);
  assert.equal(totals.replayed, 2);
  assert.equal(totals.replayRejected, 2);
  assert.ok(!JSON.stringify(exchanges).includes(turn.text));
  assert.deepEqual(scene, before);
  turn.goal.practice.points[1].labelZh = '表达另一个想法';
  const skipped = await check(scene);
  assert.equal(skipped.exchanges[0].cue, null);
  assert.equal(skipped.totals.followUpsPassed, 1);
  assert.equal(skipped.totals.splitChecks, 2);
});

test('复查与练习共用短句判断，只给客户端重复提示的类型，不提前给出内容', async () => {
  const scene = visitingDrinks(), first = scene.turns[0];
  first.goal.help = {starter:first.text.toUpperCase(), keyword:'welcome come on in please'};
  const report = await check(scene);
  assert.deepEqual(report.fullHints.filter(row=>row.turnId===first.id).map(row=>row.kind), ['keyword','starter']);
  const course = createOralCourse(scene);
  const engine = createEngine({store:createStore(),courses:{get:()=>course},providerFactory:()=>createProvider({mode:'demo'})});
  const view = await engine.createSession('student',{courseId:scene.id,roleId:first.speakerRoleId});
  const active = practiceSessionView(view, {}, scene);
  assert.deepEqual(active.redundantHints, ['keyword','starter']);
  assert.equal(JSON.stringify(active).includes(first.text),false);
  const next = await engine.submit('student',view.id,{requestId:crypto.randomUUID(),revision:view.revision,text:first.text});
  assert.equal(practiceSessionView(next, {}, scene).redundantHints,undefined);
});
