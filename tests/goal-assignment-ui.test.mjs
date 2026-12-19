import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningViews} from '../public/workspace-learning.js';
import {reviewQueue} from '../public/workspace-learning-history.js';
import {ViewNode} from './helpers/view-dom.mjs';

const el=(...args)=>new ViewNode(...args);
const variants={id:'flower',titleZh:'称赞对方的花'};
const goalKey={versionId:'v1',activityId:'visit',roleId:'guest',goalId:'thanks'};
const identity={taskId:'home',activityId:'visit',roleId:'guest',goalId:'thanks'};
const assigned={...identity,sessionId:'first',title:'感谢并称赞主人',roleTitle:'客人',variant:variants};
const due={...identity,sessionId:'newer',title:'感谢并称赞主人',days:3,practicedAt:'2026-12-09T10:00:00Z'};
const button=(node,label)=>node.querySelectorAll('button').find(n=>n.textContent===label);

function harness(t,pathname,search=''){
  const visits=[],posts=[],notices=[];
  const mocks={window:{addEventListener(){}},document:{addEventListener(){}},
    location:{pathname,search,assign:path=>visits.push(path),protocol:'http:'},isSecureContext:false};
  for(const [key,value] of Object.entries(mocks)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,key,previous):delete globalThis[key]);
  }
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),
    field:(label,name,attrs={})=>el('label',{},label,attrs.choices?el('select',{name},
      ...attrs.choices.map(([value,title])=>el('option',{value},title))):el('input',{name,...attrs})),
    form:(label,fields,work)=>el('form',{work},...fields,el('button',{type:'submit'},label)),
    section:(title,...nodes)=>el('section',{},title,...nodes),empty:(title,detail)=>el('div',{},title,detail),
    current:()=>({tenant:{id:'alpha'},membership:{roles:['teacher']},serviceAvailable:true}),
    dateText:()=> '周二',notice:s=>notices.push(s)};
  return {root:el('main'),ui,visits,posts,notices};
}

async function teacher(t,{canAssign=true,task={},failOnce=false}={}){
  const {root,ui,posts,notices}=harness(t,'/teach');
  const entries=[
    {id:'a',latest:'assisted',assignable:true,delayedReview:{days:3,result:'assisted'}},
    {id:'b',latest:'independent',assignable:true,delayedReview:{days:4,result:'retried'},goalAssignment:{status:'completed'}},
    {id:'c',latest:'incomplete',assignable:true,goalAssignment:{status:'pending',variantId:'flower'}},
    {id:'d',latest:'independent',assignable:false,delayedReview:{days:2,result:'independent'}},
    {id:'e',latest:'typed',assignable:true},
    {id:'f',latest:'skipped',delayedReview:{days:1,result:'incomplete'}}
  ];
  const students=entries.map(({id})=>({id,name:`学生${id}`,started:true,spoken:true,completed:true}));
  const report={assigned:6,completed:6,spoken:6,groups:[],students,goalProgress:[{
    ...goalKey,roleTitle:'客人',title:assigned.title,variant:variants,
    counts:{assisted:1,incomplete:1,typed:1,skipped:1,independent:2},students:entries.map(s=>({...s,first:s.latest}))
  }]};
  const group={id:'class',status:'active',canAssign,students:students.map(s=>({...s,eligible:s.id!=='e',displayName:s.name}))};
  ui.api=async(path,options)=>{
    if(options?.method==='POST'){
      posts.push({path,body:options.body});
      if(failOnce){failOnce=false;throw Error('暂时断网');}
      return {};
    }
    if(path.endsWith('/results'))return [];
    if(path.endsWith('/report'))return report;
    if(path.endsWith('/policy'))return {};
    if(path.endsWith('/courses'))return [{id:'v1',title:'家访',steps:5}];
    return [{id:'home',versionId:'v1',title:'家访',status:'active',recipients:6,dueAt:'2099-01-02',...task}];
  };
  await createLearningViews(ui).assignments(root,group);
  await button(root,'查看班级报告').click();
  return {root,posts,notices,report,editor:root.querySelector('.goal-assignment form')};
}

test('班级报告展示隔天表现和每人布置状态，只预选可布置的待练学生',async t=>{
  const {root,posts,editor}=await teacher(t);
  assert.match(root.querySelector('.class-report').textContent,/隔天复习 · 首次就独立说出 1 人 · 再试后独立说出 1 人 · 引导后说出 1 人 · 尚未完成 1 人/);
  assert.match(root.querySelector('.report-students').textContent,/隔了 3 天，引导后说出.*隔了 4 天，再试后独立说出 · 原情境复练已完成.*换情境复练待完成/);
  assert.match(editor.textContent,/与原任务一同截止.*周二/);
  assert.equal(editor.querySelector('[name=dueAt]'),null);
  const checks=editor.querySelectorAll('input[name=goalStudent]');
  assert.deepEqual(checks.map(s=>[s.value,s.checked]),[['a',true],['b',false]]);
  checks[0].checked=false;editor.querySelector('fieldset').dispatchEvent({type:'change'});
  assert.ok(editor.querySelector('button[type=submit]').disabled);
  await assert.rejects(editor.work({}),/选择学生/);
  assert.equal(posts.length,0);
  checks[1].checked=true;editor.querySelector('fieldset').dispatchEvent({type:'change'});
  assert.equal(editor.querySelector('button[type=submit]').disabled,false);
  await editor.work({variantId:''});
  const [{path,body}]=posts;
  assert.equal(path,'/api/teach/alpha/assignments/home/goals');
  assert.match(body.requestId,/^[a-f0-9-]{36}$/u);
  assert.deepEqual(body,{...goalKey,requestId:body.requestId,studentIds:['b']});
  assert.match(root.querySelector('.class-report').textContent,/目标复练 · 已完成 0 人 · 待完成 2 人/);
});

test('教师换情境布置失败时保留选择和请求号，成功后更新这一项并保留整课表单',async t=>{
  const {root,posts,notices,editor,report}=await teacher(t,{failOnce:true});
  const full=root.querySelector('.report-students .report-follow form');
  full.querySelector('input[name=title]').value='原来的再练表单';
  const input=editor.querySelector('select[name=variantId]');
  assert.deepEqual(input.options.map(o=>o.value),['','flower']);
  input.value='flower';
  await assert.rejects(editor.work({variantId:input.value}),/断网/);
  assert.equal(notices.length,0);
  assert.equal(editor.querySelector('input').checked,true);
  await editor.work({variantId:input.value});
  assert.equal(posts.length,2);
  assert.deepEqual(posts[0],posts[1]);
  assert.deepEqual(posts[1].body,{...goalKey,requestId:posts[0].body.requestId,studentIds:['a'],variantId:'flower'});
  assert.match(notices[0],/1 位学生布置换情境练习/);
  assert.match(root.querySelector('.class-report').textContent,/已完成 1 人 · 待完成 2 人/);
  assert.match(root.querySelector('.report-students').textContent,/隔了 3 天，引导后说出 · 换情境复练待完成/);
  assert.equal(root.querySelector('.report-students .report-follow form input[name=title]').value,'原来的再练表单');
  assert.equal(report.goalProgress[0].students[0].goalAssignment,undefined);
});

for(const [reason,options] of [['无布置权限',{canAssign:false}],['过期',{task:{dueAt:'2020-01-02'}}],
  ['收回',{task:{status:'withdrawn'}}],['暂停',{task:{availability:{canStart:false}}}]]){
  test(`${reason}时仍可查看进展，不显示目标布置入口`,async t=>{
    const {root,posts,editor}=await teacher(t,options);
    assert.equal(editor,null);
    assert.match(root.querySelector('.class-report').textContent,/隔天复习/);
    assert.equal(posts.length,0);
  });
}

function student(t,{search='',recordingAllowed=true,preview=true,variant=variants,title='周一的家访任务',roleTitle='客人'}={}){
  const {root,ui,posts,visits}=harness(t,'/learn',search);
  const task={id:'home',title,courseTitle:'家访',className:'四班',status:'active',courseStatus:'active',
    classStatus:'active',enrollmentStatus:'active',availability:{canStart:true,canContinue:true},
    progress:{completed:true,completedActivities:1,totalActivities:1,activities:[{id:'visit',title:'客人到家',roles:[{id:'guest',nameZh:'客人'}],
      ready:true,completed:true,blockedBy:[]}]}};
  ui.api=async(path,opts)=>{
    if(opts.method==='POST'){posts.push({path,body:opts.body});return {id:'drill'};}
    return {enabled:true,preview,recordingAllowed,tasks:[task],records:[],goalAssignments:[{...assigned,variant,roleTitle}],delayedReviews:[due]};
  };
  const views=createLearningViews(ui);
  t.after(views.clear);
  return {root,posts,visits,mount:()=>views.learner(root)};
}

test('作业标题已包含活动名时，目标卡只显示一次活动名',async t=>{
  const {root,mount}=student(t,{title:'家访 · 客人到家',roleTitle:'Nikki（客人）'});
  await mount();
  assert.match(root.querySelector('.delayed-review').textContent,/家访 · 客人到家 · 扮演 Nikki（客人）/);
});

for(const search of ['','?view=review'])test(`${search?'待复习':'学生首页'}优先显示老师布置，合并同目标的间隔提醒，点击后才按原任务进入`,async t=>{
  const {root,posts,visits,mount}=student(t,{search,variant:search?null:variants});
  await mount();
  assert.equal(root.querySelectorAll('.delayed-review').length,1);
  assert.match(root.querySelector('.delayed-review').textContent,/老师布置.*隔了 3 天.*周一的家访任务 · 客人到家 · 扮演客人/);
  if(!search){
    assert.match(root.textContent,/1 \/ 1 项/);
    assert.match(root.querySelector('.delayed-review').textContent,/称赞对方的花/);
  }else assert.match(root.querySelector('.delayed-review').textContent,/感谢并称赞主人/);
  assert.equal(posts.length,0);
  await button(root,'练这个目标').click();
  assert.equal(posts.length,1);
  assert.equal(posts[0].path,'/api/learning/alpha/sessions');
  assert.deepEqual(posts[0].body,{taskId:'home',activityId:'visit',requestId:posts[0].body.requestId,
    retry:{sessionId:'first',goalId:'thanks',...(!search?{variantId:'flower'}:{})}});
  assert.deepEqual(visits,['/learn?session=drill&from=review']);
});

test('同目标跨角色不合并，兼容没有 roleId 的待办，保留未安排的隔天提醒',()=>{
  const second={...due,roleId:'host'};
  const {assigned:items,delayed}=reviewQueue({goalAssignments:[{...assigned,roleId:undefined}],delayedReviews:[second,due],
    records:[{id:'first',learnerRoleId:'guest'}]});
  assert.equal(items[0].days,3);
  assert.deepEqual(delayed,[second]);
});

for(const [reason,options] of [['未授权',{recordingAllowed:false}],['设备不可用',{preview:false}]]){
  test(`${reason}时，教师布置的目标也不能新开录音`,async t=>{
    const {root,posts,mount}=student(t,{...options,search:'?view=review'});
    await mount();
    assert.equal(button(root,'练这个目标'),undefined);
    assert.match(root.textContent,/先确认语音用途|检查麦克风与声音/);
    assert.equal(posts.length,0);
  });
}
