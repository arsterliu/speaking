import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createGuardianLinks} from '../server/guardian-links.mjs';
import {createFamilyLearning} from '../server/family-learning.mjs';
import {summarizeLearningReport} from '../server/learning-feedback.mjs';

async function familyFixture(t){
  const f=await accountFixture(t),l=await seedLearning(f);t.after(()=>l.learning.close());
  const parent=await f.account('qa_parent'),links=createGuardianLinks(f.database);
  const invite=await links.createInvitation(f.owner.id,f.alpha.id,{studentId:f.studentMember.id,username:parent.username,scopes:['learning_summary'],verificationReference:'SYNTHETIC-QA',confirmed:true});
  await links.accept(parent.id,invite.token,{confirmed:true});
  const family=createFamilyLearning(f.database),summary=()=>family.summary(parent.id,f.alpha.id,invite.id);
  return {f,l,summary};
}

// Regression: QA-001 — 参加名单调整未同步家长任务可用状态。
// Found by /qa on 2026-11-17; report: output/qa-teacher-student-20261117/report.md
test('移出任务同步禁止学生继续和家长可练习提示，恢复名单沿用原记录',async t=>{
  const {f,l,summary}=await familyFixture(t);
  const view=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  const peer=await f.account('qa_peer'),member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:peer.id,displayName:'同班同学',roles:['student']});
  await l.teaching.setRelationship(f.owner.id,f.alpha.id,l.group.id,'students',{membershipId:member.id,status:'active'});
  assert.equal((await summary()).tasks[0].available,true);
  await l.catalog.extend(f.teacher.id,f.alpha.id,l.task.id,{studentIds:[member.id]});
  await assert.rejects(l.learning.access(l.principal,view.id),e=>e.code==='TASK_UNAVAILABLE');
  const removed=(await summary()).tasks[0];assert.equal(removed.available,false);assert.equal(removed.attempts,1);
  assert.equal((await l.learning.get(l.principal,view.id)).id,view.id);
  await l.catalog.extend(f.teacher.id,f.alpha.id,l.task.id,{studentIds:[member.id,f.studentMember.id]});
  assert.equal((await summary()).tasks[0].available,true);assert.equal((await l.learning.get(l.principal,view.id)).id,view.id);
});

// Regression: QA-002 — 旧版课时跳过全部目标被师生与家长统计为完成。
test('旧版课时跳过目标只能结束，师生报告和家长摘要不计完成；正常重练仍能完成',async t=>{
  const {f,l,summary}=await familyFixture(t);
  let view=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  while(view.status==='active')view=await l.learning.action(l.principal,view.id,'skip',{revision:view.revision,requestId:randomUUID()});
  assert.equal(view.taskProgress.completed,false);assert.equal(view.taskComplete,false);
  assert.equal(summarizeLearningReport(await l.catalog.results(f.teacher.id,f.alpha.id,l.task.id)).completed,0);
  assert.equal((await l.learning.list(l.principal)).records[0].status,'ended');
  assert.equal((await summary()).tasks[0].completed,false);assert.equal((await summary()).tasks[0].latest.status,'ended');
  // 已存历史数据没有 taskComplete 字段时也不能把跳过误认为完成。
  await f.database.query("UPDATE speaking.learning_sessions SET public_view=public_view-'taskComplete' WHERE id=$1",[view.id]);
  assert.equal((await l.learning.get(l.principal,view.id)).taskComplete,false);
  assert.equal((await l.learning.list(l.principal)).tasks[0].progress.completed,false);
  assert.equal(summarizeLearningReport(await l.catalog.results(f.teacher.id,f.alpha.id,l.task.id)).completed,0);
  assert.equal((await summary()).tasks[0].completed,false);
  view=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
  for(const text of ['Yes, I like apples.',"No, I don't like bananas.",'Do you like apples?','Do you like bananas?'])view=await l.learning.action(l.principal,view.id,'submit',{text,revision:view.revision,requestId:randomUUID()});
  view=await l.learning.action(l.principal,view.id,'decide',{choice:'apples',revision:view.revision,requestId:randomUUID()});
  assert.equal(view.taskComplete,true);assert.equal(view.taskProgress.completed,true);
  assert.equal(summarizeLearningReport(await l.catalog.results(f.teacher.id,f.alpha.id,l.task.id)).completed,1);
  assert.equal((await summary()).tasks[0].completed,true);
});
