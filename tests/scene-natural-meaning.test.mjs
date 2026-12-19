import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyOralEvidence} from '../server/oral-model-contract.mjs';
import {finalExpression} from '../server/language-review.mjs';
import {createProvider, loadConfig} from '../server/providers.mjs';

const point = (id, ...terms) => ({id, terms});
const citations = entries => Object.entries(entries).map(([conceptId, evidenceText]) => ({conceptId, evidenceText}));
const goal = {id:'follow', expectedIntent:'question', meaningZh:'回应对方轻松进门，并追问这位朋友是否也在家帮忙。',
  requiredPoints:[point('reaction','that made things easier'), point('follow-up','does he help at home')]};
const context = {sceneMode:true, taskType:'information_gap', goalIds:[goal.id], goals:[goal],
  learnerDialogue:{speakerRoleId:'a', addresseeRoleId:'b'},
  recentDialogue:[{role:'assistant', text:'He held the door for me. It was easy to get in.', dialogue:{speakerRoleId:'b', addresseeRoleId:'a'}}]};

// Inject review evidence to test the contract, not the model's accuracy.
function review(text, patch={}, current={id:'react', expectedIntent:'answer'}) {
  const evidence = {goalId:current.id, evidenceText:text, speechAct:'description', targetExpression:false,
    meaningComplete:true, rolesConsistent:true, ...patch};
  return verifyOralEvidence({intent:'answer', clarifyGoalId:null, goalEvidence:[evidence]},
    {text, context:{sceneMode:true, goals:[current]}});
}

test('跨句示范保留背景和全部要点，否定背景不否定动作，确认后可提出请求', () => {
  const cases = [
    ["Not yet. Let's wait until they're cooked. Then we can enjoy the hot pot.", ["wait until they're cooked","enjoy the hot pot"]],
    ["We do not know yet. Let's read the story and check our guesses.", ['read the story','check our guesses']],
    ['Classes and textbooks are not enough. You can read English story books or something you like for 20 to 30 minutes every day.',
      ['read English story books','something you like','20 to 30 minutes every day']],
    ["Everyone gets better at their own pace. There's no need to compare yourself to others. You can study together and help each other.",
      ['everyone gets better at their own pace','no need to compare yourself to others','study together and help each other']],
    ['That is right. We are excited to have you! Please bring your poem.', ['that is right','excited to have you','bring your poem'],'request'],
  ];
  for (const [line, terms, speechAct='proposal'] of cases) {
    const concepts = terms.map((term,i)=>point(String(i),term));
    const current = {id:'target',expectedIntent:'answer',completionCheck:{speechAct,concepts}};
    const check = text => review(text,{speechAct},current).goalIds;
    assert.deepEqual(check(line),['target'],line);
    assert.deepEqual(check(line.replace(/[.!]/gu,'')),['target'],line);
    assert.deepEqual(check(line.replace(new RegExp(terms.at(-1),'iu'),'something else')),[],line);
    assert.deepEqual(check(line+' But do not do that.'),[],line);
  }
});

test('不能跳过否定动作、转述请求或改口撤回', () => {
  const check=(text,speechAct,term,quote=text)=>review(text,{speechAct,evidenceText:quote},{
    id:'target',expectedIntent:'answer',completionCheck:{speechAct,concepts:[point('action',term)]}
  }).goalIds;
  for (const text of ["Not yet. Let's not read the story.", "We do not know yet let's never read the story",
    "There's no need to read the story. You can take a break.", "We should not read the story. Let's go home.",
    "We do not know yet. Let's read the story. Actually, let's go home."])
    assert.deepEqual(check(text,'proposal','read the story'),[],text);
  for (const text of ['She is asking you to bring your poem.', 'That is right. She said please bring your poem.',
    'He is saying, “Please bring your poem.”', 'That is right! Please do not bring your poem.',
    'That is right. Bring your poem. Please sit down.'])
    assert.deepEqual(check(text,'request','bring your poem'),[],text);
});

test('语气副词保留完整原话，真正改口后不再认可被撤回的前半句，课后回顾与判定一致', () => {
  for (const text of ['I actually love it.', 'I love it, actually.', 'Actually, I love it.',
    'We can actually do that.', 'I love it. I mean it.', 'I like it. I meant it!', 'That is what I meant to say.']) {
    assert.deepEqual(review(text).goalIds, ['react'], text);
    assert.equal(finalExpression(text), text);
  }
  for (const text of ['I love it. Actually, I hate it.', 'I love it actually I hate it', 'I love it I mean I hate it.',
    'I love it. Sorry, I meant I hate it.', 'I love it, I meant I hate it.']) {
    assert.deepEqual(review(text,{evidenceText:'I love it'}).goalIds, []);
    assert.deepEqual(review(text,{evidenceText:'I hate it'}).goalIds, ['react']);
    assert.doesNotMatch(finalExpression(text), /love/iu);
  }
});

test('建议里的否定分清行动、理由和对比项，改口换行动后不能截用先前建议', () => {
  const concepts = [point('suggest','clear the table'), point('reason','dirty plates')];
  const current = {id:'tidy', expectedIntent:'answer', completionCheck:{speechAct:'proposal',concepts}};
  const check = (text, evidenceText=text) => review(text,{speechAct:'proposal',evidenceText},current);
  for (const text of [
    "There are dirty plates, so why don't we clear the table?",
    "Let's clear the table because we can't eat with these dirty plates.",
    "Let's clear the table, not the desk, because there are dirty plates.",
    "There are dirty plates. Actually, let's clear the table.",
    "There are dirty plates. Actually, could we clear the table?",
    "Since we can't eat with these dirty plates, why not clear the table?",
  ]) assert.deepEqual(check(text).goalIds, ['tidy'], text);
  for (const text of [
    "Let's not clear the table because we can't eat with these dirty plates.",
    "Why don't we just not clear the table? There are dirty plates.",
    "Let's clear the table because we can't eat with these dirty plates, but actually don't clear it.",
    "Since there are dirty plates let's not clear the table.",
    "Let's go elsewhere because we shouldn't clear the table. There are dirty plates.",
  ]) assert.deepEqual(check(text).goalIds, [], text);
  const contrast = "Let's clear the desk, not the table, because there are dirty plates.";
  assert.deepEqual(check(contrast).goalIds,[]);
  assert.deepEqual(review(contrast,{speechAct:'proposal',conceptEvidence:citations({
    suggest:'clear the desk, not the table', reason:'dirty plates'
  })}, current).goalIds, []);
  const question = 'Could we clear the table? There are dirty plates.';
  assert.deepEqual(check(question + " Actually, let's fold the towels.",question).goalIds,[]);
  const previous = "Let's clear the table because of the dirty plates.";
  for (const correction of ["Sorry, I meant fold the towels.", "Actually, let's fold the towels."])
    assert.deepEqual(check(previous + ' ' + correction, previous).goalIds, []);
});

test('直接命中原有词组可省略引文，主动提交的引文仍逐项核验', () => {
  const text = 'That made things easier. Does he help at home?';
  const check = conceptEvidence => review(text,{speechAct:'question',conceptEvidence},goal);
  assert.deepEqual(check([]).goalIds,['follow']);
  assert.deepEqual(check(citations({reaction:'made things easier'})).goalIds,['follow']);
  for (const [reaction,issue] of [['He opened the door','outside_quote'],['Does he help at home','other_point_term']]) {
    const result = check(citations({reaction}));
    assert.deepEqual(result.goalIds,[]);
    assert.equal(result.rejectedEvidence[0].issue,issue);
  }
  assert.deepEqual(check([...citations({reaction:'made things easier'}), ...citations({reaction:'He opened the door'})]).goalIds,[]);
  assert.deepEqual(check(citations({reaction:text,'follow-up':text})).goalIds,[]);
});

test('英语建议中的 Why not 不等于拒绝，否认提议、错交流行为、漏掉理由仍然不通过', () => {
  const concepts = [point('suggest','clear the table next'), point('reason','dirty plates')];
  const current = {id:'tidy', expectedIntent:'answer', completionCheck:{speechAct:'proposal',concepts}, requiredPoints:concepts};
  const check = (text, patch={}) => review(text,{speechAct:'proposal', ...patch},current);
  for (const opener of ['Why not', 'Why don’t we']) {
    const text = `There are dirty plates on it. ${opener} clear the table next?`;
    assert.deepEqual(check(text).goalIds, ['tidy']);
    assert.deepEqual(check(text,{speechAct:'description'}).goalIds, []);
  }
  assert.deepEqual(check('Why not clear the table next?').goalIds, []);
  for (const negative of ['Do not','Don’t','Never','Why not just not']) {
    const result = check(negative + ' clear the table next. There are dirty plates on it.',
      {evidenceText:'clear the table next. There are dirty plates on it.'});
    assert.equal(result.rejectedEvidence[0]?.reason, 'negated');
  }
});

test('指代与省略可逐点引用，不能抄伙伴原话、补词、调换角色或把一个笼统片段重复当成两个含义', async () => {
  const text = 'That helped you get in. And at home too?';
  const spans = {reaction:'That helped you get in','follow-up':'And at home too?'};
  const evidence = {goalId:goal.id, evidenceText:text, speechAct:'question', targetExpression:false,
    meaningComplete:true, rolesConsistent:true, conceptEvidence:citations(spans)};
  const calls = [];
  const responses = [{intent:'question',goalIds:[goal.id],targetExpression:false,clarifyGoalId:null},
    {intent:'question',goalEvidence:[evidence],clarifyGoalId:null}];
  const provider = createProvider({mode:'live',config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}),fetchImpl:async (_,options)=>{
    calls.push(JSON.parse(options.body).messages);
    return Response.json({choices:[{message:{content:JSON.stringify(responses.shift())}}]});
  }});
  const proposal = await provider.understandOralTask({text,context});
  const result = await provider.verifyOralUnderstanding({text,context,proposal});
  assert.deepEqual(result.goalIds,[goal.id]);
  assert.equal(result.targetExpression,false);
  assert.equal(calls.length,2);
  for (const [system,input] of calls) {
    assert.match(system.content,/single clear antecedent/u);
    assert.match(system.content,/Denying the difficulty/u);
    assert.deepEqual(JSON.parse(input.content).context.recentDialogue,context.recentDialogue);
  }
  assert.match(calls[1][0].content,/Keep pronouns, ellipsis and errors verbatim/u);
  for (const patch of [{rolesConsistent:false},{meaningComplete:false},{speechAct:'description'},
    {conceptEvidence:citations({...spans,reaction:'It was easy to get in'})},
    {conceptEvidence:citations({...spans,'follow-up':'Does he help at home?'})},
    {conceptEvidence:citations({reaction:'That helped you', 'follow-up':'THAT helped you.'})}]) {
    assert.deepEqual(review(text,{...evidence,...patch},goal).goalIds,[]);
  }
});

test('原有完成条件也必须有不同的同义证据，数字不可被改写或吞掉', () => {
  const current = {id:'visit', expectedIntent:'answer', completionCheck:{speechAct:'proposal',
    concepts:[point('action','visit the gallery'),point('time','tomorrow')]}};
  const text = 'Let’s drop by at 4.';
  const check = (evidenceText, action, time) => review(text, {speechAct:'proposal',evidenceText,
    conceptEvidence:citations({action,time})}, current);
  assert.deepEqual(check(text,'drop by','at 4').goalIds,['visit']);
  assert.deepEqual(check(text,'drop by','drop by!').goalIds,[]);
  assert.deepEqual(check(text,'drop by','at 5').goalIds,[]);
  assert.deepEqual(check('Let’s drop by at 5.', 'drop by','at 5').goalIds,[]);
});
