import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInvitationIntent, suppressResolvedDestinationClarification } from '../server/oral-model-contract.mjs';

test('邀请意图规范化不补目标，不改否定或句式证据，未知及混合目标仍失败关闭', () => {
  const context = { taskType: 'invite', goals: [{ id: 'invite', expectedIntent: 'answer' }, { id: 'ask', expectedIntent: 'question' }] };
  const source = { intent: 'question', goalIds: ['invite'], targetExpression: false, clarifyGoalId: null };
  assert.deepEqual(normalizeInvitationIntent(source, context), { ...source, intent: 'answer' });
  assert.equal(source.intent, 'question');
  for (const goalIds of [[], ['unknown'], ['ask'], ['invite', 'ask']]) {
    const value = { ...source, goalIds };
    assert.deepEqual(normalizeInvitationIntent(value, context), value);
  }
  assert.equal(normalizeInvitationIntent(source, { ...context, taskType: 'information_gap' }).intent, 'question');
  assert.equal(normalizeInvitationIntent({ ...source, intent: 'uncertain', goalIds: [] }, context).intent, 'uncertain');
});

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
