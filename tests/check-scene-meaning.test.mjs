import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkSceneMeaning,checkSceneFollowUps} from '../scripts/check-scene-meaning.mjs';
import {createProvider} from '../server/providers.mjs';
import {verifyOralEvidence} from '../server/oral-model-contract.mjs';

test('默认只展示八条虚构对话，不能通过命令行追加材料', () => {
  const script = fileURLToPath(new URL('../scripts/check-scene-meaning.mjs',import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script,...args], {encoding:'utf8',env:{},windowsHide:true});
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /未调用服务/);
  assert.equal(preview.stdout.match(/预期通过/g).length, 4);
  assert.equal(preview.stdout.match(/预期不通过/g).length, 4);
  const follow = run('--follow-ups');
  assert.equal(follow.status,0);
  assert.match(follow.stdout,/未调用服务/);
  assert.equal(follow.stdout.match(/预期追问/g).length,2);
  assert.equal(run('--follow-ups','--live','private-value').status,2);
  const invalid = run('--live','--text','private-value');
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /用法/);
  assert.doesNotMatch(invalid.stderr + invalid.stdout, /private-value/);
});

test('双轮核对只沿用双方确认的实际追问，复读和补答分别从同一条记录开始', async () => {
  let calls = 0;
  const responses = [];
  const provider = {
    async understandOralTask({context}) {
      calls++;
      assert.ok(!JSON.stringify(context).includes('"expected"'));
      return {intent:'answer',goalIds:[]};
    },
    async verifyOralUnderstanding({text,context}) {
      calls++;
      const [goal] = context.goals;
      if (!context.followUp) return {intent:'uncertain',goalIds:[],followUp:{goalId:goal.id,
        missingPointId:goal.requiredPoints[1].id,cue:goal.id === 'tour' ? 'reason' : 'advice'}};
      responses.push(context.followUp);
      const done = text !== context.followUp.previousText;
      return {intent:'answer',goalIds:done ? [goal.id] : [],usesFollowUp:done};
    }
  };
  const rows = await checkSceneFollowUps(provider);
  assert.equal(calls,12);
  assert.deepEqual(rows.map(r=>r.status),['matched','matched']);
  assert.deepEqual(responses[0],responses[1]);
  assert.deepEqual(responses[2],responses[3]);
  assert.notEqual(responses[0].question,responses[2].question);
  assert.doesNotMatch(JSON.stringify(rows),/signature\.|print room|pointers/iu);
  const missed = await checkSceneFollowUps({...provider,async verifyOralUnderstanding(){
    return {intent:'uncertain',goalIds:[]};
  }});
  assert.ok(missed.every(r=>r.status==='mismatch' && r.completed===null));
  const stopped = await checkSceneFollowUps({async understandOralTask(){throw Error('private-value');}});
  assert.deepEqual(stopped.map(r=>r.status),['technical_failure']);
  assert.doesNotMatch(JSON.stringify(stopped),/private-value/);
});

test('虚构美术馆双判只发送当前场景和本轮原话，模拟复核放行否定时仍由证据检查拦截', async () => {
  const quotes = [
    ["I'm a big fan of these bronze birds", 'How about you'], null,
    ['Can we photograph', 'it'], null,
    ["I can't make out the signature", 'Any pointers'], null,
    ['Why not visit the print room first', "It's quieter there"],
    ["Let's not visit the print room first", "It's crowded there"],
  ];
  const calls = [];
  const provider = createProvider({mode:'live',
    config:{textBaseUrl:'https://fixture.invalid',textKey:'synthetic',maxCalls:16,timeoutMs:5000},
    fetchImpl:async (_,options) => {
      const data = JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      const fragments = quotes[Math.floor(calls.length/2)];
      calls.push(data);
      const [goal] = data.context.goals;
      const intent = goal.expectedIntent;
      const result = data.learnerText === undefined
        ? {intent, goalIds:fragments ? [goal.id] : [], targetExpression:false, clarifyGoalId:null}
        : {intent, goalEvidence:fragments ? [{goalId:goal.id, evidenceText:data.learnerText,
          speechAct:goal.completionCheck?.speechAct ?? 'question', targetExpression:false,
          meaningComplete:true, rolesConsistent:true, conceptEvidence:goal.requiredPoints.map(({id},i)=>
            ({conceptId:id, evidenceText:fragments[i]}))}] : [], clarifyGoalId:null};
      return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
    }});
  const rows = await checkSceneMeaning(provider);
  assert.equal(calls.length,16);
  assert.deepEqual(rows.map(r=>r.final), [true,false,true,false,true,false,true,false]);
  assert.ok(rows.every(r=>r.status==='matched'));
  assert.equal(rows.at(-1).initial, true);
  assert.equal(rows.at(-1).reason, 'negated');
  assert.equal(calls[4].text, calls[6].text);
  assert.notDeepEqual(calls[4].context.recentDialogue, calls[6].context.recentDialogue);
  for (const data of calls) {
    assert.doesNotMatch(JSON.stringify(data), /"expected"|"lines"|"number"|synthetic/);
    const {dialogue, learnerDialogue, recentDialogue, rolePlan, goals} = data.context;
    assert.equal(learnerDialogue.speakerRoleId,rolePlan.learnerRoleId);
    assert.equal(learnerDialogue.addresseeRoleId,dialogue.speakerRoleId);
    assert.equal(dialogue.addresseeRoleId,rolePlan.learnerRoleId);
    assert.deepEqual(recentDialogue[0].dialogue,dialogue);
    assert.equal(goals[0].requiredPoints.length,2);
  }
});

test('同一句代词问句可使用本轮代词作证，评测能区分漏引、补写、重复引用和角色语义未确认', async () => {
  const text = 'Can we photograph it?';
  for (const [phrases, issue] of [
    [['Can we photograph','it'], null],
    [['Can we photograph'], 'no_citation'],
    [['Can we photograph','the marble bust'], 'outside_quote'],
    [[text,text], 'reused_citation'],
  ]) {
    const rows = await checkSceneMeaning({
      async understandOralTask({context}) { return {intent:'question',goalIds:context.goalIds}; },
      async verifyOralUnderstanding(input) {
        const {context} = input;
        const [goal] = context.goals;
        if (goal.id !== 'photography') return {intent:'uncertain',goalIds:[]};
        assert.equal(input.text,text);
        const evidence = {goalId:goal.id, evidenceText:text, speechAct:'question',targetExpression:true,
          meaningComplete:!context.recentDialogue[0].text.includes('wooden mask'),rolesConsistent:true,
          conceptEvidence:phrases.map((evidenceText,i)=>({conceptId:goal.requiredPoints[i].id,evidenceText}))};
        return verifyOralEvidence({intent:'question',goalEvidence:[evidence]},input);
      }
    });
    assert.equal(rows[2].final, !issue);
    assert.equal(rows[2].issue ?? null, issue);
    if (issue) assert.equal(rows[2].point, issue === 'reused_citation' ? '询问能否拍照' : '大理石半身像');
    assert.equal(rows[3].reason,'unconfirmed_meaning');
    assert.doesNotMatch(JSON.stringify(rows),/photograph|marble bust/u);
  }
});

test('语义不符继续下一例，技术失败立即停止，不重试也不回显异常内容', async () => {
  let calls = 0;
  const provider = {
    async understandOralTask() { calls++; return {intent:'answer',goalIds:[]}; },
    async verifyOralUnderstanding() {
      if (++calls === 4) throw new Error('synthetic-secret');
      return {intent:'uncertain',goalIds:[]};
    },
  };
  const rows = await checkSceneMeaning(provider);
  assert.equal(calls,4);
  assert.deepEqual(rows.map(r=>r.status), ['mismatch','technical_failure']);
  assert.equal(rows[1].final,null);
  assert.doesNotMatch(JSON.stringify(rows), /synthetic-secret/);
  const initial = await checkSceneMeaning({async understandOralTask() { throw new Error(); }});
  assert.equal(initial.length,1);
  assert.equal(initial[0].reason,'初判服务失败');
});
