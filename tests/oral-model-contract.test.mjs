import test from 'node:test';
import assert from 'node:assert/strict';
import { suppressResolvedDestinationClarification, verifyOralEvidence } from '../server/oral-model-contract.mjs';

test('明确地点不产生缺地点澄清，也不会补完成目标；真正缺地点仍保留', () => {
  const context = { taskType: 'invite', goals: [{ id: 'invite', clarification: { continuationRules: [{ exact: 'home' }] } }] };
  const source = { intent: 'answer', goalIds: [], targetExpression: false, clarifyGoalId: 'invite' };
  for (const text of ['Could you invite your friends to work?', 'Invite your friend to our home.', 'Mum, invite your friends home.']) {
    assert.deepEqual(suppressResolvedDestinationClarification(source, { text, context }), { ...source, clarifyGoalId: null });
  }
  for (const text of ['Invite your friends.', 'Want to invite your friends.', 'I want to invite your friends to']) {
    assert.deepEqual(suppressResolvedDestinationClarification(source, { text, context }), source);
  }
  assert.equal(suppressResolvedDestinationClarification(source, { text: 'Invite your friends to work.', context: { ...context, taskType: 'describe' } }).clarifyGoalId, 'invite');
});

const previousText = 'I really appreciate the welcome!';
const question = 'How do you like it here?';

function followUpReview(text, quote, citation, {
  withPoints = true, usesFollowUp = true, previous = previousText, prompt = question,
  id = 'visit', points = [{id:'thanks', terms:['thank you']}, {id:'home', terms:['lovely']}]
} = {}) {
  const goal = {id, expectedIntent:'answer'};
  if (withPoints) goal.requiredPoints = points;
  const missingPointId = withPoints ? points.at(-1).id : 'meaning';
  const context = {taskId:goal.id, sceneMode:true, goals:[goal],
    followUp:{goalId:goal.id, missingPointId, previousText:previous, question:prompt}};
  const evidence = {goalId:goal.id, speechAct:'description', targetExpression:false, meaningComplete:true,
    rolesConsistent:true, evidenceText:quote,
    ...(citation ? {conceptEvidence:[{conceptId:missingPointId, evidenceText:citation}]} : {})};
  return verifyOralEvidence({intent:'answer', clarifyGoalId:null, usesFollowUp, goalEvidence:[evidence]}, {text,context});
}

test('追问后整段新增了无关内容，实际引文仅复述前句、伙伴问题或空泛附和，不能补足缺失含义', () => {
  for (const quote of ['I REALLY appreciate the welcome.', 'How do you like it here', 'Yes!', 'I see.', 'Okay, sure.']) {
    const text = quote + ' The bus is late.';
    for (const result of [
      followUpReview(text, quote, quote),
      followUpReview(text, text, quote),
      followUpReview(text, quote, undefined, {withPoints:false})
    ]) {
      assert.deepEqual(result.goalIds, [], quote);
      assert.deepEqual(result.rejectedEvidence, [{goalId:'visit',reason:'unconfirmed_follow_up'}]);
    }
  }
});

test('追问允许短评、与问题部分重合的自然回应、先附和再补答和独立重答', () => {
  for (const result of [
    followUpReview('Cozy!', 'Cozy!', 'Cozy'),
    followUpReview('Lovely!', 'Lovely!'),
    followUpReview('I like it here.', 'I like it here.', 'like it here'),
    followUpReview('Yes, it’s cozy here!', 'Yes, it’s cozy here!', 'it’s cozy'),
    followUpReview(previousText + ' Your place is cozy!', 'Your place is cozy!', 'cozy'),
    followUpReview('It’s cozy here.', 'It’s cozy here.', undefined, {withPoints:false}),
    followUpReview('Thank you. Your home is lovely!', 'Thank you. Your home is lovely!', undefined, {usesFollowUp:false})
  ]) {
    assert.deepEqual(result.goalIds, ['visit']);
    assert.deepEqual(result.rejectedEvidence, []);
  }
});

test('去掉首句附和词、截取首句片段或重复伙伴原问再附和，都不算补答', () => {
  const exchange = {id:'feelings',previous:'Yes, I often make spelling mistakes.',prompt:'How does that make you feel?',
    points:[{id:'problem',terms:['spelling mistakes']},{id:'feeling',terms:['upset','frustrated']}]};
  for (const [text,citation] of [
    ['I often make spelling mistakes.', 'I often make spelling mistakes'],
    ['Yeah, I often make spelling mistakes.', 'make spelling mistakes'],
    ['I often make spelling mistakes. And the bus is late.', 'make spelling mistakes'],
    ['How does that make you feel? Right.', 'that make you feel'],
    ['How does that make you feel? The bus is late.', 'that make you feel'],
  ]) {
    const result = followUpReview(text,text,citation,exchange);
    assert.deepEqual(result.goalIds,[],text);
    assert.equal(result.rejectedEvidence[0].reason,'unconfirmed_follow_up');
  }
  const repeat = 'Okay, I often make spelling mistakes.';
  assert.deepEqual(followUpReview(repeat,repeat,undefined,{...exchange,withPoints:false}).goalIds,[]);
  for (const [text,citation] of [
    ['Upset.', 'Upset'],
    ['Yes, I feel frustrated.', 'I feel frustrated'],
    ['I often make spelling mistakes, and I feel awful.', 'I feel awful'],
    ["It doesn't bother me.", "doesn't bother me"],
  ]) assert.deepEqual(followUpReview(text,text,citation,exchange).goalIds,['feelings'],text);
});
