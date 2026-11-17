import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning,seedHistoricalCourse} from './helpers/learning.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {completionEvidence} from '../server/practice-results.mjs';
import {reserveService,beginUsage} from '../server/service-usage.mjs';

test('真实学习服务与教师接口共享评价，迟到结果、权限与清除边界保持一致',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f);t.after(()=>l.learning.close());
  const root=createOralCourse(visitingScene()),adapter=root.forRole('guest'),definitions=adapter.definition.tasks.flatMap(t=>t.goals);
  const version=await seedHistoricalCourse(f,root);
  await l.catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
  const task=await l.catalog.assign(f.teacher.id,f.alpha.id,{classId:l.group.id,versionId:version.id,title:'回顾测试',studentIds:null,dueAt:null});
  const started=await l.learning.start(l.principal,{taskId:task.id,roleId:'guest',requestId:randomUUID()});
  const row=(await f.database.query('SELECT * FROM speaking.learning_sessions WHERE id=$1',[started.id])).rows[0];
  const state={...row.state,resultVersion:1,status:'completed',completedGoals:definitions.slice(0,3).map(g=>g.id),attempts:definitions.slice(0,4).map((g,i)=>({
    id:`attempt-${i}`,target:g.id,transcript:i===3?'I...':'Hello.',inputMode:i===2?'text':'audio',informationComplete:i<3,technicalError:null,inputAudioHash:'PRIVATE_HASH',
    goalEvidence:i<3?[{goalId:g.id,informationComplete:true,oralEvidence:i!==2,unprompted:i!==1,helpIds:i===1?['help']:[]}]:[]
  })),privateAudits:['PRIVATE_AUDIT'],helpHistory:[]};
  const saved={...row.public_view,status:'completed',taskComplete:false,outcome:{spoken:3,written:1},completionEvidence:completionEvidence(state,definitions)};
  await f.database.query("UPDATE speaking.learning_sessions SET state=$2::jsonb,public_view=$3::jsonb,status='completed' WHERE id=$1",[row.id,JSON.stringify(state),JSON.stringify(saved)]);
  const reservation=await f.database.transaction(tx=>reserveService(tx,{tenantId:f.alpha.id,sessionId:row.id,kind:'assessment',key:'review-fixture',now:Date.now()}));
  const usage=await beginUsage(f.database,{tenantId:f.alpha.id,sessionId:row.id,provider:'tencent',stage:'pronunciation',model:'synthetic',reservedCny:0,priceBasis:'synthetic',now:Date.now()});
  const assessmentId=randomUUID();
  await f.database.query("INSERT INTO speaking.learning_assessments(id,tenant_id,session_id,attempt_id,reference_text,original_text,score_version,fingerprint,reservation_id,usage_id,status,expires_at) VALUES($1,$2,$3,'attempt-0','Hello.','Hello.','test','test',$4,$5,'pending',$6)",[assessmentId,f.alpha.id,row.id,reservation.id,usage,new Date(Date.now()+60000)]);
  const read=async()=>{
    const student=await l.learning.get(l.principal,row.id),records=await l.catalog.results(f.teacher.id,f.alpha.id,task.id),teacher=records.find(r=>r.id===row.id);
    assert.deepEqual(student.learningReview,teacher.result.learningReview);
    assert.doesNotMatch(JSON.stringify(records),/review_state|PRIVATE_HASH|PRIVATE_AUDIT|inputAudioHash/);
    return student.learningReview;
  };
  let review=await read();assert.equal(review.counts.independent,1);assert.equal(review.counts.assisted,1);assert.equal(review.counts.typed,1);assert.equal(review.coverage.pending,1);
  await f.database.query("UPDATE speaking.learning_assessments SET status='succeeded',result=$2::jsonb WHERE id=$1",[assessmentId,JSON.stringify({accuracy:80,fluency:75,words:[]})]);
  review=await read();assert.equal(review.coverage.obtained,1);assert.equal(review.coverage.pending,0);assert.equal(review.completed,3);
  await assert.rejects(l.learning.get({...l.principal,tenantId:f.beta.id},row.id));
  await assert.rejects(l.catalog.results(f.student.id,f.alpha.id,task.id));
  await assert.rejects(l.catalog.results(f.other.id,f.beta.id,task.id));
  await f.database.query('UPDATE speaking.learning_sessions SET content_deleted_at=now(),state=NULL,public_view=NULL WHERE id=$1',[row.id]);
  await assert.rejects(l.learning.get(l.principal,row.id),e=>e.code==='LEARNING_CONTENT_DELETED');
  const remaining=await l.catalog.results(f.teacher.id,f.alpha.id,task.id);assert.ok(remaining.every(r=>!r.result&&!r.feedback.length));
});
