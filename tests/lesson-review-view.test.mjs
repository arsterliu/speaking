import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonReview} from '../server/lesson-review.mjs';
import {createLessonReview} from '../public/lesson-review-view.js';
import {lessonReviewFixture} from './helpers/lesson-review.mjs';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
const el=(...args)=>new ViewNode(...args),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
function setup(t){const previous=globalThis.document;globalThis.document={};t.after(()=>{globalThis.document=previous;});const {row,feedback}=lessonReviewFixture();return {row,feedback,view:{...row.public_view,feedback,learningReview:lessonReview(row,feedback)}};}
const click=(root,label)=>walkView(root).find(n=>n.tagName==='BUTTON'&&n.textContent===label).click();
test('缺少目标证据时展示实际表达，点击复习词只打开对应反馈',t=>{
  const {view}=setup(t),state={};
  Object.assign(view.learningReview,{goals:[],total:0,completed:0});
  const root=createLessonReview(ui,{view,state,onRehearse:()=>assert.fail()});
  assert.equal(root.querySelector('.lesson-counts'),null);
  assert.match(root.querySelector('.lesson-result-facts').textContent,/语音 \d+ 次/);
  assert.equal(root.querySelectorAll('.lesson-word-links button').length,1);
  click(root,'football');
  assert.equal(state.tab,'sentences');assert.ok(state.open.has('a3'));assert.ok(state.expanded.has('words-a3'));
  assert.ok(document.activeElement.closest('.lesson-words').open);
  assert.match(document.activeElement.closest('.lesson-sentence').textContent,/football.*建议再练/);
  assert.equal(createLessonReview(ui,{view,teacher:true}).querySelector('.lesson-word-links'),null);
});
test('没练到或只遇到识别失败的目标仍显示进度，不在学生或老师回顾里建议补练',t=>{
  const {row,view}=setup(t);
  row.state={resultVersion:1,completedGoals:[],skipped:[],helpHistory:[],
    attempts:[{id:'error',target:'welcome',technicalError:'ASR_UNCERTAIN',inputMode:'audio'}]};
  view.learningReview=lessonReview(row,[]);
  view.goalPractice={sourceSessionId:'original',targets:[],canStart:true};
  const start=el('button',{},'再练整个情境');
  const student=createLessonReview(ui,{view,onGoalPractice:()=>assert.fail(),actions:[start]});
  assert.ok(student.contains(start));
  assert.match(student.textContent,/没有需要单独复习的目标/);
  for(const root of [student,createLessonReview(ui,{view,teacher:true})]){
    assert.match(root.textContent,/0 \/ 6/);
    assert.match(root.textContent,/处理未成功 · 暂不评价/);
    assert.match(root.textContent,/尚未尝试/);
    assert.equal(root.querySelector('.goal-recommendation'),null);
    assert.equal(root.querySelector('.lesson-next').querySelectorAll('article').length,0);
    assert.doesNotMatch(root.textContent,/只练这个目标|再练这个目标/);
  }
});
test('优先只练已到达的目标，保留后续进步和原始证据，切换情境须明确点击',async t=>{
  const {view}=setup(t),target=view.learningReview.goals.find(g=>g.category==='assisted');
  const recorded=[],variant={id:'drink-choice-v1',titleZh:'饮料选择',contextZh:'选一种饮料并道谢。'};
  const item={goalId:target.id,variant};
  view.goalPractice={sourceSessionId:'original',canStart:true,targets:[item]};
  const draw=()=>createLessonReview(ui,{view,onGoalPractice:(...args)=>recorded.push(args)});
  const first=draw();
  assert.match(first.querySelector('.goal-recommendation').textContent,/只练这个目标/);
  assert.equal(recorded.length,0);
  await click(first,'只练这个目标');
  assert.deepEqual(recorded,[[target.id,undefined]]);
  item.latest='independent';
  const changed=draw();
  assert.match(changed.textContent,/后来再练 · 独立开口完成/);
  assert.match(changed.textContent,/提示后开口完成/);
  assert.match(changed.querySelector('.goal-recommendation').textContent,/选一种饮料并道谢/);
  assert.equal(changed.querySelector('.goal-recommendation').querySelector('h3').textContent,variant.titleZh);
  await click(changed,'换个情境试试');
  assert.deepEqual(recorded.at(-1),[target.id,variant.id]);
  item.variantIndependent=true;
  assert.equal(draw().querySelector('.goal-recommendation'),null);
  for(const node of [createLessonReview(ui,{view,teacher:true}),createLessonReview(ui,{view})]){
    assert.doesNotMatch(node.textContent,/只练这个目标|换个情境试试|再练这个目标/);
  }
});
test('只有指定的复练才显示本次是否计入老师布置的目标',t=>{
  const {view}=setup(t),target=view.learningReview.goals.find(g=>g.category==='typed');
  view.rehearsal={kind:'goal',goalId:target.id};
  view.learningReview={...view.learningReview,scope:'goal',goals:[target]};
  const draw=()=>createLessonReview(ui,{view}).textContent;
  assert.match(draw(),/只记录本次目标/);
  view.assignmentCredited=false;
  assert.match(draw(),/这次没有计入老师布置的练习/);
  view.assignmentCredited=true;
  assert.match(draw(),/老师布置的目标已完成/);
  assert.doesNotMatch(createLessonReview(ui,{view,teacher:true}).textContent,/老师布置的目标已完成/);
});
test('新情境回顾区分重练当前情境和回到原情境，保持同一沟通目标',async t=>{
  const {view}=setup(t),target=view.learningReview.goals.find(g=>g.category==='assisted');
  const variant={id:'listening',titleZh:'向老师请教听力困难',contextZh:'听录音时跟不上语速。'};
  view.rehearsal={kind:'goal',goalId:target.id,variant};
  view.learningReview={...view.learningReview,scope:'goal',goals:[{...target,title:variant.titleZh}]};
  view.goalPractice={sourceSessionId:'original',canStart:true,targets:[{goalId:target.id,variant}]};
  const calls=[],root=createLessonReview(ui,{view,onGoalPractice:(...args)=>calls.push(args)});
  assert.doesNotMatch(root.textContent,/试试新情境|换个情境试试/);
  const suggestion=root.querySelector('.goal-recommendation');
  assert.match(suggestion.textContent,/上次用了提示/);
  await click(suggestion,'再练这个情境');
  await click(root,'回到原情境练习');
  assert.deepEqual(calls,[[target.id,variant.id],[target.id,undefined]]);
});
test('学生教师共用证据，目标可直达整句反馈，切换内容不触发练习',t=>{
  const {view}=setup(t),state={},action=el('a',{href:'/learn'},'回到我的练习');
  const root=createLessonReview(ui,{view,state,actions:[action]});
  assert.match(root.textContent,/5 \/ 6/);assert.match(root.textContent,/独立开口/);assert.match(root.textContent,/提示后/);assert.match(root.textContent,/打字完成/);
  const order=walkView(root);
  assert.ok(order.indexOf(root.querySelector('.lesson-counts'))<order.indexOf(root.querySelector('.lesson-next')));
  assert.ok(order.indexOf(root.querySelector('.lesson-next'))<order.indexOf(root.querySelector('.lesson-goal')));
  const priorities=walkView(root.querySelector('.lesson-next')).filter(n=>n.tagName==='H4');
  assert.equal(priorities[0].textContent,view.learningReview.goals.find(g=>!g.completed).title);
  click(root,'查看对应表达');assert.equal(state.tab,'sentences');assert.equal(root.querySelector('details').open,true);assert.ok(root.contains(action));
  assert.match(root.textContent,/整段发音参考/);assert.match(root.textContent,/语法分数或课时总分/);assert.match(root.textContent,/I like playing football/);
  click(root,'打字');assert.equal(root.querySelectorAll('.lesson-sentence').length,1);assert.doesNotMatch(root.textContent,/整段发音参考/);assert.match(root.textContent,/不评价发音和流畅度/);
  const teacher=createLessonReview(ui,{view,teacher:true});assert.match(teacher.textContent,/5 \/ 6/);assert.match(teacher.textContent,/重新打开班级报告/);
});
test('无建议不宣称语言正确，未评测不零分；迟到结果保留当前页和展开项',t=>{
  const {view,row,feedback}=setup(t);row.state.languageReview=null;view.learningReview=lessonReview(row,feedback);
  const state={tab:'sentences',filter:'all',open:new Set(['a2'])};let root=createLessonReview(ui,{view,state});
  assert.match(root.textContent,/尚未生成语言表达建议/);assert.match(root.textContent,/发音反馈正在准备/);
  Object.assign(feedback[2],{status:'succeeded',accuracy:77,fluency:80,words:[]});view.learningReview=lessonReview(row,feedback);root=createLessonReview(ui,{view,state});
  assert.equal(root.querySelector('[data-attempt-index="2"]').open,true);assert.equal(state.tab,'sentences');assert.match(root.querySelector('[data-attempt-index="2"]').textContent,/77.0/);
});
