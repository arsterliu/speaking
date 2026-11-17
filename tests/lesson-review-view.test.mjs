import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonReview} from '../server/lesson-review.mjs';
import {createLessonReview} from '../public/lesson-review-view.js';
import {lessonReviewFixture} from './helpers/lesson-review.mjs';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
const el=(...args)=>new ViewNode(...args),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
function setup(t){const previous=globalThis.document;globalThis.document={};t.after(()=>{globalThis.document=previous;});const {row,feedback}=lessonReviewFixture();return {row,feedback,view:{...row.public_view,feedback,learningReview:lessonReview(row,feedback)}};}
const click=(root,label)=>walkView(root).find(n=>n.tagName==='BUTTON'&&n.textContent===label).click();
test('学生教师共用证据，目标可直达整句反馈，切换内容不触发练习',t=>{
  const {view}=setup(t),state={},action=el('a',{href:'/learn'},'回到我的练习');
  const root=createLessonReview(ui,{view,state,actions:[action]});
  assert.match(root.textContent,/5 \/ 6/);assert.match(root.textContent,/独立开口/);assert.match(root.textContent,/提示后/);assert.match(root.textContent,/打字完成/);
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
