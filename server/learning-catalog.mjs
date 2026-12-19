import {within,learningId,learningText,learningAudit} from './learning-context.mjs';
import {learningTaskComplete} from './learning-completion.mjs';
import { randomUUID } from 'node:crypto';
import {isCourseRuntimeCompatible} from './course-runtime.mjs';
import { createTenantService } from './tenant-service.mjs';
import { createTeachingService } from './teaching-service.mjs';
import { fruitAdapter } from './courses.mjs';
import { createOralCourse } from './oral-course.mjs';
import { requireValue } from './errors.mjs';
import {feedbackDto,attachDelayedReviews} from './learning-feedback.mjs';
import {goalAssignmentService} from './goal-assignments.mjs';
import {lessonReview} from './lesson-review.mjs';
import { assertPublicationUsable } from './course-publication.mjs';
import { selectActivities,materializeActivities,assignmentHash,readTaskActivities,taskProgress,publicationAvailability } from './learning-activities.mjs';
import { readCourseUpdate } from './course-updates.mjs';
import {courseDialogueIssues} from './course-dialogue-checks.mjs';
import {teachingProgress} from '../public/course-structure.js';
import {readyStudentRecordings,studentRecordingDto} from './student-recordings.mjs';

function oralPreview(pkg,prefix=''){
  return pkg.stages?pkg.stages.map(s=>({instruction:prefix+s.titleZh,opening:s.contextZh})):
    pkg.tasks.map(t=>({instruction:prefix+t.instructionZh,opening:t.entryText}));
}

export function restoreCurriculum(version) {
  const pkg = version.definition.kind === 'oral' ? JSON.parse(version.definition.packageSource) : null;
  requireValue(!pkg||!courseDialogueIssues({activities:[{package:pkg}]}).length,'COURSE_DIALOGUE_INVALID','这份课程存在台词归属冲突，请由教师修订后再练习；历史记录保留。',409);
  requireValue(isCourseRuntimeCompatible(version.definition.runtimeHash),'COURSE_VERSION_UNAVAILABLE','课程引擎已升级，这份历史版本仅供回顾，请由老师布置新版本。',409);
  // JSONB normalizes object key order. Preserve the serialized package because
  // the existing adapter's version is a hash of that exact serialization.
  const adapter=version.definition.kind==='oral' ? createOralCourse(JSON.parse(version.definition.packageSource)) : fruitAdapter;
  requireValue(adapter.course.id===version.course_key && adapter.course.version===version.engine_version,'COURSE_VERSION_UNAVAILABLE','这份课程版本暂不可继续，已保存的记录仍可查看。',409);
  return adapter;
}
const versionDto = row => ({id:row.id,...row.metadata,publishedAt:row.published_at});
export function createLearningCatalog(database,{now=Date.now}={}) {
  const {attachGoalAssignments,assignGoals}=goalAssignmentService(restoreCurriculum);
  const transaction=work=>database.transaction(work);
  const tenantService=tx=>createTenantService(within(tx),{now});
  const teaching=tx=>createTeachingService(within(tx),{now});
  async function platform(tx,actor) { requireValue(await tenantService(tx).isPlatformAdmin(actor),'PLATFORM_FORBIDDEN','需要平台管理权限。',403); }
  async function group(tx,actor,tenant,classId,write=false,scope='teach') {
    if(write) await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);
    const ctx=await tenantService(tx).getAccess(actor,tenant);
    const result=await teaching(tx).getClass(actor,tenant,classId,scope);
    if(write)requireValue(result.canAssign,'TEACHING_FORBIDDEN','只有本班任课教师可以布置或调整任务。',403);
    if(write) requireValue(ctx.serviceAvailable && result.status==='active','CLASS_UNAVAILABLE','班级或机构暂不可布置练习。',403);
    return result;
  }
  return {
    versions: actor=>transaction(async tx=>{await platform(tx,actor); return (await tx.query('SELECT * FROM speaking.course_versions v WHERE v.owner_tenant_id IS NULL AND NOT EXISTS(SELECT 1 FROM speaking.publication_activity_versions a WHERE a.version_id=v.id) ORDER BY published_at DESC')).rows.map(row=>({...versionDto(row),reviewNote:row.review_note,ownerTenantId:row.owner_tenant_id}));}),
    grants: (actor,tenant)=>transaction(async tx=>{await platform(tx,actor);return (await tx.query('SELECT version_id AS "versionId",status FROM speaking.tenant_courses WHERE tenant_id=$1',[learningId(tenant)])).rows;}),
    grant: (actor,tenant,input)=>transaction(async tx=>{
      await platform(tx,actor);await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);
      const v=(await tx.query('SELECT * FROM speaking.course_versions WHERE id=$1',[learningId(input.versionId)])).rows[0];
      requireValue(v && (!v.owner_tenant_id || v.owner_tenant_id===tenant),'COURSE_NOT_FOUND','课程不存在或不属于该机构。',404);
      requireValue(!(await tx.query('SELECT 1 FROM speaking.publication_activity_versions WHERE version_id=$1',[v.id])).rows.length,'COURSE_NOT_FOUND','请通过已发布课程布置活动。',404);
      requireValue(['active','withdrawn'].includes(input.status),'INVALID_INPUT','课程状态无效。');
      await tx.query(`INSERT INTO speaking.tenant_courses(tenant_id,version_id,status) VALUES($1,$2,$3) ON CONFLICT(tenant_id,version_id) DO UPDATE SET status=excluded.status`,[tenant,v.id,input.status]);
      await learningAudit(tx,actor,tenant,'course.availability_changed',v.id,{status:input.status});return {ok:true};
    }),
    available: (actor,tenant)=>transaction(async tx=>{
      const ctx=await tenantService(tx).getAccess(actor,tenant);requireValue(ctx.membership.roles.some(x=>['org_owner','org_admin','teacher'].includes(x)),'FORBIDDEN','需要教学管理身份。',403);
      const legacy=(await tx.query(`SELECT v.* FROM speaking.course_versions v JOIN speaking.tenant_courses g ON g.version_id=v.id WHERE g.tenant_id=$1 AND g.status='active' AND (v.owner_tenant_id IS NULL OR v.owner_tenant_id=$1) AND NOT EXISTS(SELECT 1 FROM speaking.publication_activity_versions a WHERE a.version_id=v.id) ORDER BY v.published_at DESC`,[tenant])).rows.map(row=>({...versionDto(row),
        preview:row.definition.kind==='oral'?oralPreview(JSON.parse(row.definition.packageSource)):fruitAdapter.course.steps.map(key=>({instruction:row.definition.instructions[key]}))}));
      const publications=(await tx.query(`SELECT p.* FROM speaking.course_publications p WHERE p.owner_tenant_id=$1 OR p.visibility='platform_shared' ORDER BY p.published_at DESC`,[tenant])).rows;
      const current=[];
      for(const p of publications){const availability=await publicationAvailability(tx,p.id,tenant);if(!availability.canStart)continue;
        current.push({id:p.id,publicationId:p.id,visibility:p.visibility,revision:p.revision,title:p.snapshot.proposal.title,description:p.snapshot.proposal.description,publishedAt:p.published_at,
          activities:p.snapshot.proposal.activities.map(a=>({id:a.id,title:a.title,minutes:a.minutes,prerequisites:a.prerequisites})),learnerNotes:p.snapshot.proposal.learnerNotes,
          steps:p.snapshot.proposal.activities.length,preview:p.snapshot.proposal.activities.flatMap(a=>oralPreview(a.package,`${a.title}：`))});}
      return [...current,...legacy];
    }),
    assign: (actor,tenant,input,scope='teach')=>transaction(async tx=>{
      requireValue(input&&typeof input==='object'&&!Array.isArray(input),'INVALID_INPUT','请核对布置信息。');
      const roster=await group(tx,actor,tenant,learningId(input.classId),true,scope);
      requireValue(input&&Object.keys(input).every(k=>['classId','versionId','publicationId','activityIds','requestId','title','dueAt','studentIds','sourceTaskId','suitableConfirmed','note','retainRecordings'].includes(k)),'INVALID_INPUT','布置信息包含不允许的字段。');
      requireValue(input.retainRecordings===undefined||typeof input.retainRecordings==='boolean','INVALID_INPUT','请选择是否留存作业录音。');
      requireValue(input.note===undefined||typeof input.note==='string'&&input.note.length<=300,'INVALID_INPUT','留言最多 300 字。');
      const fingerprint=assignmentHash(input);
      if(input.requestId){learningId(input.requestId);const prior=(await tx.query('SELECT id,assign_hash FROM speaking.learning_tasks WHERE tenant_id=$1 AND created_by=$2 AND assign_request=$3',[tenant,actor,input.requestId])).rows[0];if(prior){requireValue(prior.assign_hash===fingerprint,'REQUEST_CONFLICT','这次布置的内容已变化，请重新核对。',409);return{id:prior.id};}}
      let selected,publication,version;
      if(input.publicationId){
        requireValue(input.suitableConfirmed===true&&input.requestId&&!input.versionId,'ASSIGNMENT_CONFIRMATION','请核对所选活动、学生与课堂适用性。');
        publication=await assertPublicationUsable(tx,learningId(input.publicationId),tenant);
        const plan=selectActivities(publication.snapshot,input.activityIds);
        const compiled=await materializeActivities(tx,publication,tenant);selected=plan.map(a=>compiled.find(c=>c.id===a.id));version={id:selected[0].versionId};
      }else version=(await tx.query(`SELECT v.id FROM speaking.course_versions v JOIN speaking.tenant_courses g ON g.version_id=v.id WHERE g.tenant_id=$1 AND v.id=$2 AND g.status='active' AND (v.owner_tenant_id IS NULL OR v.owner_tenant_id=$1) AND NOT EXISTS(SELECT 1 FROM speaking.publication_activity_versions a WHERE a.version_id=v.id)`,[tenant,learningId(input.versionId)])).rows[0];
      requireValue(version,'COURSE_NOT_FOUND','课程暂未向本机构开放。',404);
      if(input.sourceTaskId){const source=(await tx.query('SELECT class_id FROM speaking.learning_tasks WHERE tenant_id=$1 AND id=$2',[tenant,learningId(input.sourceTaskId)])).rows[0];requireValue(source?.class_id===roster.id,'TASK_NOT_FOUND','原布置不属于当前班级。',404);}
      const all=roster.students.filter(x=>x.eligible).map(x=>x.id);
      const recipients=input.studentIds===null?all:input.studentIds;
      requireValue(Array.isArray(recipients) && recipients.length>0 && recipients.length<=500 && new Set(recipients).size===recipients.length && recipients.every(id=>all.includes(id)),'INVALID_RECIPIENTS','请选择当前班级中的学生，空班级不能布置。');
      const due=input.dueAt?new Date(input.dueAt):null;
      requireValue(!due || Number.isFinite(due.getTime()) && due.getTime()>now(),'INVALID_DUE_DATE','截止时间须晚于现在。');
      const snapshot=publication?{courseTitle:publication.snapshot.proposal.title,publicationRevision:publication.revision,learnerNotes:publication.snapshot.proposal.learnerNotes,
        activities:selected.map(a=>({id:a.id,title:a.title,minutes:a.minutes,prerequisites:a.prerequisites,versionId:a.versionId})),studentIds:recipients}:null;
      const id=randomUUID();await tx.query(`INSERT INTO speaking.learning_tasks(id,tenant_id,class_id,version_id,title,due_at,created_by,publication_id,assignment_snapshot,assign_request,assign_hash,source_task_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)`,[id,tenant,roster.id,version.id,learningText(input.title),due,actor,publication?.id??null,snapshot?JSON.stringify(snapshot):null,input.requestId??null,input.requestId?fingerprint:null,input.sourceTaskId??null]);
      await tx.query('UPDATE speaking.learning_tasks SET note=$3 WHERE tenant_id=$1 AND id=$2',[tenant,id,input.note?.trim()||'']);
      if(input.retainRecordings)await tx.query('UPDATE speaking.learning_tasks SET retain_recordings=true WHERE tenant_id=$1 AND id=$2',[tenant,id]);
      if(!selected){const row=(await tx.query('SELECT metadata FROM speaking.course_versions WHERE id=$1',[version.id])).rows[0];selected=[{id:'legacy',title:row.metadata.title,versionId:version.id,prerequisites:[]}];}
      for(const [position,a]of selected.entries())await tx.query('INSERT INTO speaking.learning_task_activities(tenant_id,task_id,class_id,activity_id,version_id,position,title,minutes,prerequisites) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',[tenant,id,roster.id,a.id,a.versionId,position,a.title,a.minutes??null,JSON.stringify(a.prerequisites)]);
      for(const student of recipients) await tx.query('INSERT INTO speaking.task_recipients(tenant_id,task_id,student_id) VALUES($1,$2,$3)',[tenant,id,student]);
      await learningAudit(tx,actor,tenant,'task.assigned',id,{classId:roster.id,students:recipients.length,versionId:version.id}); return {id};
    }),
    tasks: (actor,tenant,classId,scope='teach')=>transaction(async tx=>{await group(tx,actor,tenant,learningId(classId),false,scope);const rows=(await tx.query(`SELECT t.id,t.title,t.note,t.status,t.publication_id AS "publicationId",t.source_task_id AS "sourceTaskId",t.due_at AS "dueAt",t.created_at AS "createdAt",COALESCE(t.assignment_snapshot->>'courseTitle',v.metadata->>'title') AS "courseTitle",t.version_id AS "versionId",(SELECT count(*)::int FROM speaking.task_recipients r WHERE r.tenant_id=t.tenant_id AND r.task_id=t.id AND r.active) AS recipients FROM speaking.learning_tasks t JOIN speaking.course_versions v ON v.id=t.version_id WHERE t.tenant_id=$1 AND t.class_id=$2 ORDER BY t.created_at DESC`,[tenant,classId])).rows;for(const row of rows){row.studentIds=(await tx.query('SELECT student_id FROM speaking.task_recipients WHERE tenant_id=$1 AND task_id=$2 AND active',[tenant,row.id])).rows.map(r=>r.student_id);row.activities=await readTaskActivities(tx,tenant,row.id);row.availability=await publicationAvailability(tx,row.publicationId,tenant);row.contentUpdate=await readCourseUpdate(tx,tenant,row.publicationId);if(row.publicationId)row.courseVisibility=(await tx.query('SELECT visibility FROM speaking.course_publications WHERE id=$1',[row.publicationId])).rows[0]?.visibility;}return rows;}),
    assignGoals: (actor,tenant,taskId,input,scope='teach')=>transaction(async tx=>{
      await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);
      const task=(await tx.query('SELECT * FROM speaking.learning_tasks WHERE tenant_id=$1 AND id=$2',[tenant,learningId(taskId)])).rows[0];
      requireValue(task,'TASK_NOT_FOUND','任务不存在。',404);
      const roster=await group(tx,actor,tenant,task.class_id,true,scope);
      return assignGoals(tx,actor,tenant,task,input,now(),roster);
    }),
    extend: (actor,tenant,taskId,input,scope='teach')=>transaction(async tx=>{
      await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);
      const row=(await tx.query('SELECT * FROM speaking.learning_tasks WHERE tenant_id=$1 AND id=$2',[tenant,learningId(taskId)])).rows[0];requireValue(row,'TASK_NOT_FOUND','任务不存在。',404);await group(tx,actor,tenant,row.class_id,true,scope);
      if(Object.hasOwn(input??{},'studentIds')){
        requireValue(Object.keys(input).length===1&&row.status==='active','INVALID_INPUT','只能调整有效任务的参加学生。');
        const roster=await group(tx,actor,tenant,row.class_id,true,scope),ids=input.studentIds,allowed=roster.students.filter(s=>s.eligible).map(s=>s.id);
        requireValue(Array.isArray(ids)&&ids.length>0&&ids.length<=500&&new Set(ids).size===ids.length&&ids.every(id=>allowed.includes(id)),'INVALID_RECIPIENTS','请选择当前班级学生。');
        await tx.query('UPDATE speaking.task_recipients SET active=false WHERE tenant_id=$1 AND task_id=$2',[tenant,taskId]);
        for(const id of ids)await tx.query('INSERT INTO speaking.task_recipients(tenant_id,task_id,student_id,active) VALUES($1,$2,$3,true) ON CONFLICT(tenant_id,task_id,student_id) DO UPDATE SET active=true',[tenant,taskId,id]);
        await learningAudit(tx,actor,tenant,'task.participants_changed',taskId,{students:ids.length});return {ok:true};
      }
      const due=input?.dueAt?new Date(input.dueAt):null;requireValue(Object.keys(input??{}).every(k=>k==='dueAt')&&(!due||Number.isFinite(due.getTime())&&due.getTime()>now()),'INVALID_DUE_DATE','截止时间须晚于现在。');
      requireValue(row.status==='active','TASK_UNAVAILABLE','已收回的任务不能延期。',409);
      await tx.query('UPDATE speaking.learning_tasks SET due_at=$3 WHERE tenant_id=$1 AND id=$2',[tenant,taskId,due]);await learningAudit(tx,actor,tenant,'task.deadline_changed',taskId,{from:row.due_at,to:due});return{ok:true};
    }),
    withdraw: (actor,tenant,taskId,scope='teach')=>transaction(async tx=>{
      await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);
      const row=(await tx.query('SELECT * FROM speaking.learning_tasks WHERE tenant_id=$1 AND id=$2',[tenant,learningId(taskId)])).rows[0];requireValue(row,'TASK_NOT_FOUND','任务不存在。',404);
      requireValue((await group(tx,actor,tenant,row.class_id,false,scope)).canAssign,'TEACHING_FORBIDDEN','只有本班任课教师可以收回任务。',403);
      await tx.query("UPDATE speaking.learning_tasks SET status='withdrawn' WHERE tenant_id=$1 AND id=$2",[tenant,taskId]);await learningAudit(tx,actor,tenant,'task.withdrawn',taskId);return {ok:true};
    }),
    results: (actor,tenant,taskId,scope='teach')=>transaction(async tx=>{
      const task=(await tx.query('SELECT * FROM speaking.learning_tasks WHERE tenant_id=$1 AND id=$2',[tenant,learningId(taskId)])).rows[0];requireValue(task,'TASK_NOT_FOUND','任务不存在。',404);
      const roster=await group(tx,actor,tenant,task.class_id,false,scope);
      const feedback=(await tx.query('SELECT a.* FROM speaking.learning_assessments a JOIN speaking.learning_sessions s ON s.tenant_id=a.tenant_id AND s.id=a.session_id WHERE s.tenant_id=$1 AND s.task_id=$2 ORDER BY a.created_at',[tenant,taskId])).rows;
      const activities=await readTaskActivities(tx,tenant,taskId);
      const recordings=scope==='teach'&&task.retain_recordings?await readyStudentRecordings(tx,tenant,{taskId,now:now()}):[];
      const recordingBySession=new Map(recordings.map(recording=>[recording.session_id,studentRecordingDto(recording)]));
      const rows=(await tx.query(`SELECT m.display_name AS "studentName",m.id AS "studentId",s.id,s.activity_id,s.status,s.started_at AS "startedAt",s.updated_at AS review_updated_at,s.public_view AS result,s.state AS review_state,v.definition AS course_definition FROM speaking.task_recipients r JOIN speaking.memberships m ON m.tenant_id=r.tenant_id AND m.id=r.student_id LEFT JOIN speaking.learning_sessions s ON s.tenant_id=r.tenant_id AND s.task_id=r.task_id AND s.student_id=r.student_id AND s.content_deleted_at IS NULL LEFT JOIN speaking.course_versions v ON v.id=s.version_id WHERE r.tenant_id=$1 AND r.task_id=$2 ORDER BY m.display_name,s.started_at DESC,s.id DESC`,[tenant,taskId])).rows;
      attachDelayedReviews(rows,now());
      await attachGoalAssignments(tx,tenant,task,rows,now(),roster);
      const reportRows=rows.map(({course_definition,review_state,review_updated_at,...row})=>{
        if(row.result&&!row.result.rehearsal&&row.status==='completed')row.result.taskComplete=learningTaskComplete(row.result,row.status);
        if(row.result&&course_definition?.kind==='oral')Object.assign(row.result,teachingProgress(JSON.parse(course_definition.packageSource),row.result));
        if(row.status==='active'&&row.result?.expiresAt<=now()) {row.status='stopped';row.result.status='stopped';row.result.response.audioUrl=null;}
        const scores=feedback.filter(a=>a.session_id===row.id).map(a=>feedbackDto(a,now()));
        if(row.result)row.result.learningReview=lessonReview({state:review_state,definition:course_definition,public_view:row.result},scores);
        const recording=recordingBySession.get(row.id);
        return {...row,activityTitle:activities.find(a=>a.id===row.activity_id)?.title,...(recording?{recording}:{}),...(task.publication_id?{taskProgress:taskProgress(activities,rows.filter(r=>r.studentId===row.studentId&&r.id),now())}:{}),feedback:scores};
      });
      return reportRows;
    })
  };
}
