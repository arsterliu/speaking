import test from 'node:test';
import assert from 'node:assert/strict';
import {createPracticeConversation} from '../public/practice-conversation.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
const el=(...a)=>new ViewNode(...a),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
const host={speakerRoleId:'host',speakerRoleZh:'主人',addresseeRoleId:'guest',addresseeRoleZh:'客人'},mum={...host,speakerRoleId:'mum',speakerRoleZh:'妈妈'};
const partner=(text,dialogue=host)=>({role:'assistant',text,dialogue});
test('完整话轮按顺序展示，学生回答和多人连续发言均保留',()=>{
  const render=createPracticeConversation(ui,{}),conversation=[partner('Welcome!'),{role:'user',text:'Thank you!',dialogue:{speakerRoleId:'guest',speakerRoleZh:'客人',addresseeRoleZh:'主人'}},partner('This is my mum.'),partner('Nice to meet you!',mum)];
  const node=render({conversation,response:{text:'Nice to meet you!'}},()=>{});
  assert.deepEqual(node.querySelectorAll('.partner-text').map(n=>n.textContent),conversation.map(m=>m.text));
  assert.equal(node.querySelectorAll('.is-learner').length,1);assert.equal(node.querySelectorAll('button').length,0);
});
test('提示补充原台词，不占用伙伴身份，也不会重复插入对话',()=>{
  const render=createPracticeConversation(ui,{});render({response:{text:'Welcome!',dialogue:host}},()=>{});
  const node=render({response:{speaker:'system',text:'Thank you!',dialogue:{speakerRoleId:'platform'}}},()=>{});
  assert.match(node.querySelector('.practice-thread').textContent,/Welcome!/);assert.equal(node.querySelector('.practice-hint-text').textContent,'Thank you!');
});
test('标记携带原台词，只有显式启用的教师入口提供标记按钮',()=>{
  let marked;const render=createPracticeConversation(ui,{}),node=render({conversation:[partner('Hello!',mum)],response:{text:'Hello!'},instruction:'回应问候',currentStep:5},()=>{},{onMarkIssue:value=>{marked=value;}});
  walkView(node).find(n=>n.tagName==='BUTTON').click();assert.equal(marked.message.dialogue.speakerRoleId,'mum');assert.equal(marked.message.text,'Hello!');assert.equal(marked.goal,'回应问候');assert.equal(marked.step,5);
});

test('长对话可在主对话区回看全部原话，不再依赖第二个历史面板',()=>{
  const render=createPracticeConversation(ui,{}),turns=Array.from({length:14},(_,i)=>partner(`Turn ${i+1}.`));
  const node=render({conversation:turns,response:turns.at(-1)},()=>{});
  assert.equal(node.querySelectorAll('.practice-turn').length,14);
  assert.match(node.textContent,/Turn 1\./);assert.match(node.textContent,/Turn 14\./);
});
