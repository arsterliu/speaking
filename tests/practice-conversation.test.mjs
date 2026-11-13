import test from 'node:test';
import assert from 'node:assert/strict';
import {createPracticeConversation} from '../public/practice-conversation.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
const el=(...a)=>new ViewNode(...a),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
const host={speakerRoleId:'host',speakerRoleZh:'主人',addresseeRoleId:'guest',addresseeRoleZh:'客人'},mum={...host,speakerRoleId:'mum',speakerRoleZh:'妈妈'};
const partner=(text,dialogue=host)=>({role:'assistant',text,dialogue});

test('学生先开口时显示当前目标，不要求等待伙伴，也不重复英文平台提示',()=>{
  const render=createPracticeConversation(ui,{}),node=render({instruction:'欢迎客人进门',conversation:[],response:{text:'Your turn.',speaker:'system',dialogue:{speakerRoleId:'platform'}}},()=>{},{student:true});
  assert.match(node.textContent,/这次由你先开口：欢迎客人进门/);
  assert.doesNotMatch(node.textContent,/请先听|Your turn/);
});

test('学生文字表达保留输入类型，管理端仍保留验证边界说明',()=>{
  const view={conversation:[{role:'user',text:'Hello!',inputMode:'text',dialogue:{speakerRoleZh:'主人'}}],response:{speaker:'system',text:'提示'}};
  assert.match(createPracticeConversation(ui,{})(view,()=>{},{student:true}).textContent,/主人 · 打字练习/);
  assert.match(createPracticeConversation(ui,{})(view,()=>{}).textContent,/不计入口语成果/);
});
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
