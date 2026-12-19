import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkspaceHomeViews} from '../public/workspace-home.js';
import {ViewNode} from './helpers/view-dom.mjs';

test('教师空闲首页直接提供班级入口，有待办或运行提醒时仍显示处理入口',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
  globalThis.document={title:''};
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;});
  const el=(...args)=>new ViewNode(...args);
  const base={scopeLabel:'机构 · 教师',area:'teach',capabilities:{author:true},classes:1,alerts:[],courseTodos:[],todo:[{key:'authoring',title:'制作待处理',count:0,items:[],href:'/teach/authoring'}],quickLinks:[{title:'制作课程',detail:'继续工作稿',href:'/teach/authoring'},{title:'我的班级',detail:'1 个班级',href:'/teach'}]};
  async function render(data){
    const main=el('main'),views=createWorkspaceHomeViews({el,p:(text,cls)=>el('p',{class:cls},text),section:(title,...children)=>el('section',{},el('h2',{},title),...children),heading:(_,title,detail)=>el('header',{},el('h1',{},title),el('p',{},detail)),api:async()=>data});
    await views.view(main,'teach');return main;
  }
  const quiet=await render(base);
  assert.equal(quiet.querySelector('.home-metrics'),null);
  assert.equal(quiet.querySelector('a').getAttribute('href'),'/teach');
  assert.match(quiet.textContent,/没有待处理事项/);
  const recent=await render({...base,recent:[{kind:'班级',title:'周六口语一班',href:'/teach?class=saturday'},{kind:'课程',title:'不重复展示的课程'}]});
  assert.equal(recent.querySelector('.class-link').href,'/teach?class=saturday');
  assert.equal(recent.querySelectorAll('a').filter(a=>a.href==='/teach').length,1);
  assert.doesNotMatch(recent.textContent,/不重复展示的课程/);
  const course=await render({...base,courseTodos:[{title:'课时准备',lessonCount:1,items:[{kind:'lesson',title:'需要修改的课时',href:'/teach/authoring/lessons/example',status:'退回待修改',action:'继续修改'}]}]});
  assert.match(course.textContent,/需要修改的课时/);
  assert.equal(course.querySelector('.home-clear'),null);
  const alert=await render({...base,alerts:[{title:'服务即将到期',detail:'请核对机构服务',items:[],href:'/teach/help'}]});
  assert.match(alert.textContent,/服务即将到期/);
  assert.equal(alert.querySelector('.home-clear'),null);
  assert.ok(alert.querySelectorAll('a').some(a=>a.getAttribute('href')==='/teach/help'));
});
