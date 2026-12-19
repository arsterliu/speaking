import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {goalClass} from './helpers/goal-class.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';

test('老师从报告布置薄弱目标，学生完成后回到同一份报告，隔天复习不重复记整课',async t=>{
  const {f,l,tenant,task,lesson,goalId,advance,answer,setTranscript,now}=await goalClass(t);
  const connect=async user=>{
    const login=await f.signIn(user);
    let csrf='';
    const call=async(path,body,status=body?201:200,token=csrf)=>{
      const res=await fetch(f.baseURL+path,{method:body?'POST':'GET',headers:{cookie:login.cookie,
        'content-type':'application/json',origin:f.baseURL,'x-csrf-token':token,'x-tenant-id':tenant},
        ...(body?{body:JSON.stringify(body)}:{})});
      const value=await res.json();
      assert.equal(res.status,status,path+' '+(value.code??value.error?.code??''));
      if(path.endsWith('/submit')&&res.ok){
        const metrics=(res.headers.get('server-timing')??'').split(', ');
        assert.ok(metrics.every(item=>/^[a-zA-Z]+;dur=\d+\.\d$/u.test(item)));
        const names=metrics.map(item=>item.split(';')[0]);
        for(const step of ['receive','reserve','understand','verify','commit','detail','submit'])assert.ok(names.includes(step),step);
        assert.equal(names.includes('decode'),!!body.audio);
        assert.equal(names.includes('asr'),!!body.audio);
      }
      return value;
    };
    csrf=(await call('/api/workspace/context')).csrf;
    await call('/api/workspace/switch',{tenantId:tenant},200);
    return call;
  };
  const teacher=await connect(f.teacher),student=await connect(f.student);
  const source='/api/teach/'+tenant+'/assignments/'+task.id,root='/api/learning/'+tenant;
  const goalReport=async()=>{
    const report=await teacher(source+'/report');
    assert.equal(report.completed,1);
    return report.goalProgress.find(g=>g.goalId===goalId);
  };
  const targets=async()=>(await student(root+'/tasks')).goalAssignments??[];
  const goal=await goalReport();
  assert.equal(goal.students[0].latest,'assisted');
  assert.equal(goal.students[0].assignable,true);
  const assign={requestId:randomUUID(),roleId:goal.roleId,versionId:goal.versionId,activityId:goal.activityId,
    goalId,studentIds:[f.studentMember.id]};
  const path=source+'/goals';
  await student(path,assign,403);
  await teacher(path,assign,403,'');
  for(const change of [{roleId:'host'},{versionId:l.version.id},{activityId:'other'},{goalId:'other'},
    {variantId:'unavailable'},{studentIds:[f.studentMember.id,f.teacherMember.id]}]){
    await teacher(path,{...assign,...change},409);
  }
  await teacher(path,{...assign,sourceSessionId:lesson.id},400);
  await assert.rejects(l.catalog.assignGoals(f.owner.id,tenant,task.id,assign,'manage'),{code:'TEACHING_FORBIDDEN'});
  assert.deepEqual(await targets(),[]);
  for(let i=0;i<2;i++)assert.deepEqual(await teacher(path,assign),{assigned:1});
  await teacher(path,{...assign,variantId:goal.variant.id},409);
  await teacher(path,{...assign,requestId:randomUUID()},409);
  assert.equal((await goalReport()).students[0].goalAssignment.status,'pending');
  const [target]=await targets();
  assert.equal(target.sessionId,lesson.id);
  assert.equal(target.roleId,'guest');
  assert.equal(target.goalId,goalId);
  assert.equal(target.variant,undefined);
  assert.ok(!JSON.stringify(target).includes(answer));
  const start=(retry={sessionId:target.sessionId,goalId})=>student(root+'/sessions',
    {requestId:randomUUID(),taskId:task.id,activityId:target.activityId,retry});
  const submit=(v,input)=>student(root+'/sessions/'+v.id+'/submit',
    {requestId:randomUUID(),revision:v.revision,...input},200);
  const typed=await submit(await start(),{text:answer});
  assert.equal(typed.status,'completed');
  assert.equal(typed.assignmentCredited,false);
  assert.equal(typed.taskComplete,false);
  assert.equal((await targets()).length,1);
  const spoken=await start();
  assert.equal(spoken.step,goalId);
  assert.equal(spoken.learnerRoleId,'guest');
  assert.ok(spoken.rehearsal.assignmentId);
  assert.deepEqual(await targets(),[],'进行中只显示继续入口');
  setTranscript(answer);
  const finished=await submit(spoken,{audio:syntheticAudio});
  assert.equal(finished.learningReview.counts.independent,1);
  assert.equal(finished.assignmentCredited,true);
  assert.deepEqual(await targets(),[]);
  const after=await goalReport();
  assert.equal(after.students[0].goalAssignment.status,'completed');
  assert.equal(after.students[0].delayedReview,undefined);
  assert.equal(after.improved,1);
  assert.equal((await student(root+'/sessions/'+lesson.id)).taskComplete,true);
  advance(86400000);
  await l.grant();
  const [due]=(await student(root+'/tasks')).delayedReviews;
  assert.equal(due.goalId,goalId);
  assert.equal(due.days,1);
  const reminder=await submit(await start({sessionId:due.sessionId,goalId}),{audio:syntheticAudio});
  assert.equal(reminder.rehearsal.assignmentId,undefined);
  assert.equal(reminder.assignmentCredited,undefined);
  assert.deepEqual(reminder.delayedReview,{days:1,result:'independent'});
  assert.deepEqual((await goalReport()).students[0].delayedReview,reminder.delayedReview);
  assert.equal((await student(root+'/tasks')).delayedReviews,undefined);
  const next={...assign,requestId:randomUUID(),variantId:goal.variant.id};
  await teacher(path,next);
  assert.equal((await targets())[0].variant.id,next.variantId);
  assert.equal((await goalReport()).students[0].goalAssignment.status,'pending','旧成绩不能抵新安排');
  await l.catalog.extend(f.teacher.id,tenant,task.id,{dueAt:new Date(now()+1000).toISOString()});
  advance(2000);
  assert.deepEqual(await targets(),[]);
  await teacher(path,{...assign,requestId:randomUUID()},409);
  await l.catalog.extend(f.teacher.id,tenant,task.id,{dueAt:null});
  assert.equal((await targets()).length,1);
  await l.catalog.withdraw(f.teacher.id,tenant,task.id);
  assert.deepEqual(await targets(),[]);
  assert.equal((await goalReport()).students[0].assignable,false);
});
