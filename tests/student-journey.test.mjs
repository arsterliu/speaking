import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningViews} from '../public/workspace-learning.js';
import {readTaskActivities} from '../server/learning-activities.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

test('学生首页继续优先，已完成收起；角色说明随选择更新，继续使用原会话',async t=>{
  let learning;const previous=new Map(['document','window','location'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{learning?.clear();for(const [key,d]of previous)if(d)Object.defineProperty(globalThis,key,d);else delete globalThis[key];});
  const visits=[],posts=[];globalThis.document={addEventListener(){}};globalThis.window={addEventListener(){}};globalThis.location={pathname:'/learn',search:'',assign:url=>visits.push(url)};
  const task=(id,completed=false,activeSessionId=null)=>({id,title:id,className:'练习班',courseTitle:'做客',status:'active',courseStatus:'active',classStatus:'active',enrollmentStatus:'active',availability:{canStart:true,canContinue:true},progress:{completed,completedActivities:completed?1:0,totalActivities:1,nextActivityId:completed?null:'scene',activities:[{id:'scene',title:'做客',completed,activeSessionId,ready:true,blockedBy:[],roles:[{id:'host',nameZh:'主人',relationshipZh:'接待客人',goals:['欢迎客人','提供饮料']},{id:'guest',nameZh:'客人',goals:['回应问候']}]}]}});
  const tasks=[{...task('已收回'),status:'withdrawn'},task('已完成',true),task('待开始'),task('接着练',false,'existing'),task('已完成但正在重练',true,'retry')];
  const el=(...args)=>new ViewNode(...args),main=el('main');
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),
    field:(label,name,{choices,...attrs}={})=>el('label',{},label,el(choices?'select':'input',{name,...attrs},...(choices??[]).map(([value,text])=>el('option',{value},text)))),
    current:()=>({tenant:{id:'alpha'}}),dateText:()=>'',api:async(path,options)=>{if(options?.method==='POST'){posts.push(options.body);return{id:'new'};}return{enabled:true,tasks,records:[]};}};
  learning=createLearningViews(ui);await learning.learner(main);
  const groups=main.children.filter(n=>n.dataset?.taskGroup);
  assert.deepEqual(groups.map(g=>g.dataset.taskGroup),['resume','pending','completed','paused']);
  assert.match(main.querySelector('.learner-progress').textContent,/2 \/ 4 项/);
  assert.equal(main.querySelector('.learner-progress progress').max,4);
  assert.equal(groups[3].querySelector('.learning-start-action'),null);
  assert.match(groups[3].textContent,/已收回/);
  assert.ok(main.children.indexOf(main.querySelector('.learning-device-link'))>main.children.indexOf(groups[1]));
  assert.match(groups[0].textContent,/接着练/);assert.match(groups[0].textContent,/已完成但正在重练/);assert.equal(groups[2].open,false);
  const resume=walkView(groups[0]).find(n=>n.tagName==='BUTTON'&&n.textContent==='继续练习');await resume.click();
  assert.equal(visits[0],'/learn?session=existing');assert.equal(posts.length,0);
  const rolePanel=groups[1].querySelector('details'),select=rolePanel.querySelector('select');assert.equal(rolePanel.open,false);
  const start=walkView(rolePanel).find(n=>n.tagName==='BUTTON'&&n.textContent==='开始练习');assert.equal(start.disabled,true);
  assert.equal(rolePanel.querySelectorAll('[aria-pressed]').length,2);
  select.value='host';select.listeners.change();assert.equal(start.disabled,false);assert.match(rolePanel.textContent,/你扮演主人.*欢迎客人、提供饮料/);
  select.value='guest';select.listeners.change();assert.match(rolePanel.querySelector('.role-task-brief').textContent,/回应问候/);assert.doesNotMatch(rolePanel.querySelector('.role-task-brief').textContent,/提供饮料/);
  await start.click();assert.equal(posts[0].roleId,'guest');assert.equal(visits[1],'/learn?session=new');
  const progress=tasks[3].progress;
  progress.totalActivities=2;
  progress.activities.unshift({...progress.activities[0],id:'earlier',title:'之前的情境',completed:true,activeSessionId:null});
  main.replaceChildren();await learning.learner(main);
  const card=main.querySelector('.is-resumable');
  assert.match(card.querySelector('.learning-path-step').textContent,/继续练习/);
  assert.match(card.querySelector('details').textContent,/其他情境.*之前的情境/);
  assert.equal(posts.length,1);
});

test('角色说明只返回可扮演人物和目标名称，不泄露范本答案',async()=>{
  const pkg=visitingScene();const rows=await readTaskActivities({query:async()=>({rows:[{id:'scene',definition:{kind:'oral',packageSource:JSON.stringify(pkg)}}]})},'tenant','task');
  assert.equal(rows[0].roles.length,pkg.roles.filter(r=>r.playable).length);
  for(const role of rows[0].roles){
    assert.deepEqual(role.goals,pkg.turns.filter(t=>t.speakerRoleId===role.id).map(t=>t.goal.labelZh));
    assert.equal(role.openingTurns,pkg.turns.findIndex(t=>t.speakerRoleId===role.id));
    assert.deepEqual(Object.keys(role).sort(),['goals','id','nameZh','openingTurns','relationshipZh']);
  }
});
