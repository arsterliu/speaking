import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCandidate } from '../server/policy.mjs';

const context = { action: { type: 'ask_preference', fruit: 'bananas' }, state: { step: 'bananas' } };
test('新句子在词表和动作内可以通过，不要求完整句预存', () => {
  assert.equal(checkCandidate('Apples are nice! Do you like bananas too?', context).ok, true);
});
test('额外能力、未知词、多个问题与超长均拒绝', () => {
  for (const text of ['Why do you like apples?', 'Do you like dragon fruit?', 'Do you like apples? Do you like bananas?', 'I '.repeat(21)]) {
    assert.equal(checkCandidate(text, context).ok, false, text);
  }
});
test('询问偏好阶段不能问错水果，主动提问阶段不能泄露问句', () => {
  assert.equal(checkCandidate('Do you like apples?', context).ok, false);
  assert.equal(checkCandidate('Do you like apples?', { action: { type: 'invite_question' }, state: { step: 'ask' } }).ok, false);
});
test('角色偏好回答不得反转事实', () => {
  assert.equal(checkCandidate('Yes, I do. Your turn!', { action: { type: 'answer_robot', fruit: 'bananas', polarity: false }, state: { step: 'ask' } }).ok, false);
});
