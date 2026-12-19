import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningViews} from '../public/workspace-learning.js';
import {lessonReview} from '../server/lesson-review.mjs';
import {lessonReviewFixture} from './helpers/lesson-review.mjs';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

test('空白结束页仅能整课重新开始，保留原角色；已有进行中会话时直接继续',async t=>{
  const globals=new Map(['document','window','location'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));let learning;
  t.after(()=>{learning?.clear();for(const [k,d]of globals)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
  const posts=[],visits=[];globalThis.document={hidden:false,addEventListener(){},removeEventListener(){}};globalThis.window={addEventListener(){}};
  globalThis.location={pathname:'/learn',search:'',assign:url=>visits.push(url)};
  const el=(...a)=>new ViewNode(...a),main=el('main'),{row}=lessonReviewFixture();
  row.state={attempts:[],completedGoals:[],skipped:[],helpHistory:[],resultVersion:1};
  const view={...row.public_view,id:'empty',revision:1,taskId:'task',activityId:'scene',learnerRoleId:'guest',response:{text:'本次结束'},
    progress:{current:0,total:6},conversation:[],outcome:{spoken:0},feedback:[],availability:{canStart:true,canContinue:true},
    goalPractice:{sourceSessionId:'empty',canStart:true,targets:[]},learningReview:lessonReview(row,[]),
    taskProgress:{activities:[{id:'scene',ready:true,roles:[{id:'guest',nameZh:'客人'}]}]}};
  const request=async(path,opts)=>{
    if(opts?.method==='POST'){posts.push(opts.body);return {id:'started'};}
    return structuredClone(view);
  };
  learning=createLearningViews({el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),current:()=>({}),notice(){}});
  await learning.practice(main,request,view.id,false,false);
  assert.doesNotMatch(main.textContent,/只练这个目标|再练这个目标|换个情境试试/);
  assert.equal(posts.length,0);
  const button=main.querySelector('.learning-start-action');
  assert.equal(button.textContent,'再练整个情境');await button.click();
  assert.equal(posts.length,1);assert.equal(posts[0].retry,undefined);assert.equal(posts[0].roleId,'guest');
  assert.equal(posts[0].activityId,'scene');assert.deepEqual(visits,['/learn?session=started']);
  Object.assign(view.goalPractice,{canStart:false,resumeId:'started'});
  learning.clear();main.replaceChildren();
  await learning.practice(main,request,view.id,false,false);
  assert.equal(main.querySelectorAll('.learning-start-action').length,0);
  assert.equal(walkView(main).find(n=>n.textContent==='继续正在进行的练习'&&n.tagName==='A').href,'/learn?session=started');
  assert.equal(posts.length,1);
});

test('正式学生结束页接入回顾，异步反馈刷新保留逐句页、展开状态及键盘焦点',async t=>{
  const globals=new Map(['document','window','location','setInterval','clearInterval'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));let learning;
  t.after(()=>{learning?.clear();for(const [k,d]of globals)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
  const ticks=[],requests=[];globalThis.document={hidden:false,addEventListener(){},removeEventListener(){}};globalThis.window={addEventListener(){}};
  globalThis.location={pathname:'/learn',assign(){throw Error('阅读回顾不得开始新练习');}};globalThis.setInterval=fn=>(ticks.push(fn),ticks.length);globalThis.clearInterval=()=>{};
  const el=(...a)=>new ViewNode(...a),main=el('main'),{row,feedback}=lessonReviewFixture();
  const view={...row.public_view,id:'review',revision:1,taskId:'task',response:{text:'本次结束'},progress:{current:6,total:6},conversation:[],feedback,availability:{canStart:false},completionEvidence:[],learningReview:lessonReview(row,feedback)};
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),current:()=>({}),notice(){}};
  learning=createLearningViews(ui);await learning.practice(main,async(path,opts)=>{requests.push({path,opts});return structuredClone(view);},'review',false,false);
  assert.ok(main.querySelector('.lesson-review'));assert.match(main.querySelector('.lesson-review').textContent,/5 \/ 6/);
  await walkView(main).find(n=>n.tagName==='BUTTON'&&n.textContent==='逐句反馈 · 6').click();
  const detail=main.querySelector('[data-attempt-index="2"]');detail.open=true;detail.dispatchEvent({type:'toggle'});detail.querySelector('summary').focus();
  Object.assign(feedback[2],{status:'succeeded',accuracy:72,fluency:81,words:[]});view.learningReview=lessonReview(row,feedback);
  await ticks[0]();const updated=main.querySelector('[data-attempt-index="2"]');
  assert.equal(updated.open,true);assert.match(updated.textContent,/72.0/);assert.equal(document.activeElement,updated.querySelector('summary'));
  assert.ok(requests.every(r=>!r.opts?.method));assert.equal(main.querySelectorAll('.lesson-review').length,1);
});
