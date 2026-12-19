import test from 'node:test';
import assert from 'node:assert/strict';
import {savedReview,reviewCandidates,reviewNextStep} from '../public/learning-review.js';
import {familyPeriodSummary} from '../server/family-period-summary.mjs';
import {learningHistory,learningRecordDate} from '../public/workspace-learning-history.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {safeHelpReturn,renderWorkspaceHelp} from '../public/workspace-help.js';
import {createFamilyViews} from '../public/workspace-family.js';

test('家长周期切换只使用已有摘要，文字成果明确标记，空周期不生成能力评价',async t=>{
  const before=new Map(['document','location'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  globalThis.document={};globalThis.location={search:'?child=child&institution=tenant'};
  let family;t.after(()=>{family?.clear();for(const[k,d]of before)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
  const el=(...a)=>new ViewNode(...a),main=el('main'),calls=[];
  const data={retentionDays:30,tasks:[],periods:[{days:7,from:'start',to:'end',sessions:0,tasks:[]},{days:30,from:'start',to:'end',sessions:1,tasks:[{title:'做客',spoken:0,written:2,help:0,completedGoals:['问候'],pendingGoals:[]}]}]};
  const ui={el,p:(s,c)=>el('p',{class:c},s),dateText:s=>s,heading:(...s)=>el('header',{},...s),section:(s,...c)=>el('section',{},el('h2',{},s),...c),empty:(...s)=>el('div',{},...s),button:(s,work)=>el('button',{work},s),field:(label,name,{choices})=>el('label',{},label,el('select',{name},...choices.map(([value,label])=>el('option',{value},label)))),getContext:()=>({memberships:[]}),api:async path=>{calls.push(path);return path==='/api/family/links'?[{id:'child',tenantId:'tenant',available:true,scopes:['learning_summary'],studentName:'孩子',organization:'机构'}]:data;}};
  family=createFamilyViews(ui);await family.learner(main);assert.match(main.textContent,/这段时间还没有练习记录/);
  const select=main.querySelector('[name=familyPeriod]');select.value='30';select.listeners.change();
  assert.match(main.textContent,/文字练习中达成：问候/);assert.match(main.textContent,/试着说出来/);assert.equal(calls.length,2);
  assert.equal(main.querySelectorAll('.family-activity-counts').length,1);assert.match(main.querySelector('.family-period-totals').textContent,/共练习 1 次/);
  assert.match(main.querySelector('.family-learning-topic').textContent,/查看这项任务的练习次数/);
  const controls=main.querySelector('.family-period-controls').children;
  controls[0].work();assert.equal(controls[0].getAttribute('aria-pressed'),'true');assert.equal(controls[1].getAttribute('aria-pressed'),'false');
  assert.match(main.textContent,/这段时间还没有练习记录/);
  controls[1].work();assert.equal(controls[1].getAttribute('aria-pressed'),'true');assert.match(main.textContent,/文字练习中达成：问候/);assert.equal(calls.length,2);
});

test('记录日期按本地日历区分今天昨天，跨年保留年份，无效日期不误报今天',()=>{
  const now=new Date(2026,0,1,0,5).getTime();
  assert.equal(learningRecordDate(new Date(2026,0,1,0,1),now),'今天');
  assert.equal(learningRecordDate(new Date(2025,11,31,23,59),now),'昨天');
  assert.match(learningRecordDate(new Date(2025,11,30),now),/2025/);
  assert.equal(learningRecordDate('invalid',now),'时间未知');
});

test('帮助返回仅接受站内页面，学生帮助不混入制作流程',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');globalThis.document={};t.after(()=>{if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;});
  assert.equal(safeHelpReturn('https://example.org'),'/workspaces');assert.equal(safeHelpReturn('//example.org'),'/workspaces');assert.equal(safeHelpReturn('/admin?view=authoring&course=1'),'/admin?view=authoring&course=1');
  const el=(...args)=>new ViewNode(...args),main=el('main'),ui={el,p:s=>el('p',{},s),heading:(a,b,c)=>el('header',{},a,b,c),section:(s,...c)=>el('section',{},el('h2',{},s),...c)};
  renderWorkspaceHelp(ui,main,{memberships:[{membership:{roles:['student']}}]},new URLSearchParams('returnTo=%2Flearn'));
  assert.match(main.textContent,/常见问题/);assert.doesNotMatch(main.textContent,/逐角色完成正式预演/);assert.equal(main.children[0].href,'/learn');
});

test('复习以最新整课为准，单句不覆盖整课，进行中的练习不重复要求复习',()=>{
  const r=(id,at,extra={})=>({id,taskId:'t',activityId:'a',startedAt:`2026-11-${at}T00:00:00Z`,status:'ended',review:{pendingGoals:['问候']},...extra});
  assert.deepEqual(reviewCandidates([r('old','01'),r('sentence','03',{rehearsal:true}),r('new','02')]).map(r=>r.id),['new']);
  assert.deepEqual(reviewCandidates([r('old','01'),r('new','02',{status:'completed',review:{pendingGoals:[]}})]),[]);
  assert.deepEqual(reviewCandidates([r('old','01'),r('new','02',{status:'active'})]),[]);
});

test('下一步先补目标，再可用单句，再下一情境；不可复练反馈不生成动作',()=>{
  const feedback={canRehearse:true,words:[{word:'hello',review:true}]};
  const view={completionEvidence:[{title:'问候',completed:false}],feedback:[feedback],availability:{canStart:true},taskProgress:{nextActivityId:'b',activities:[{id:'b',title:'告别'}]}};
  assert.equal(reviewNextStep(view).kind,'task');view.completionEvidence[0].completed=true;
  assert.equal(reviewNextStep(view).kind,'sentence');feedback.canRehearse=false;
  assert.equal(reviewNextStep(view).kind,'next');view.availability.canStart=false;
  assert.equal(reviewNextStep(view).kind,'home');
  assert.deepEqual(savedReview({completionEvidence:[{title:'问候',completed:true,evidence:[{text:'PRIVATE'}]}]}),{completedGoals:['问候'],pendingGoals:[],words:[]});
});

test('已有同情境练习时返回该会话，其他情境和禁止继续的记录不提供该入口',()=>{
  const view={activityId:'fruit',availability:{canContinue:true},feedback:[{canRehearse:true}],
    taskProgress:{activities:[{id:'class',activeSessionId:'other'},{id:'fruit',activeSessionId:'existing'}]}};
  assert.equal(reviewNextStep(view).sessionId,'existing');
  view.availability.canContinue=false;
  assert.notEqual(reviewNextStep(view).kind,'resume');
  view.availability.canContinue=true;view.activityId='new';
  assert.equal(reviewNextStep(view).kind,'sentence');
});

test('家长周期按边界筛选，单句不替代整课目标，仅投影授权摘要',()=>{
  const now=Date.parse('2026-11-09T00:00:00Z'),row=(date,extra={})=>({task_id:'t',activity_id:'a',started_at:date,outcome:{spoken:1,written:2,help:1},goals:[{title:'问候',completed:false,evidence:[{text:'PRIVATE'}]}],...extra});
  const rows=[row('2026-11-02T00:00:00Z'),row('2026-11-01T23:59:59Z'),row('2026-11-08T00:00:00Z',{rehearsal:true,goals:[{title:'问候',completed:true}]}),row('2026-11-10T00:00:00Z')];
  const summary=familyPeriodSummary(rows,[{id:'t',title:'做客'}],{days:7,now});
  assert.equal(summary.sessions,2);assert.equal(summary.tasks[0].spoken,2);assert.equal(summary.tasks[0].written,4);assert.deepEqual(summary.tasks[0].pendingGoals,['问候']);assert.deepEqual(summary.tasks[0].completedGoals,[]);
  assert.doesNotMatch(JSON.stringify(summary),/PRIVATE|evidence|rehearsal|outcome/);
  assert.equal(familyPeriodSummary([],[],{days:7,now}).sessions,0);
});

test('家长复练进步只取本期同任务同情境同版本同角色的原课和有效独立口语，不输出内部标识',()=>{
  const now=Date.parse('2026-12-12T12:00:00Z');
  const goal={id:'goal-private',title:'接受招待',resultVersion:1,result:'assisted',completed:true};
  const source={id:'source-private',roleId:'guest',versionId:'v1',task_id:'t',activity_id:'a',started_at:now-10000,status:'completed',outcome:{spoken:1},goals:[goal]};
  const drill={...source,id:'drill',started_at:now-100,rehearsal:{kind:'goal',sourceSessionId:source.id,goalId:goal.id},goals:[{...goal,result:'independent'}]};
  const read=(changes={},original=source)=>familyPeriodSummary([original,{...drill,...changes}],[{id:'t',title:'喝茶'}],{days:7,now}).tasks[0];
  assert.deepEqual(read().improvedGoals,['接受招待']);
  assert.equal(read().goalResults.assisted,1);assert.equal(read().goalResults.independent,0);
  assert.doesNotMatch(JSON.stringify(read()),/goal-private|source-private|guest|sourceSessionId/);
  for(const changes of [{roleId:'host'},{versionId:'v2'},{activity_id:'b'},{status:'stopped'},{outcome:{written:2}},
    {rehearsal:{kind:'sentence'}},{rehearsal:{...drill.rehearsal,sourceSessionId:'old'}},{goals:[{...goal,id:'different',result:'independent'}]}]){
    assert.deepEqual(read(changes).improvedGoals,[]);
  }
  assert.deepEqual(read({},{...source,started_at:now-8*86400000}).improvedGoals,[]);
});

test('历史按课程及日期过滤，保留单句与结束状态，打开原记录不新建会话',()=>{
  const el=(...a)=>new ViewNode(...a),ui={el,p:(text,c)=>el('p',{class:c},text),dateText:v=>v,empty:(a,b)=>el('div',{},a,b),field:(label,name,{choices})=>el('label',{},label,el('select',{name},...choices.map(([value,label])=>el('option',{value},label))))};
  const data={tasks:[{id:'t',title:'做客',progress:{activities:[]}},{id:'x',title:'野餐',progress:{activities:[]}}],records:[{id:'a',taskId:'t',startedAt:'2026-11-08',status:'ended',outcome:{written:2}},{id:'b',taskId:'x',startedAt:'2026-10-01',status:'completed',rehearsal:true}]};
  const node=learningHistory(ui,data,{now:Date.parse('2026-11-09'),pathname:'/station'});
  assert.match(node.textContent,/提前结束/);assert.match(node.textContent,/单句练习/);
  const period=node.querySelector('[name=historyPeriod]');period.value='7';period.listeners.change();
  assert.equal(node.querySelectorAll('.learning-record').length,1);assert.equal(walkView(node).find(n=>n.tagName==='A').href,'/station?session=a');
  const course=node.querySelector('[name=historyCourse]');course.value='野餐';course.listeners.change();assert.match(node.textContent,/没有符合条件/);
  const type=node.querySelector('[name=historyType]');
  const previous=globalThis.document;globalThis.document={};
  try{node.querySelector('.history-count button').click();}finally{globalThis.document=previous;}
  assert.equal(period.value,'all');assert.equal(course.value,'');assert.equal(node.querySelectorAll('.learning-record').length,2);
  type.value='sentence';type.listeners.change();assert.equal(node.querySelectorAll('.learning-record').length,1);
  assert.equal(node.querySelector('.learning-record a').href,'/station?session=b');
  data.records[0].review={focusGoals:['问候'],words:['hello']};
  const review=learningHistory(ui,data,{reviewOnly:true,pathname:'/station'});
  assert.equal(review.querySelector('[name=historyType]'),null);
  assert.match(review.querySelector('.learning-suggestion').textContent,/问候.*hello/);
  assert.equal(review.querySelector('.learning-record a').href,'/station?session=a&from=review');
});
