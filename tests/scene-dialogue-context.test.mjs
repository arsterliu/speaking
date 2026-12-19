import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {visitingDrinks} from './helpers/visiting-drinks.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {seedConversation} from '../server/conversation.mjs';
import {withGoalVariation} from '../server/goal-variation.mjs';

async function practice(adapter) {
  const store = createStore();
  const engine = createEngine({store, courses:{get:() => adapter}});
  let view = await engine.createSession('owner', {courseId:adapter.course.id, roleId:adapter.selectedRoleId, provider:'demo'});
  return {
    context:() => adapter.context(store.get(view.id)),
    async act(operation, input={}) {
      view = await engine[operation]('owner', view.id, {revision:view.revision, requestId:randomUUID(), ...input});
      return view;
    }
  };
}

test('跳过后用学生实际听到的角色话轮解析指代，多人连续接话保留说话人与顺序', async () => {
  const {act, context} = await practice(createOralCourse(visitingScene()).forRole('guest'));
  for (let i=0; i<6; i++) await act('skip');
  const {taskId, learnerDialogue, recentDialogue} = context();
  assert.equal(taskId, 'family-7');
  assert.equal(learnerDialogue.addresseeRoleId, 'mum');
  assert.deepEqual(recentDialogue.map(m => [m.dialogue.speakerRoleId, m.text]), [
    ['host', 'Would you like a drink?'], ['host', 'Here you are.'],
    ['host', 'This is my mum.'], ['mum', 'Nice to meet you!'],
    ['mum', 'What is your name?'], ['mum', 'Do you like our home?']
  ]);
});

test('同一步多次重试或求助保留有效问答，未通过的原话仍可供学生自己回看', async () => {
  const {act, context} = await practice(createOralCourse(visitingScene()).forRole('host'));
  assert.deepEqual(context().recentDialogue, []);
  const text = 'Welcome! Come on in, please.';
  await act('submit', {text});
  await act('help', {kind:'example', target:'arrival-3'});
  await act('submit', {text:'Help me, please.'});
  let view;
  for (let i=0; i<7; i++) view = await act('submit', {text:'A cup of tea.'});
  assert.equal(view.step, 'arrival-3');
  assert.equal(view.conversation.filter(m => m.text === 'A cup of tea.').length, 7);
  assert.deepEqual(context().recentDialogue.map(m => [m.role, m.dialogue.speakerRoleId, m.text]), [
    ['user', 'host', text], ['assistant', 'guest', 'Thank you! Your home looks lovely.']
  ]);
});

test('换情境重试仅保留实际选择问句，不引入原情境或先前未完成的选择', async () => {
  const course = createOralCourse(visitingDrinks()).forRole('guest');
  const {act, context} = await practice(withGoalVariation(course, 'drinks-2', 'drink-choice-v1'));
  await act('submit', {text:'Tea, please.'});
  assert.deepEqual(context().recentDialogue.map(m => m.text), ['Water or tea?']);
});

test('扮演妈妈时保留主人与客人的真实交流，排除平台、错角色和无归属的跳过提示', () => {
  const adapter = createOralCourse(visitingScene()).forRole('mum');
  const state = {...adapter.initialState(), conversation:[
    {role:'assistant', kind:'start', text:'This is my mum.', dialogue:{speakerRoleId:'host', addresseeRoleId:'guest'}},
    {role:'assistant', kind:'skip', text:'Your turn.', dialogue:{speakerRoleId:'platform'}},
    {role:'assistant', kind:'skip', text:'Nice to meet you!', dialogue:{speakerRoleId:'mum'}},
    {role:'assistant', kind:'skip', text:'Unknown.'},
    {role:'assistant', kind:'skip', text:'Nice to meet you, too.', dialogue:{speakerRoleId:'guest', addresseeRoleId:'mum'}}
  ]};
  assert.deepEqual(adapter.context(state).recentDialogue.map(m => m.text), ['This is my mum.', 'Nice to meet you, too.']);
});

test('旧会话缺少修订号时，各次成功、失败和恢复消息仍独立处理', () => {
  const adapter = createOralCourse(visitingScene()).forRole('mum');
  const state = {...adapter.initialState(), attempts:[
    {id:'ok', transcript:'Nice to meet you!', informationComplete:true, response:{text:'Nice to meet you, too.'}},
    {id:'fail', transcript:'Retry.', informationComplete:false, response:{text:'Try again.', recovery:{kind:'conversation'}}},
    {id:'error', transcript:'Unverified.', technicalError:'ASR_LANGUAGE_UNCONFIRMED', response:{text:'Unavailable.'}}
  ]};
  seedConversation(state);
  assert.deepEqual(adapter.context(state).recentDialogue.map(m => m.text), ['Nice to meet you!', 'Nice to meet you, too.']);
});
