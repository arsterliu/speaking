import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningViews} from '../public/workspace-learning.js';
import {lessonReview} from '../server/lesson-review.mjs';
import {lessonReviewFixture} from './helpers/lesson-review.mjs';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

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
