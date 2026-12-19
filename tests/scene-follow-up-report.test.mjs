import test from 'node:test';
import assert from 'node:assert/strict';
import {completionEvidence} from '../server/practice-results.mjs';
import {lessonReview} from '../server/lesson-review.mjs';
import {createLessonReview} from '../public/lesson-review-view.js';
import {goalResultLabel,goalAnswerParts} from '../public/practice-results.js';
import {summarizeLearningReport} from '../server/learning-feedback.mjs';
import {ViewNode, walkView} from './helpers/view-dom.mjs';

const goal = {id:'gift', labelZh:'道谢并说出对礼物的感受'};
function fixture(first='audio',second='audio') {
  const firstTurn = {id:'a',target:goal.id,inputMode:first,transcript:'Thanks!',informationComplete:false,
    goalEvidence:[],response:{recovery:{kind:'scene_follow_up'},text:'What do you think of them?'}};
  const secondTurn = {id:'b',target:goal.id,inputMode:second,transcript:'I like them!',informationComplete:true,
    goalEvidence:[{goalId:goal.id,priorAttemptId:firstTurn.id,informationComplete:true,oralEvidence:true,unprompted:false,helpIds:[]}]};
  return {state:{attempts:[firstTurn,secondTurn],resultVersion:1,completedGoals:[goal.id],helpHistory:[]},
    public_view:{status:'completed',completionEvidence:[{id:goal.id,title:goal.labelZh}]}};
}

test('追问后分两次完成只计一次引导后开口，分数和表达建议绑定各自录音，不增加主动求助',()=>{
  const row=fixture(),before=structuredClone(row);
  const [outcome]=completionEvidence(row.state,[goal]);
  assert.equal(outcome.result,'assisted');
  assert.equal(outcome.help,0);
  assert.equal(goalResultLabel(outcome),'追问后补充完成');
  assert.deepEqual(goalAnswerParts(outcome).map(e=>e.text),['Thanks!','I like them!']);
  assert.deepEqual(outcome.evidence,[
    {attemptId:'a',text:'Thanks!',inputMode:'audio'},
    {attemptId:'b',text:'I like them!',inputMode:'audio',priorAttemptId:'a'}
  ]);
  assert.deepEqual(row,before);
  row.state.languageReview={status:'ready',items:[{attemptId:'a',kind:'natural',original:'Thanks!',better:'Thanks a lot!'}]};
  const review=lessonReview(row,[{attemptId:'b',accuracy:89,fluency:92,status:'succeeded'}]);
  assert.equal(review.goals[0].basisAttemptId,'b');
  assert.equal(review.completed,1);
  assert.equal(review.counts.assisted,1);
  assert.equal(review.counts.independent,0);
  assert.deepEqual(review.sentences.map(s=>[s.communication,s.achievedGoals.length,s.pronunciation.status,s.suggestions.length]),
    [['partial',0,'not_requested',1],['confirmed',1,'succeeded',0]]);
  assert.equal(review.coverage.spoken,2);
  assert.equal(review.coverage.obtained,1);
});

test('混合输入不能靠最后一次语音升级成口语，纯文字归为打字，完整重说独立归因',()=>{
  for(const [a,b,category] of [['text','audio','unverified'],['audio','text','unverified'],['text','text','typed']]){
    const row=fixture(a,b);
    assert.equal(completionEvidence(row.state,[goal])[0].result,'unverified');
    assert.equal(lessonReview(row).goals[0].category,category);
    const result={...row.public_view,learningReview:lessonReview(row),outcome:{spoken:1,skipped:0,help:0}};
    const report=summarizeLearningReport([{studentId:'student',status:'completed',startedAt:new Date(0),result}]);
    assert.equal(report.goalProgress[0].counts[category],1);
  }
  const row=fixture(),last=row.state.attempts[1],proof=last.goalEvidence[0];
  proof.unprompted=true;
  assert.equal(completionEvidence(row.state,[goal])[0].result,'assisted');
  delete proof.priorAttemptId;
  last.transcript='Thanks! I like them!';
  const review=lessonReview(row);
  assert.equal(review.goals[0].category,'independent');
  assert.deepEqual(review.goals[0].evidence.map(e=>e.attemptId),['b']);
  assert.equal(review.sentences[0].communication,'not_confirmed');
});

test('拒绝跨目标、非相邻、失败或未追问的前句，不能拿补充半句当作独立依据',()=>{
  for(const change of [
    ([first])=>{first.target='another';},
    ([first])=>{first.technicalError='ASR_UNCERTAIN';},
    ([first])=>{first.response.recovery.kind='goal_unconfirmed';},
    ([first])=>{first.understanding={intent:'help'};},
    attempts=>attempts.splice(1,0,{id:'gap',target:goal.id}),
    attempts=>attempts.shift()
  ]){
    const row=fixture();
    change(row.state.attempts);
    const review=lessonReview(row);
    assert.equal(review.goals[0].category,'unverified');
    assert.deepEqual(review.goals[0].evidence,[]);
    assert.equal(review.goals[0].basisAttemptId,null);
    assert.ok(review.sentences.every(s=>s.communication!=='confirmed'));
  }
});

test('师生回顾同时显示两句，查看两次表达能定位首句并打开两张逐句反馈卡片',t=>{
  const previous=globalThis.document;
  globalThis.document={};
  t.after(()=>{globalThis.document=previous;});
  const row=fixture();
  const view={...row.public_view,learningReview:lessonReview(row),goalPractice:{targets:[{goalId:goal.id}]}};
  const el=(...args)=>new ViewNode(...args);
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
  for(const teacher of [false,true]){
    const root=createLessonReview(ui,{view,teacher,onGoalPractice:()=>assert.fail()});
    assert.match(root.textContent,/追问后补充完成/);
    assert.doesNotMatch(root.textContent,/上次用了提示|求助后完成|提示后开口/);
    assert.deepEqual(root.querySelectorAll('blockquote').map(n=>n.textContent),['Thanks!','I like them!']);
    walkView(root).find(n=>n.tagName==='BUTTON'&&n.textContent==='查看两次表达').click();
    const cards=root.querySelectorAll('.lesson-sentence');
    assert.ok(cards.length===2&&cards.every(c=>c.open));
    assert.equal(globalThis.document.activeElement,cards[0].querySelector('summary'));
    assert.match(cards[0].textContent,/部分意思/);
    assert.match(cards[1].textContent,/和上一次表达合起来/);
  }
});
