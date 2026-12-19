import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {attachDelayedReviews,summarizeLearningReport} from '../server/learning-feedback.mjs';
import {completionEvidence} from '../server/practice-results.mjs';
import {lessonReview} from '../server/lesson-review.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {seedHistoricalCourse,seedLearning} from './helpers/learning.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';
import {visitingDrinks} from './helpers/visiting-drinks.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider} from '../server/providers.mjs';

const day=86400000,goalId='drinks-2';
function record(studentId,at,kind,{source,role='guest',activity='visit',version='one',task='class',target=goalId}={}){
  const id=studentId+'-'+at;
  const done=kind!=='incomplete',assisted=kind==='assisted';
  const answer={id:'answer-'+id,target,inputMode:'audio',occurredAt:at,transcript:'private transcript',
    informationComplete:done,goalEvidence:done?[{goalId:target,informationComplete:true,oralEvidence:true,
      unprompted:!assisted,helpIds:assisted?['hint']:[]}]:[]};
  const attempts=kind==='retried'?[{...answer,id:'first-'+id,informationComplete:false,goalEvidence:[]},answer]:[answer];
  const state={resultVersion:1,completedGoals:done?[target]:[],attempts};
  const result={taskId:task,versionId:version,activityId:activity,learnerRoleId:role,status:done?'completed':'stopped',
    rehearsal:source?{kind:'goal',goalId:target,sourceSessionId:source.id}:null,
    completionEvidence:completionEvidence(state,[{id:target,labelZh:'接受招待'}])};
  result.learningReview=lessonReview({state,public_view:result});
  return {id,studentId,studentName:'同名',status:result.status,activity_id:activity,startedAt:new Date(at),
    review_updated_at:new Date(at),review_state:state,result};
}
const newestFirst=(...rows)=>rows.sort((a,b)=>b.startedAt-a.startedAt);

test('隔天复习与学生端共用口径，分辨首次、重试、提示和未完成，按学生隔离时钟与来源',()=>{
  const outcomes=['independent','retried','assisted','incomplete'];
  const rows=[];
  for(const student of outcomes){
    const source=record(student,10,'assisted');
    const solo=record(student,20,'independent',{source});
    const delayed=record(student,day+20,student,{source});
    rows.push(source,solo,delayed);
  }
  const wrongSource=record('other',day+21,'independent',{source:rows[0]});
  const almost=record('early',10,'assisted');
  rows.push(wrongSource,almost,record('early',21,'independent',{source:almost}),
    record('early',day+20,'independent',{source:almost}));
  const ordered=newestFirst(...rows);
  attachDelayedReviews(ordered,2*day);
  assert.equal(ordered.filter(r=>r.result.delayedReview).length,4);
  const [goal]=summarizeLearningReport(ordered).goalProgress;
  const students=new Map(goal.students.map(s=>[s.id,s]));
  for(const result of outcomes){
    const info={days:1,result};
    assert.deepEqual(students.get(result).delayedReview,info);
    assert.deepEqual(ordered.find(r=>r.studentId===result).result.delayedReview,info);
  }
  assert.equal(students.get('other').delayedReview,undefined);
  assert.equal(students.get('early').delayedReview,undefined);
  assert.doesNotMatch(JSON.stringify(goal),/private transcript|previousId|sourceSessionId/);
});

test('只有最新的隔天结果更新复习结论，普通复练保留原课的定向状态，换课时、版本、角色或目标各自独立',()=>{
  const source=record('a',10,'assisted'),original=record('b',11,'assisted');
  const variant={id:'drink-choice-v1',titleZh:'挑一种饮料'};
  source.goalTargets=[{goalId,assignable:false,variant:{...variant,contextZh:'private context'},
    goalAssignment:{status:'pending',variantId:variant.id,sourceSessionId:'private id'}}];
  original.goalTargets=[{goalId,assignable:true,goalAssignment:{status:'completed'}}];
  const retry=(at,kind)=>record('a',at,kind,{source});
  const first=retry(20,'independent'),delayed=retry(day+20,'retried'),last=retry(3*day+20,'assisted');
  const immediate=retry(3*day+30,'independent');
  const others=[{role:'host'},{activity:'garden'},{version:'two'},{task:'another'},{target:'drinks-3'}]
    .map((change,i)=>record('a',100+i,'independent',change));
  const rows=newestFirst(source,original,first,delayed,last,immediate,...others);
  attachDelayedReviews(rows,4*day);
  assert.deepEqual(delayed.result.delayedReview,{days:1,result:'retried'});
  assert.deepEqual(last.result.delayedReview,{days:2,result:'assisted'});
  assert.equal(immediate.result.delayedReview,undefined);
  const report=summarizeLearningReport(rows);
  assert.equal(report.goalProgress.length,6);
  const [main,...remaining]=report.goalProgress;
  assert.deepEqual(main.variant,variant);
  assert.deepEqual(main.students[0],{id:'a',first:'assisted',latest:'independent',improved:true,
    variantIndependent:false,lastObservation:'independent',assignable:false,
    goalAssignment:{status:'pending',variantId:variant.id},delayedReview:{days:2,result:'assisted'}});
  assert.deepEqual(main.students[1].goalAssignment,{status:'completed'});
  assert.equal(main.students[1].assignable,true);
  assert.equal(main.students[1].delayedReview,undefined);
  for(const other of remaining){
    assert.equal(other.variant,undefined);
    const [student]=other.students;
    for(const key of ['assignable','goalAssignment','delayedReview'])assert.ok(!(key in student));
  }
  assert.doesNotMatch(JSON.stringify(report),/private|sourceSessionId|previousId/);
});

test('看过提示后离开会刷新间隔，清除来源不残留旧结论，普通练习不计入隔天补答',()=>{
  const source=record('a',10,'assisted');
  const solo=record('a',20,'independent',{source});
  const recent=record('a',day+1,'incomplete',{source});
  recent.review_state.attempts=[];
  recent.result.completionEvidence[0].help=1;
  const delayed=record('a',day+20,'independent',{source});
  const whole=record('b',10,'assisted');
  const again=record('b',20,'independent',{source:whole});
  const repeated=record('b',day+20,'independent');
  const rows=newestFirst(source,solo,delayed,whole,again,repeated);
  attachDelayedReviews(rows,2*day);
  assert.deepEqual(delayed.result.delayedReview,{days:1,result:'independent'});
  assert.equal(repeated.result.delayedReview,undefined);
  attachDelayedReviews(newestFirst(...rows,recent),2*day);
  assert.equal(delayed.result.delayedReview,undefined);
  attachDelayedReviews(rows,2*day);
  assert.ok(delayed.result.delayedReview);
  attachDelayedReviews(rows.filter(row=>row!==source),2*day);
  assert.equal(delayed.result.delayedReview,undefined);
});

test('同一份隔天录音在学生回顾、教师结果和班级汇总中一致，历史原课与当日复练不计隔天',async t=>{
  const f=await accountFixture(t),scene=visitingDrinks();
  let clock=Date.now()-3*day,transcript;
  const providerFactory=()=>({...createProvider({mode:'demo'}),transcribe:async()=>({text:transcript})});
  const {learning,principal,catalog,grant,group}=await seedLearning(f,{now:()=>clock,providerFactory});
  t.after(()=>learning.close());
  const version=await seedHistoricalCourse(f,createOralCourse(scene));
  await catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
  const task=await catalog.assign(f.teacher.id,f.alpha.id,{classId:group.id,versionId:version.id,
    title:'做客 · 再说一次',studentIds:null,dueAt:null});
  const start=fields=>learning.start(principal,{taskId:task.id,requestId:randomUUID(),...fields});
  const act=(v,op,fields)=>learning.action(principal,v.id,op,{requestId:randomUUID(),revision:v.revision,...fields});
  const submit=(v,text)=>{transcript=text;return act(v,'submit',{audio:syntheticAudio});};
  let source=await start({roleId:'guest'});
  for(const turn of scene.turns.filter(t=>t.speakerRoleId==='guest')){
    if(turn.id===goalId)source=await act(source,'help',{kind:'example'});
    source=await submit(source,turn.text);
  }
  const retry={sessionId:source.id,goalId},line=scene.turns.find(t=>t.id===goalId).text;
  clock+=60000;
  await submit(await start({retry}),line);
  clock+=day;
  await grant();
  const delayed=await submit(await start({retry}),line);
  assert.deepEqual(delayed.delayedReview,{days:1,result:'independent'});
  const rows=await catalog.results(f.teacher.id,f.alpha.id,task.id);
  assert.equal(rows.length,3);
  for(const row of rows){
    assert.deepEqual(row.result.delayedReview,row.id===delayed.id?delayed.delayedReview:undefined);
    for(const privateKey of ['review_updated_at','review_state','course_definition'])assert.ok(!(privateKey in row));
  }
  const report=summarizeLearningReport(rows);
  const goal=report.goalProgress.find(g=>g.goalId===goalId);
  assert.deepEqual(goal.students[0].delayedReview,delayed.delayedReview);
  assert.equal(report.completed,1);
  assert.ok(report.goalProgress.filter(g=>g!==goal).every(g=>!g.students[0].delayedReview));

  // A later teacher-directed variation updates its own status without
  // pretending that the immediate exercise was another delayed review.
  const readGoal=async()=>summarizeLearningReport(await catalog.results(f.teacher.id,f.alpha.id,task.id))
    .goalProgress.find(g=>g.goalId===goalId).students[0];
  assert.equal(goal.students[0].assignable,true);
  const variantId=goal.variant.id;
  clock+=1000;
  await catalog.assignGoals(f.teacher.id,f.alpha.id,task.id,{activityId:goal.activityId,versionId:goal.versionId,
    roleId:goal.roleId,goalId,variantId,studentIds:[goal.students[0].id],requestId:randomUUID()});
  const pending=await readGoal();
  assert.equal(pending.assignable,false);
  assert.deepEqual(pending.goalAssignment,{status:'pending',variantId});
  const [assigned]=(await learning.list(principal)).goalAssignments;
  assert.equal(assigned.sessionId,source.id);
  assert.equal(assigned.variant.id,variantId);
  clock+=1000;
  const finished=await submit(await start({retry:{...retry,variantId}}),'Tea, thanks.');
  assert.equal(finished.status,'completed');
  assert.equal(finished.delayedReview,undefined);
  const after=await readGoal();
  assert.deepEqual(after.delayedReview,delayed.delayedReview);
  assert.deepEqual(after.goalAssignment,{status:'completed',variantId});
  assert.equal(after.variantIndependent,true);
  assert.deepEqual((await learning.list(principal)).goalAssignments??[],[]);
});
