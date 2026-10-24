import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createCourses, oralDraftPath } from '../server/courses.mjs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';
import { picturebookPresentation } from '../public/picturebook-view.js';
import { messageLabel } from '../public/practice-view.js';

const privateOptions = { skip: !existsSync(oralDraftPath) };
const input = (session, text) => ({ revision: session.revision, requestId: crypto.randomUUID(), text });

test('电话主课程直接招呼，四目标全程固定 Max 与妈妈', privateOptions, async () => {
  const courses = createCourses();
  const curriculum = courses.get('surprise-party-oral-v1');
  assert.ok(curriculum);
  const engine = createEngine({ store: createStore(), courses, providerFactory: () => createProvider({ mode: 'demo' }) });
  let session = await engine.createSession('owner', { courseId: curriculum.course.id });
  assert.equal(session.response.text, 'Hello!');
  assert.equal(session.progress.total, 4);
  assert.equal(session.steps.includes('g-describe'), false);
  assert.equal(curriculum.context(curriculum.initialState()).goals.length, 4);
  const roles = [session.taskView.learnerRoleZh, session.taskView.partnerRoleZh];
  assert.match(roles[0], /Max/u);
  assert.match(roles[1], /妈妈/u);
  session = await engine.submit('owner', session.id, input(session, 'Dad is calling Mum.'));
  assert.deepEqual(session.completedGoals, []);
  for (const [text, reply] of [
    ['Where are you?', "I'm at work."],
    ['What are your friends doing?', 'My friends are having a party for me.'],
    ['Mum, invite your friends home.', 'Okay!']
  ]) {
    session = await engine.submit('owner', session.id, input(session, text));
    assert.equal(session.status, 'active');
    assert.equal(session.response.text, reply);
    assert.deepEqual([session.taskView.learnerRoleZh, session.taskView.partnerRoleZh], roles);
  }
  session = await engine.submit('owner', session.id, input(session, 'Where are you?'));
  assert.equal(session.response.text, "I'm at work.");
  assert.equal(session.progress.current, 3);
  assert.deepEqual([session.taskView.learnerRoleZh, session.taskView.partnerRoleZh], roles);
  session = await engine.submit('owner', session.id, input(session, 'We can all have one big party.'));
  assert.equal(session.status, 'completed');
  assert.equal(session.completedGoals.length, 4);
  assert.equal(session.progress.current, 4);
});

test('电话场景换序或合并表达仍完成，不借热身推进进度', privateOptions, async () => {
  for (const questions of [['What are your friends doing?', 'Where are you?'], ['Where are you and what are your friends doing?']]) {
    const engine = createEngine({ store: createStore(), providerFactory: () => createProvider({ mode: 'demo' }) });
    let session = await engine.createSession('owner', { courseId: 'surprise-party-oral-v1' });
    for (const text of questions) session = await engine.submit('owner', session.id, input(session, text));
    assert.equal(session.progress.current, 2);
    assert.match(session.taskView.partnerRoleZh, /妈妈/u);
    session = await engine.submit('owner', session.id, input(session, 'Invite your friends home. We can all have one big party.'));
    assert.equal(session.status, 'completed');
    assert.equal(session.completedGoals.length, 4);
  }
});

test('描述爸爸保留为独立热身，不改变电话主课程', privateOptions, async () => {
  const courses = createCourses();
  const warmup = courses.get('surprise-party-warmup-v1');
  assert.ok(warmup, '缺少独立热身任务包');
  assert.equal(warmup.start, 'What is Dad doing?');
  const engine = createEngine({ store: createStore(), courses, providerFactory: () => createProvider({ mode: 'demo' }) });
  let session = await engine.createSession('owner', { courseId: warmup.course.id });
  assert.equal(session.progress.total, 1);
  session = await engine.submit('owner', session.id, input(session, 'Dad is calling Mum.'));
  assert.equal(session.status, 'completed');
  assert.deepEqual(session.completedGoals, ['g-describe']);
  assert.equal(session.response.text, 'Okay.');
  const phone = await engine.createSession('owner', { courseId: 'surprise-party-oral-v1' });
  assert.deepEqual(phone.completedGoals, []);
  assert.equal(phone.progress.total, 4);
});

test('电话第一步不再误用爸爸通话插画，角色提示保持不变', () => {
  const course = { sceneId: 'surprise-party' };
  for (const [step, taskType] of [['g-ask-place', 'information_gap'], ['g-ask-action', 'information_gap'], ['g-invite', 'invite'], ['g-together', 'invite']]) {
    const scene = picturebookPresentation({ courseId: 'surprise-party-oral-v1', status: 'active', step,
      steps: ['g-ask-place', 'g-ask-action', 'g-invite', 'g-together'], taskView: { taskType, titleZh: '和妈妈通话' } }, course);
    assert.doesNotMatch(scene.image, /party-call/u);
    assert.equal(scene.compactInstruction, false);
    assert.match(scene.caption, /Max.*妈妈.*通电话/u);
    assert.equal(scene.speaker, '妈妈');
    assert.equal(scene.hideCompanion, true);
  }
});

test('对话历史保持妈妈与 Max 标签，同时保留识别和文字调试说明', () => {
  const labels = { assistantLabel: '妈妈', userLabel: 'Max' };
  assert.equal(messageLabel({ role: 'assistant' }, labels), '妈妈');
  assert.equal(messageLabel({ role: 'assistant', kind: 'help' }, labels), '小提示');
  assert.equal(messageLabel({ role: 'user', inputMode: 'audio' }, labels), 'Max · 自动识别，可能有误');
  assert.equal(messageLabel({ role: 'user', inputMode: 'text' }, labels), 'Max · 文字调试，不计入口语成果');
  assert.equal(messageLabel({ role: 'system' }, labels), '操作记录');
});
