import test from 'node:test';
import assert from 'node:assert/strict';
import {goalPracticeOptions} from '../server/goal-practice.mjs';
import {availableReviews,delayedPractice} from '../server/delayed-review.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {createOralCourse} from '../server/oral-course.mjs';

const scene=visitingScene(),turn=scene.turns[1],goalId=turn.id;
turn.goal.practice=arrivalPractice();
const adapter=createOralCourse(scene).forRole('guest');
function record(id,time,result='independent',variant=false) {
  const completed=['independent','assisted'].includes(result);
  const goal={id:goalId,resultVersion:1,result,completed,
    evidence:completed?[{attemptId:id,inputMode:'audio',text:'private transcript'}]:[]};
  const attempts=[{target:goalId,inputMode:'audio'}];
  const status=completed?'completed':'stopped';
  return {id,started_at:new Date(time),activity_id:'first',status,attempts,state:{attempts},
    public_view:{id,status,learnerRoleId:'guest',activityId:'first',versionId:'v1',taskId:'task',
      rehearsal:id==='source'?null:{sourceSessionId:'source',kind:'goal',goalId,
        ...(variant?{variant:{id:'garden-flowers'}}:{})},
      goalAttempted:!completed,completionEvidence:[goal]}};
}
function target(row,records) {
  return goalPracticeOptions(row,row.public_view,adapter,records)?.targets[0];
}

test('只比较同作业、活动、版本、角色、目标和原课的复练，原课被清除后不提供跨记录链接',()=>{
  const source=record('source',1,'assisted');
  const drill=record('drill',2,'independent',true);
  assert.equal(target(drill,[drill]),undefined);
  for(const change of [
    v=>{v.taskId='other';},v=>{v.activityId='other';},v=>{v.versionId='other';},v=>{v.learnerRoleId='host';},
    v=>{v.rehearsal.sourceSessionId='other';},v=>{v.rehearsal.goalId='other';},
    v=>{v.rehearsal.variant.id='unknown';},v=>{v.rehearsal.kind='sentence';},
    v=>{delete v.completionEvidence[0].resultVersion;}
  ]){
    const other=structuredClone(drill);
    change(other.public_view);
    const item=target(source,[other,source]);
    assert.equal(item.progress,undefined,String(change));
    assert.equal(item.latest,undefined,String(change));
  }
});

test('仅有效口语可比较，混合输入、无录音依据和控制操作不构成新的独立或追问记录',()=>{
  const source=record('source',1,'assisted'),solo=record('solo',2);
  const later=record('later',3,'incomplete');
  const steps=target(source,[solo,source]).progress;
  assert.deepEqual(steps,[{sessionId:'source',stage:'lesson',result:'assisted'},
    {sessionId:'solo',stage:'repeat',result:'independent'}]);
  assert.ok(!JSON.stringify(steps).includes('private transcript'));
  for(const entry of [{inputMode:'text'},{technicalError:true},{understanding:{intent:'stop'}},{target:'another'}]){
    const bad=structuredClone(later);
    Object.assign(bad.attempts[0],entry);
    assert.deepEqual(target(source,[bad,solo,source]).progress,steps);
    assert.equal(target(bad,[bad,solo,source])?.progress,undefined);
  }
  const initial=source.public_view.completionEvidence[0];
  initial.evidence[0].priorAttemptId='before';
  initial.evidence.unshift({attemptId:'before',inputMode:'text'});
  assert.equal(target(solo,[solo,source]).progress,undefined);
  initial.evidence=[];
  assert.equal(target(solo,[solo,source]).progress,undefined);
  const unfinished=record('source',1,'incomplete');
  assert.equal(target(solo,[solo,unfinished]).progress[0].result,'incomplete');
  unfinished.attempts=[];
  assert.equal(target(solo,[solo,unfinished]).progress,undefined);
});

test('多次复练仅保留必要记录，最新未完成不抹去两个情境曾经独立完成的事实',()=>{
  const source=record('source',0,'assisted'),repeat=record('repeat',1),variant=record('flowers',2,'independent',true);
  const drills=Array.from({length:25},(_,i)=>record(String(i),30-i,'independent',i%2===0));
  const last=record('last',32,'incomplete',true);
  const records=[last,...drills,variant,repeat,source];
  const item=target(source,records);
  assert.equal(item.latest,'incomplete');
  assert.equal(item.variantIndependent,true);
  assert.deepEqual(item.progress.map(s=>s.sessionId),['source','repeat','flowers','last']);
  assert.deepEqual(target(repeat,records).progress.map(s=>s.sessionId),['source','repeat']);
  assert.equal(target(repeat,records).variantIndependent,undefined);
});

const day=86400000;
function timed(id,at,result){
  const r=record(id,at,result);
  r.updatedAt=r.started_at;
  Object.assign(r.attempts[0],{id,occurredAt:at});
  r.public_view.completionEvidence[0].title='回应欢迎并称赞';
  return r;
}

test('隔时复习只选曾有困难又独立说出的目标，任务与活动仍可练才显示',()=>{
  const original=timed('source',100,'assisted'),first=timed('solo',200,'independent');
  const activity={id:'first',versionId:'v1',ready:true,roles:[{id:'guest'}]};
  const task={id:'task',recipientActive:true,availability:{canStart:true},progress:{activities:[activity]},
    status:'active',courseStatus:'active',classStatus:'active',enrollmentStatus:'active'};
  const due=(t=task)=>availableReviews([first,original],[t],day+200);
  assert.equal(due().length,1);
  for(const change of [{recipientActive:false},{availability:{canStart:false}},{status:'withdrawn'},{courseStatus:'paused'},
    {classStatus:'paused'},{enrollmentStatus:'removed'},{dueAt:new Date(day+200)}])assert.deepEqual(due({...task,...change}),[]);
  for(const change of [{activeSessionId:'still-active'},{ready:false},{roles:[{id:'host'}]},{versionId:'v2'}]){
    assert.deepEqual(due({...task,progress:{activities:[{...activity,...change}]}}),[]);
  }
  assert.deepEqual(availableReviews([first],[task],day+200),[]);
  assert.deepEqual(availableReviews([timed('source',100,'independent')],[task],day+200),[]);
  assert.deepEqual(availableReviews([first,timed('source',100,'independent')],[task],day+200),[]);
  assert.equal(JSON.stringify(due()).includes('private transcript'),false);
});

test('复习日看完提示或练过跟读不会马上计为隔天独立，空白退出和纯技术失败可以立即重试',()=>{
  const prior=[timed('solo',200,'independent'),timed('source',100,'assisted')];
  const time=day+300;
  for(const [kind,postpone] of [['hint',true],['sentence',true],['text',true],['error',false],['empty',false]]){
    const refresh=timed('refresh',time,'incomplete');
    if(kind==='hint')refresh.public_view.completionEvidence[0].help=1;
    if(kind==='empty'||kind==='hint')refresh.attempts=[];
    if(kind==='sentence')refresh.public_view.rehearsal={sourceSessionId:'solo',sourceAttemptId:'example'};
    if(kind==='error')refresh.attempts[0].technicalError=true;
    if(kind==='text')refresh.attempts[0].inputMode='text';
    const records=[refresh,...prior];
    assert.equal(delayedPractice(records,time).due.length,postpone?0:1,kind);
    const retry=timed('retry',time+1,'independent');
    assert.equal(delayedPractice([retry,...records],time+1).results.has(retry.id),!postpone,kind);
  }
});
