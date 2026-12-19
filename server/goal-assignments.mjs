import {randomUUID} from 'node:crypto';
import {requireValue} from './errors.mjs';
import {learningAudit,learningId} from './learning-context.mjs';
import {assignmentHash,publicationAvailability,taskProgress} from './learning-activities.mjs';
import {practicedGoalIds,progressStep} from './goal-practice.mjs';
import {goalVariation} from './goal-variation.mjs';

// An assignment belongs to an existing recipient, activity and role. The
// original task still owns its deadline, course grant and completion credit.
const key=(student,task,activity,version,role,goal)=>JSON.stringify([student,task,activity,version,role,goal]);
const assignmentKey=a=>key(a.student_id,a.task_id,a.activity_id,a.version_id,a.role_id,a.goal_id);
const ended=(row,now)=>['completed','stopped'].includes(row.status)||
  row.status==='active'&&row.result?.expiresAt<=now;
const open=(task,now)=>task.status==='active'&&(!task.due_at||new Date(task.due_at).getTime()>now);

// The link is made on the server when a new drill starts. Neither a previous
// success nor the completion of a different role/variant can discharge it.
export function completedAssignmentId(row) {
  const view=row.result??row.public_view,drill=view?.rehearsal;
  if(row.status!=='completed'||drill?.kind!=='goal'||!drill.assignmentId)return;
  const goal=view.completionEvidence?.find(g=>g.id===drill.goalId);
  if(goal?.completed&&progressStep(row,goal,'repeat',goal.result))return drill.assignmentId;
}
const completedAssignments=records=>new Set(records.map(completedAssignmentId).filter(Boolean));

async function latestAssignments(tx,tenant,task,student) {
  const {rows}=await tx.query(`SELECT a.* FROM speaking.goal_assignments a
    JOIN speaking.learning_sessions s ON s.tenant_id=a.tenant_id AND s.id=a.source_session_id
      AND s.student_id=a.student_id AND s.task_id=a.task_id AND s.activity_id=a.activity_id AND s.version_id=a.version_id
    WHERE a.tenant_id=$1 AND ($2::uuid IS NULL OR a.task_id=$2) AND ($3::uuid IS NULL OR a.student_id=$3)
      AND s.content_deleted_at IS NULL ORDER BY a.created_at DESC,a.id DESC`,[tenant,task,student]);
  const latest=new Map();
  for(const row of rows)if(!latest.has(assignmentKey(row)))latest.set(assignmentKey(row),row);
  return latest;
}

export async function linkGoalAssignment(tx,source,details) {
  const latest=await latestAssignments(tx,source.tenant_id,source.task_id,source.student_id);
  const row=latest.get(key(source.student_id,source.task_id,source.activity_id,source.version_id,
    source.state.learnerRoleId,details.goalId));
  if(!row||row.source_session_id!==source.id||row.variant_id!==(details.variant?.id??null))return;
  // A later self-directed review can reuse the same original scene.
  const {rows}=await tx.query(`SELECT status,jsonb_build_object('rehearsal',public_view->'rehearsal',
      'completionEvidence',public_view->'completionEvidence') AS result
    FROM speaking.learning_sessions WHERE tenant_id=$1 AND task_id=$2 AND student_id=$3
      AND activity_id=$4 AND version_id=$5 AND content_deleted_at IS NULL AND status='completed'
      AND public_view->'rehearsal'->>'assignmentId'=$6`,
    [row.tenant_id,row.task_id,row.student_id,row.activity_id,row.version_id,row.id]);
  if(!rows.some(completedAssignmentId))details.assignmentId=row.id;
}

// Restore each version once per request. A retired engine must never prevent
// the teacher from reading an old report.
async function roleLookup(tx,tenant,ids,restore) {
  const roots=new Map();
  if(ids.length){
    const {rows}=await tx.query(`SELECT v.* FROM speaking.course_versions v JOIN speaking.tenant_courses g
      ON g.version_id=v.id AND g.tenant_id=$1 WHERE v.id=ANY($2::uuid[]) AND g.status='active'
      AND (v.owner_tenant_id IS NULL OR v.owner_tenant_id=$1)`,[tenant,[...new Set(ids)]]);
    for(const v of rows){
      try{roots.set(v.id,restore(v));}
      catch(error){if(!['COURSE_DIALOGUE_INVALID','COURSE_VERSION_UNAVAILABLE','INVALID_COURSE'].includes(error.code))throw error;}
    }
  }
  return (version,role)=>{
    const root=roots.get(version);
    if(root?.availableRoles?.some(r=>r.id===role))return root.forRole(role);
  };
}

export function goalAssignmentService(restore) {
  // Both the list and the mutation re-evaluate the same source constraints.
  // Rows are ordered newest first within each learner's history.
  async function targets(tx,tenant,task,rows,now,roster) {
    const choices=new Map();
    if(!rows.some(r=>r.result?.learnerRoleId))return choices;
    const latest=await latestAssignments(tx,tenant,task.id,null);
    const done=completedAssignments(rows);
    const active=new Set((await tx.query(`SELECT student_id FROM speaking.task_recipients
      WHERE tenant_id=$1 AND task_id=$2 AND active`,[tenant,task.id])).rows.map(r=>r.student_id));
    const eligible=new Set(roster.students.filter(s=>s.eligible&&active.has(s.id)).map(s=>s.id));
    const canAssign=roster.canAssign&&roster.status==='active'&&open(task,now)
      &&(await publicationAvailability(tx,task.publication_id,tenant)).canStart;
    const activities=(await tx.query(`SELECT activity_id AS id,version_id AS "versionId",prerequisites
      FROM speaking.learning_task_activities WHERE tenant_id=$1 AND task_id=$2`,[tenant,task.id])).rows;
    const roleFor=await roleLookup(tx,tenant,activities.map(a=>a.versionId),restore);
    const byStudent=new Map();
    for(const row of rows){
      if(!byStudent.has(row.studentId))byStudent.set(row.studentId,[]);
      byStudent.get(row.studentId).push(row);
    }
    for(const [student,records] of byStudent){
      const progress=taskProgress(activities,records,now);
      for(const row of records){
        const view=row.result,state=row.review_state;
        if(!view?.learnerRoleId||!state||view.rehearsal||state.rehearsal||!ended(row,now)
          ||state.learnerRoleId!==view.learnerRoleId||task.id!==view.taskId||row.activity_id!==view.activityId)continue;
        const activity=progress.activities.find(a=>a.id===row.activity_id&&a.versionId===view.versionId);
        const adapter=activity&&roleFor(activity.versionId,view.learnerRoleId);
        if(!adapter?.sceneMode)continue;
        // Opening a hint alone is not an attempt for teacher assignments.
        for(const goalId of practicedGoalIds({...state,helpHistory:[]})){
          const k=key(student,task.id,activity.id,activity.versionId,view.learnerRoleId,goalId);
          if(choices.has(k)||!adapter.goalOpening(goalId)?.length)continue;
          const assignment=latest.get(k);
          const variant=goalVariation(adapter,goalId);
          const status=assignment&&(done.has(assignment.id)?'completed':'pending');
          const target={goalId,assignable:!!(canAssign&&activity.ready&&eligible.has(student)&&status!=='pending'),
            ...(variant?{variant:{id:variant.id,titleZh:variant.titleZh}}:{}),
            ...(assignment?{goalAssignment:{status,...(assignment.variant_id?{variantId:assignment.variant_id}:{})}}:{})};
          choices.set(k,{row,target,assignment});
        }
      }
    }
    return choices;
  }

  async function attachGoalAssignments(tx,tenant,task,rows,now,roster) {
    const choices=await targets(tx,tenant,task,rows,now,roster);
    for(const {row,target} of choices.values())(row.goalTargets??=[]).push(target);
  }

  async function assignGoals(tx,actor,tenant,task,input,now,roster) {
    const fields=['requestId','activityId','versionId','roleId','goalId','studentIds','variantId'];
    requireValue(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).every(k=>fields.includes(k))
      &&['activityId','roleId','goalId',...('variantId' in input?['variantId']:[])].every(k=>
        typeof input[k]==='string'&&/^[a-z0-9-]{1,60}$/u.test(input[k])),
      'INVALID_INPUT','请选择原作业中练过的目标和角色。');
    const {requestId,activityId,versionId,roleId,goalId,studentIds,variantId}=input;
    learningId(requestId);learningId(versionId);
    requireValue(Array.isArray(studentIds)&&studentIds.length>0&&studentIds.length<=500&&new Set(studentIds).size===studentIds.length,
      'INVALID_RECIPIENTS','请选择要练习的学生。');
    studentIds.forEach(learningId);
    const hash=assignmentHash({...input,taskId:task.id,studentIds:[...studentIds].sort()});
    const prior=(await tx.query(`SELECT request_hash FROM speaking.goal_assignments
      WHERE tenant_id=$1 AND created_by=$2 AND request_id=$3`,[tenant,actor,requestId])).rows;
    if(prior.length){
      requireValue(prior.length===studentIds.length&&prior.every(r=>r.request_hash===hash),
        'REQUEST_CONFLICT','本次安排已变更，请重新核对。',409);
      return {assigned:prior.length};
    }
    requireValue(open(task,now),'TASK_UNAVAILABLE','请先检查原作业的状态和截止时间。',409);
    const {rows}=await tx.query(`SELECT s.id,s.student_id AS "studentId",s.activity_id,s.status,s.public_view AS result,
      s.state AS review_state FROM speaking.learning_sessions s WHERE s.tenant_id=$1 AND s.task_id=$2
      AND s.student_id=ANY($3::uuid[]) AND s.content_deleted_at IS NULL ORDER BY s.started_at DESC,s.id DESC`,
    [tenant,task.id,studentIds]);
    const choices=await targets(tx,tenant,task,rows,now,roster);
    const selected=studentIds.map(id=>choices.get(key(id,task.id,activityId,versionId,roleId,goalId)));
    requireValue(selected.every(item=>item?.target.assignable&&(!variantId||item.target.variant?.id===variantId)),
      'GOAL_ASSIGNMENT_UNAVAILABLE','有学生尚未练到该目标、已有待完成安排，或原任务已变化。请刷新报告核对。',409);
    for(const {row,assignment} of selected){
      // Keep an unambiguous latest assignment even on a fixed test clock.
      const at=new Date(Math.max(now,assignment?new Date(assignment.created_at).getTime()+1:now));
      await tx.query(`INSERT INTO speaking.goal_assignments
        (id,tenant_id,task_id,class_id,student_id,activity_id,version_id,source_session_id,role_id,goal_id,variant_id,
          created_by,request_id,request_hash,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [randomUUID(),tenant,task.id,task.class_id,row.studentId,activityId,versionId,row.id,roleId,goalId,variantId??null,actor,requestId,hash,at]);
    }
    await learningAudit(tx,actor,tenant,'task.goal_assigned',task.id,{activityId,versionId,roleId,goalId,variantId,students:selected.length});
    return {assigned:selected.length};
  }

  async function studentGoalAssignments(tx,tenant,student,tasks,records,now) {
    const latest=await latestAssignments(tx,tenant,null,student);
    if(!latest.size)return [];
    const done=completedAssignments(records);
    const byId=new Map(records.map(r=>[r.id,r]));
    const visible=new Map(tasks.map(t=>[t.id,t]));
    const pending=[...latest.values()].filter(a=>!done.has(a.id)&&byId.has(a.source_session_id)&&visible.has(a.task_id));
    const roleFor=await roleLookup(tx,tenant,pending.map(a=>a.version_id),restore);
    return pending.flatMap(a=>{
      const task=visible.get(a.task_id);
      if(!task?.availability.canStart||!task.recipientActive||task.status!=='active'||task.courseStatus!=='active'
        ||task.classStatus!=='active'||task.enrollmentStatus!=='active'||task.dueAt&&new Date(task.dueAt).getTime()<=now)return [];
      const activity=task.progress.activities.find(item=>item.id===a.activity_id&&item.versionId===a.version_id);
      const role=activity?.roles?.find(r=>r.id===a.role_id);
      if(!role||!activity.ready||activity.activeSessionId)return [];
      const source=byId.get(a.source_session_id).public_view;
      const adapter=roleFor(a.version_id,a.role_id);
      const goal=adapter?.sceneDefinition?.turns.find(t=>t.id===a.goal_id&&t.speakerRoleId===a.role_id)?.goal;
      if(!goal||source?.learnerRoleId!==a.role_id||source.rehearsal)return [];
      const variant=a.variant_id?goalVariation(adapter,a.goal_id):null;
      if(a.variant_id&&variant?.id!==a.variant_id)return [];
      return [{taskId:a.task_id,activityId:a.activity_id,activityTitle:activity.title,sessionId:a.source_session_id,
        roleId:a.role_id,roleTitle:role.nameZh,goalId:a.goal_id,title:goal.labelZh,
        ...(variant?{variant:{id:variant.id,titleZh:variant.titleZh}}:{})}];
    });
  }
  return {attachGoalAssignments,assignGoals,studentGoalAssignments};
}
