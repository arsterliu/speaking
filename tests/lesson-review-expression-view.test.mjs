import test from 'node:test';
import assert from 'node:assert/strict';
import {createLessonReview} from '../public/lesson-review-view.js';
import {ViewNode} from './helpers/view-dom.mjs';

const el=(...args)=>new ViewNode(...args);
const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s)};
const first='I keep spelling words wrong.',reply='It really gets me down.';
const question='How does that make you feel?';

function fixture({done=true,latest}={}) {
  const goal={id:'share',title:'谈谈英语学习',completed:done,category:done?'assisted':'incomplete',
    basisAttemptId:done?'answer':null,
    evidence:done?[{attemptId:'first',text:first,inputMode:'audio'},
      {attemptId:'answer',priorAttemptId:'first',text:reply,inputMode:'audio'}]:[],
    expression:{firstAttemptId:'first',points:['经常拼错单词'],question,focus:'沮丧的感受',
      ...(done?{replyAttemptId:'answer'}:{})}};
  const sentence=(id,text,communication)=>({id,text,communication,inputMode:'audio',targetId:goal.id,
    targetTitle:goal.title,suggestions:[],pronunciation:{status:'not_requested'},
    achievedGoals:communication==='confirmed'?[{id:goal.id,title:goal.title}]:[]});
  // A prior retry with identical text must not win over the evidence IDs.
  const sentences=[sentence('retry',first,'not_confirmed'),sentence('first',first,done?'partial':'not_confirmed')];
  if(done)sentences.push(sentence('answer',reply,'confirmed'));
  return {status:done?'completed':'stopped',goalPractice:{targets:[{goalId:goal.id,latest}]},
    learningReview:{scope:'session',goals:[goal],sentences,completed:Number(done),total:1,
      counts:{independent:0,assisted:Number(done),typed:0,incomplete:Number(!done)},
      language:{status:'not_generated'},coverage:{spoken:sentences.length,written:0,obtained:0,pending:0,unavailable:0,notSent:sentences.length}}};
}

function render(t,view,{teacher=false,readOnly=false,reviewHref}={}) {
  const previous=globalThis.document;
  globalThis.document={};
  t.after(()=>{globalThis.document=previous;});
  const calls=[];
  const root=createLessonReview(ui,{view,teacher,reviewHref,onGoalPractice:readOnly?null:(...args)=>calls.push(args)});
  return {root,calls};
}

for(const teacher of [false,true])test(`${teacher?'教师':'学生'}回顾按顺序展示已表达要点、伙伴追问与补答，联动两句实际证据`,t=>{
  const {root,calls}=render(t,fixture(),{teacher});
  const panel=root.querySelector('.lesson-goal');
  assert.deepEqual(panel.querySelectorAll('.lesson-expression-label strong').map(n=>n.textContent),
    ['经常拼错单词','沮丧的感受']);
  assert.deepEqual(panel.querySelectorAll('blockquote').map(n=>n.textContent),[first,reply]);
  assert.equal(panel.querySelector('.lesson-partner-question [lang=en]').textContent,question);
  assert.match(panel.textContent,/已表达.*经常拼错单词.*伙伴追问.*追问后补充.*沮丧的感受/u);
  assert.match(root.querySelector('.lesson-next').textContent,/经常拼错单词.*沮丧的感受/u);
  if(teacher)assert.doesNotMatch(root.textContent,/只练这个目标|再练这个目标/u);
  else {
    const recommendation=root.querySelector('.goal-recommendation');
    assert.match(recommendation.textContent,/主动.*沮丧的感受/u);
    const button=recommendation.querySelector('button');
    assert.equal(button.textContent,'只练这个目标');
    button.click();
  }
  panel.querySelectorAll('button').find(b=>b.textContent==='查看两次表达').click();
  const [retry,original,followUp]=root.querySelectorAll('.lesson-sentence');
  assert.deepEqual([retry.open,original.open,followUp.open],[false,true,true]);
  assert.equal(document.activeElement,original.querySelector('summary'));
  assert.match(original.textContent,/经常拼错单词.*沮丧的感受/u);
  assert.equal(original.querySelector('.lesson-partner-question [lang=en]').textContent,question);
  assert.match(followUp.textContent,/补充.*沮丧的感受/u);
  assert.equal(root.querySelectorAll('.lesson-partner-question').length,1);
  assert.deepEqual(calls,teacher?[]:[['share',undefined]]);
});

test('后续复练只有分类时保留原课证据，不把原课追问或要点当成最近的建议依据',t=>{
  const {root}=render(t,fixture({latest:'assisted'}));
  assert.match(root.querySelector('.lesson-goal').textContent,/伙伴追问.*后来再练/u);
  for(const selector of ['.goal-recommendation','.lesson-next']){
    const next=root.querySelector(selector).textContent;
    assert.match(next,/最近一次.*引导/u);
    assert.doesNotMatch(next,/伙伴追问|How does|经常拼错单词|沮丧|分两次|上次用了提示/u);
  }
});

test('伙伴追问后尚未补答，只展示已有表达、待补充要点和对应一句',t=>{
  const {root,calls}=render(t,fixture({done:false}));
  const panel=root.querySelector('.lesson-goal');
  assert.deepEqual(panel.querySelectorAll('blockquote').map(n=>n.textContent),[first]);
  assert.match(panel.textContent,/还没完成.*已表达.*伙伴追问.*还可以补充.*沮丧的感受/u);
  assert.doesNotMatch(panel.textContent,/追问后补充完成|查看两次表达/u);
  assert.match(root.querySelector('.goal-recommendation').textContent,/经常拼错单词.*沮丧的感受/u);
  panel.querySelectorAll('button').find(b=>b.textContent==='查看对应表达').click();
  const [retry,original]=root.querySelectorAll('.lesson-sentence');
  assert.equal(retry.open,false);
  assert.equal(original.open,true);
  assert.equal(original.querySelector('.lesson-partner-question [lang=en]').textContent,question);
  assert.deepEqual(calls,[]);
});

const variant={id:'club',titleZh:'在英语角介绍自己的困难',contextZh:'和新认识的同学聊英语学习。'};
const afterRepeat=[
  {sessionId:'original',stage:'lesson',result:'assisted',followUp:true},
  {sessionId:'solo',stage:'repeat',result:'independent'}
];
const afterChange=[...afterRepeat,{sessionId:'club-solo',stage:'variant',result:'independent'}];
const afterQuestion=[...afterChange,{sessionId:'club-help',stage:'variant',result:'assisted',followUp:true}];
const reviewHref=id=>`/learn?session=${id}`;

test('隔时回顾说明经过的天数和实际结果，重试后说出不写成第一次就说出',t=>{
  for(const [result,progress,expected] of [
    ['independent',afterRepeat,/这次你独立说出来了/u],
    ['retried',afterRepeat,/再试之后.*独立/u],
    ['assisted',afterQuestion,/追问后补充完成/u]
  ]){
    const view=progressFixture(progress,true);
    view.delayedReview={days:2,result};
    const {root}=render(t,view);
    const heading=root.querySelector('.lesson-review-heading');
    assert.match(heading.textContent,/隔了 2 天再练/u);
    assert.match(heading.querySelector('h2').textContent,expected);
    assert.doesNotMatch(heading.textContent,/第一次就|已经掌握|记住了/u);
    assert.doesNotMatch(render(t,view,{teacher:true}).root.textContent,/隔了 2 天/u);
  }
});

function progressFixture(progress,focused=false) {
  const last=progress.at(-1),view=fixture({latest:last.result});
  view.id=focused?last.sessionId:'original';
  view.goalPractice.sourceSessionId='original';
  Object.assign(view.goalPractice.targets[0],{variant,progress,
    variantIndependent:progress.some(s=>s.stage==='variant'&&s.result==='independent')});
  if(!focused)return view;
  const changed=last.stage==='variant',data=view.learningReview,goal=data.goals[0];
  view.rehearsal={kind:'goal',sourceSessionId:'original',goalId:goal.id,...(changed?{variant}:{})};
  data.scope='goal';
  if(changed)goal.title=variant.titleZh;
  if(last.followUp){
    goal.expression={...goal.expression,points:['说英语时紧张'],question:'What makes you nervous?',focus:'担心会说错'};
    const texts=['I get nervous speaking English.','I worry about making mistakes.'];
    goal.evidence.forEach((e,i)=>{e.text=texts[i];});
    data.sentences=data.sentences.slice(-2).map((s,i)=>({...s,text:texts[i],targetTitle:goal.title,
      achievedGoals:i?[{id:goal.id,title:goal.title}]:[]}));
    Object.assign(data.coverage,{spoken:2,notSent:2});
    return view;
  }
  const text=changed?'I feel nervous when I speak English.':`${first} ${reply}`;
  Object.assign(goal,{category:'independent',basisAttemptId:'solo-answer',expression:undefined,
    evidence:[{attemptId:'solo-answer',inputMode:'audio',text}]});
  data.sentences=[{...data.sentences.at(-1),id:'solo-answer',text,targetTitle:goal.title,
    achievedGoals:[{id:goal.id,title:goal.title}]}];
  Object.assign(data.counts,{independent:1,assisted:0});
  Object.assign(data.coverage,{spoken:1,notSent:1});
  return view;
}

function checkReviewLinks(panel,calls,ids) {
  const links=panel.querySelectorAll('a');
  assert.deepEqual(links.map(a=>a.getAttribute('href')),ids.map(reviewHref));
  for(const link of links){
    assert.match(link.getAttribute('aria-label'),/回顾/u);
    link.click();
  }
  assert.deepEqual(calls,[]);
}

test('原情境复练页从追问后补充到本次独立，可回看原课并单独选择换情境',t=>{
  const {root,calls}=render(t,progressFixture(afterRepeat,true),{reviewHref});
  const panel=root.querySelector('.lesson-review-heading .lesson-growth');
  assert.match(panel.querySelector('h3').textContent,/分两次.*独立/u);
  assert.match(panel.querySelector('ol').textContent,/原课时.*追问后补充.*本次.*原情境.*独立/u);
  assert.equal(root.querySelector('.lesson-goal .lesson-growth'),null);
  checkReviewLinks(panel,calls,['original']);
  const recommendation=root.querySelector('.goal-recommendation');
  assert.ok(recommendation.textContent.includes(variant.titleZh));
  recommendation.querySelector('button').click();
  assert.deepEqual(calls,[['share',variant.id]]);
});

for(const focused of [false,true])test(`${focused?'换情境复练':'原课'}回顾按顺序展示两个情境独立完成，链接仅指向其他回顾`,t=>{
  const {root,calls}=render(t,progressFixture(afterChange,focused),{reviewHref});
  const panel=root.querySelector(focused?'.lesson-review-heading .lesson-growth':'.lesson-goal .lesson-growth');
  assert.equal(root.querySelectorAll('.lesson-growth').length,1);
  assert.match(panel.querySelector('h3,h5').textContent,/原情境.*新情境.*独立/u);
  const rows=panel.querySelectorAll('li');
  assert.equal(rows.length,3);
  assert.match(rows[0].textContent,/原课时.*追问后补充/u);
  assert.match(rows[1].textContent,/原情境.*独立/u);
  assert.match(rows[2].textContent,focused?/本次.*新情境.*独立/u:/最近.*新情境.*独立/u);
  assert.ok(rows[2].textContent.includes(variant.titleZh));
  assert.equal(rows[focused?2:0].querySelector('a'),null);
  assert.match(root.querySelector('.lesson-badge').textContent,focused?/独立/u:/追问后补充/u);
  assert.equal(root.querySelector('.goal-recommendation'),null);
  checkReviewLinks(panel,calls,focused?['original','solo']:['solo','club-solo']);
});

test('学生只读回顾保留练习变化和回顾链接，不能发起复练',t=>{
  const {root,calls}=render(t,progressFixture(afterRepeat),{readOnly:true,reviewHref});
  const panel=root.querySelector('.lesson-growth');
  assert.match(panel.textContent,/原课时.*追问后补充.*最近.*原情境.*独立/u);
  checkReviewLinks(panel,calls,['solo']);
  assert.equal(root.querySelector('.goal-recommendation'),null);
  assert.doesNotMatch(root.textContent,/换个情境|再练这个目标|只练这个目标/u);
});

test('教师回顾只展示当次证据，不进入学生复练记录或操作',t=>{
  const {root,calls}=render(t,progressFixture(afterRepeat),{teacher:true,reviewHref});
  assert.match(root.querySelector('.lesson-goal').textContent,/追问后补充/u);
  assert.equal(root.querySelector('.lesson-growth,.goal-recommendation,a'),null);
  assert.doesNotMatch(root.textContent,/换个情境|再练这个目标|只练这个目标/u);
  assert.deepEqual(calls,[]);
});

test('换情境后来又靠追问完成，原课保留独立记录，最新结果和推荐改为再练该情境',t=>{
  const {root,calls}=render(t,progressFixture(afterQuestion),{reviewHref});
  const panel=root.querySelector('.lesson-growth'),rows=panel.querySelectorAll('li');
  assert.equal(rows.length,4);
  assert.match(rows[2].textContent,/新情境.*独立/u);
  assert.match(rows[3].textContent,/最近.*新情境.*追问后补充/u);
  assert.doesNotMatch(panel.querySelector('h5').textContent+rows[3].textContent,/独立/u);
  checkReviewLinks(panel,calls,['solo','club-solo','club-help']);
  for(const selector of ['.goal-recommendation','.lesson-next']){
    const next=root.querySelector(selector).textContent;
    assert.ok(next.includes(variant.titleZh));
    assert.match(next,/最近.*追问/u);
    assert.doesNotMatch(next,/经常拼错单词|沮丧|How does/u);
  }
  const button=root.querySelector('.goal-recommendation button');
  assert.match(button.textContent,/再练.*情境/u);
  button.click();
  assert.deepEqual(calls,[['share',variant.id]]);
});

test('再次被追问的换情境复练页，建议只引用本次补充的要点',t=>{
  const {root,calls}=render(t,progressFixture(afterQuestion,true),{reviewHref});
  const panel=root.querySelector('.lesson-growth');
  assert.match(panel.querySelectorAll('li').at(-1).textContent,/本次.*新情境.*追问后补充/u);
  assert.doesNotMatch(panel.querySelector('h3').textContent,/独立/u);
  checkReviewLinks(panel,calls,['original','solo','club-solo']);
  const recommendation=root.querySelector('.goal-recommendation');
  assert.match(recommendation.textContent,/担心会说错/u);
  assert.match(root.querySelector('.lesson-next').textContent,/说英语时紧张.*担心会说错/u);
  assert.doesNotMatch(root.textContent,/经常拼错单词|沮丧|How does/u);
  recommendation.querySelector('button').click();
  assert.deepEqual(calls,[['share',variant.id]]);
});
