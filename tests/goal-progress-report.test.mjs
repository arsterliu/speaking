import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonReview} from '../server/lesson-review.mjs';
import {summarizeLearningReport} from '../server/learning-feedback.mjs';
import {createLearningViews} from '../public/workspace-learning.js';
import {firstSpeechNote,practiceRecordTitle} from '../public/goal-progress-report.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

function result(category,at,{student='小安',role='host',activity='home',version='v1',retry,variant=false}={}){
  const done=['independent','assisted','typed','legacy'].includes(category),audio=category!=='typed',help=category==='assisted',technical=category==='technical';
  const state={resultVersion:category==='legacy'?undefined:1,completedGoals:done?['drink']:[],skipped:category==='skipped'?['drink']:[],
    attempts:['unreached','skipped'].includes(category)?[]:[{id:'expression',target:'drink',transcript:'Would you like tea?',inputMode:audio?'audio':'text',technicalError:technical,
      informationComplete:done,goalEvidence:done?[{goalId:'drink',informationComplete:true,oralEvidence:audio,unprompted:!help,helpIds:help?['hint']:[]}]:[]}]};
  const view={versionId:version,activityId:activity,activityTitle:'家访',taskId:'task',learnerRoleId:role,roleCast:{learner:{nameZh:role==='host'?'主人':'客人'}},
    status:'completed',taskComplete:!retry&&done,completionEvidence:[{id:'drink',title:'询问饮料偏好'},{id:'later',title:'还没有练到的目标'}],
    teachingActivities:[{title:'招待客人',goals:[{id:'drink'}]}],
    outcome:{spoken:audio&&!technical?state.attempts.length:0,help:Number(help),skipped:state.skipped.length},firstSpokenMs:61234};
  if(retry)view.rehearsal={sourceSessionId:'original',...(retry==='goal'?{kind:'goal',goalId:'drink',...(variant?{variant:{title:'换一种饮料'}}:{})}:{sourceAttemptId:'expression'})};
  view.learningReview=lessonReview({state,public_view:view});
  return {id:`session-${at}`,activityTitle:'家访',status:view.status,startedAt:new Date(at),studentId:student,studentName:student,result:view};
}

test('真实回顾投影按人去重，目标复练可更新进展，单句跟读、文字和技术故障不冲销已知表现',()=>{
  const original=result('assisted',1);
  original.feedback=[{status:'succeeded',scoreVersion:'v1',words:[{word:'tea',review:true}]}];
  const reading=result('independent',2,{retry:'sentence'});
  const before=summarizeLearningReport([reading,original]);
  assert.equal(before.goalProgress.length,1);
  assert.equal(before.goalProgress[0].counts.assisted,1);
  assert.equal(before.students[0].needsPractice,true);
  const retry=result('independent',3,{retry:'goal',variant:true});
  const after=summarizeLearningReport([result('skipped',6,{retry:'goal'}),result('technical',5,{retry:'goal'}),result('typed',4,{retry:'goal'}),retry,reading,original]);
  const [goal]=after.goalProgress;
  assert.equal(goal.improved,1);
  assert.equal(goal.variantIndependent,1);
  assert.deepEqual(goal.students,[{id:'小安',first:'assisted',latest:'independent',improved:true,variantIndependent:true,lastObservation:'technical'}]);
  assert.equal(after.students[0].needsPractice,false);
  assert.equal(after.students[0].help,true);
  assert.equal(after.students[0].review,true);
  assert.equal(after.completed,1);
  assert.doesNotMatch(JSON.stringify(after),/Would you like tea|sourceSessionId|expression/);
  const later=summarizeLearningReport([original,retry,result('assisted',7,{retry:'goal',variant:true})]);
  assert.equal(later.goalProgress[0].variantIndependent,1);
  assert.equal(later.goalProgress[0].students[0].latest,'assisted');
  assert.equal(later.students[0].needsPractice,true);
});

test('角色、版本、课时分别计算。只复练成功不补记整课，变式使用提示不算独立',()=>{
  const report=summarizeLearningReport([
    result('skipped',1),result('independent',2,{retry:'goal'}),
    result('assisted',3,{role:'guest',retry:'goal',variant:true}),
    result('incomplete',4,{activity:'other'}),result('technical',5,{version:'v2'}),
    {studentName:'未开始',studentId:'absent',result:null}
  ]);
  assert.equal(report.assigned,2);
  assert.equal(report.completed,0);
  assert.equal(report.goalProgress.length,4);
  assert.deepEqual(report.goalProgress.map(g=>g.students[0].latest),['independent','assisted','incomplete','technical']);
  assert.ok(report.goalProgress.every(g=>g.variantIndependent===0&&g.students.length===1));
  assert.equal(report.goalProgress[0].improved,1);
  assert.equal(report.students[0].needsPractice,true);
});

test('未到达的后续目标不计入失败，故障、文字和旧版记录不推断口语能力',()=>{
  const report=summarizeLearningReport(['unreached','technical','typed','legacy','independent','incomplete'].map((category,i)=>result(category,i,{student:category})));
  assert.equal(report.goalProgress.length,1);
  assert.deepEqual(report.goalProgress[0].counts,{independent:1,assisted:0,incomplete:1,skipped:0,typed:1,technical:1,unverified:1});
  assert.equal(report.goalProgress[0].improved,0);
  assert.equal(firstSpeechNote({firstSpokenMs:null}),null);
  assert.equal(firstSpeechNote({firstSpokenMs:328,rehearsal:{kind:'goal'}}),null);
  assert.match(practiceRecordTitle(result('independent',2,{retry:'goal'}),'已完成','今天'),/目标复练 · 已完成/);
  assert.match(practiceRecordTitle(result('independent',2,{retry:'sentence'}),'已完成','今天'),/单句练习 · 已完成/);
});

test('教师打开班级报告，按进步筛选，重新布置只预选仍需练习的学生',async t=>{
  const rows=[result('assisted',1),result('independent',2,{retry:'goal',variant:true}),result('assisted',3,{student:'小青'})];
  const report=summarizeLearningReport(rows),el=(...args)=>new ViewNode(...args),root=el('main');
  const previous={window:globalThis.window,document:globalThis.document};
  t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
  globalThis.window={addEventListener(){}};
  globalThis.document={addEventListener(){}};
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(label,work)=>el('button',{work},label),dateText:()=> '今天',
    field:(label,name,attrs={})=>el('label',{},label,attrs.choices?el('select',{name},...attrs.choices.map(([value,title])=>el('option',{value},title))):el('input',{name,...attrs})),
    form:(label,fields)=>el('form',{},...fields,el('button',{type:'submit'},label)),section:(title,...nodes)=>el('section',{},title,...nodes),
    current:()=>({tenant:{id:'alpha'},membership:{roles:['teacher']},serviceAvailable:true}),
    api:async(url,options)=>{assert.equal(options?.method,undefined);return url.endsWith('/results')?rows:url.endsWith('/report')?report:
      url.endsWith('/courses')?[{id:'v1',title:'家访',steps:4}]:url.endsWith('/policy')?{}:[{id:'task',versionId:'v1',title:'家访',status:'active',recipients:2}];}};
  const students=report.students.map(s=>({id:s.id,eligible:true,displayName:s.name}));
  await createLearningViews(ui).assignments(root,{id:'class',status:'active',students});
  const create=root.querySelector('.assignment-create'),assignments=root.querySelector('.assignment-list');
  assert.ok(create&&assignments&&root.children.indexOf(create)<root.children.indexOf(assignments));
  const toggle=walkView(root).find(n=>n.tagName==='BUTTON'&&n.textContent==='查看班级报告');
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
  assert.ok(assignments.querySelector('.assignment-item > .disclosure').textContent.includes('收回任务'));
  await toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  const card=root.querySelector('.class-report');
  assert.match(card.textContent,/沟通目标进展.*主人 · 招待客人 · 询问饮料偏好.*提示后说出 1 人.*独立说出 1 人/);
  assert.match(card.textContent,/小安.*首次提示后说出.*换情境后曾独立说出/);
  const list=root.querySelector('.report-students');
  assert.match(list.textContent,/换情境练习 · 已完成/);
  assert.equal(list.textContent.match(/首次有效语音提交用时 1 分 2 秒/g).length,2);
  assert.doesNotMatch(list.textContent,/目标未全部完成/);
  const filter=list.querySelector('select');
  filter.value='improved';filter.dispatchEvent({type:'change'});
  assert.deepEqual(list.querySelectorAll(':scope > .disclosure').map(n=>n.hidden),[false,true]);
  const editor=walkView(root).find(n=>n.tagName==='FORM'&&n.textContent.includes('确认布置'));
  assert.deepEqual(editor.querySelectorAll('input[name=student]').map(n=>[n.value,n.checked]),[['小安',false],['小青',true]]);
  const selected=()=>editor.querySelectorAll('input[name=student]').filter(n=>n.checked).map(n=>n.value);
  const apply=list.querySelector('.follow-filter button');
  await apply.click();
  assert.deepEqual(selected(),['小安']);
  await walkView(card).find(n=>n.tagName==='BUTTON'&&n.textContent.includes('查看待练此目标')).click();
  assert.equal(document.activeElement,filter);
  assert.deepEqual(list.querySelectorAll(':scope > .disclosure').map(n=>n.hidden),[true,false]);
  assert.deepEqual(selected(),['小安']);
  await apply.click();assert.deepEqual(selected(),['小青']);
  const search=list.querySelector('input[type=search]');
  search.value='没有这个学生';search.dispatchEvent({type:'input'});
  assert.equal(apply.hidden,true);assert.deepEqual(selected(),['小青']);
  await walkView(editor).find(n=>n.textContent==='清空选择').click();
  assert.equal(editor.querySelector('button[type=submit]').disabled,true);
  await walkView(editor).find(n=>n.textContent==='恢复建议名单').click();
  assert.deepEqual(selected(),['小青']);
  assert.equal(editor.querySelector('button[type=submit]').disabled,false);
  const name=editor.querySelector('input[name=title]'),panel=root.querySelector('.assignment-report');
  name.value='周六复习';
  panel.dispatchEvent({type:'input',target:name});
  await toggle.click();
  assert.ok(panel.hidden);
  await toggle.click();
  assert.equal(panel.hidden,false);
  assert.equal(panel.querySelector('input[name=title]').value,'周六复习');

  // Published lessons require the teacher's own confirmation, even on repeat.
  const publication={id:'pub',publicationId:'pub',title:'家访',activities:[{id:'a',minutes:8}]};
  const published=el('main'),writes=[];
  const repeat=createLearningViews({...ui,render:async()=>{},notice:()=>{},
    form:(label,fields,work)=>el('form',{work},...fields,el('button',{type:'submit'},label)),
    api:async(url,options)=>{
      if(options?.method==='POST'){writes.push(options.body);return {};}
      if(url.endsWith('/courses'))return [publication];
      if(url.includes('/assignments?'))return [{id:'original',publicationId:'pub',activities:[],title:'家访',status:'active',recipients:2}];
      return ui.api(url,options);
    }});
  await repeat.assignments(published,{id:'class',status:'active',students:students.map(s=>({...s,eligible:s.id==='小青'}))});
  await walkView(published).find(n=>n.tagName==='BUTTON'&&n.textContent==='查看班级报告').click();
  const form=published.querySelector('.report-follow form'),confirm=form.querySelector('[name=suitableConfirmed]');
  assert.ok(confirm.required);assert.equal(confirm.checked,false);
  confirm.checked=true;
  await walkView(form).find(n=>n.textContent==='清空选择').click();
  assert.equal(confirm.checked,false);
  await walkView(form).find(n=>n.textContent==='恢复建议名单').click();
  assert.deepEqual(form.querySelectorAll('input[name=student]').map(n=>n.value),['小青']);
  await walkView(published).find(n=>n.tagName==='BUTTON'&&n.textContent==='有进步 1 人').click();
  assert.equal(published.querySelector('.follow-filter button').hidden,true);
  assert.equal(writes.length,0);
  await form.work({title:'再练一次',note:'问候',suitableConfirmed:'yes'});
  assert.deepEqual(writes[0].studentIds,['小青']);assert.equal(writes[0].sourceTaskId,'original');
  assert.equal(writes[0].suitableConfirmed,true);assert.equal(writes[0].note,'问候');
  assert.deepEqual(writes[0].activityIds,['a']);
});
