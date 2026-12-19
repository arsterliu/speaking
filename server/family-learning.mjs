import { randomUUID } from 'node:crypto';
import { createGuardianLinks } from './guardian-links.mjs';
import { recordingNoticeVersion, supportsRecordingNotice } from './teaching-service.mjs';
import { retentionDays } from './learning-retention.mjs';
import {learningAudit} from './learning-context.mjs';
import { requireValue } from './errors.mjs';
import { readTaskActivities,taskProgress,publicationAvailability,taskNotice } from './learning-activities.mjs';
import {familyPeriodSummary} from './family-period-summary.mjs';
import {learningSessionStatus} from './learning-completion.mjs';

const day=86400000;
export function createFamilyLearning(database,{now=Date.now,days=30}={}) {
  const links=createGuardianLinks(database,{now});days=retentionDays(days);
  const notice=()=>({version:recordingNoticeVersion,retentionDays:days,purpose:'口语练习、语音转写、发音评测和教学反馈',
    processing:'录音及必要的文本会交由语音处理服务生成转写和反馈。学生可在本次练习中选择“边说边识别”。开启后，录音时就会向阿里云发送语音。取消录音不会计入练习，已发送的片段无法撤回。',
    storage:`录音的留存和回听规则见应用帮助手册。对话文本与发音反馈按 ${days} 天期限清理，必要的授权与操作记录另行保留。`,
    withdrawal:'停止授权后，已留存的原始录音会停止播放并清理。需要清除其他学习记录时请联系机构。'});
  async function consent(tx,tenant,student) {
    const row=(await tx.query(`SELECT id,status,notice_version,expires_at FROM speaking.recording_authorizations
      WHERE tenant_id=$1 AND student_membership_id=$2 ORDER BY (status='active') DESC,recorded_at DESC,id DESC LIMIT 1`,[tenant,student])).rows[0];
    if(!row)return {status:'not_recorded',allowed:false};
    const status=row.status!=='active'?row.status:!supportsRecordingNotice(row.notice_version)?'outdated':new Date(row.expires_at).getTime()<=now()?'expired':'active';
    return {status,allowed:status==='active',expiresAt:new Date(row.expires_at).toISOString()};
  }
  return {
    notice,
    summary:(actor,tenant,link)=>links.withChildAccess(actor,tenant,link,'learning_summary',async(tx,scope)=>{
      // Project only teaching outcomes: no transcript, raw state, audio, provider,
      // cost, or another child's identifiers can enter the family DTO.
      const tasks=(await tx.query(`SELECT t.id,t.title,t.status,r.active AS recipient_active,t.publication_id,t.due_at,v.metadata->>'description' AS learning_goal,c.name AS class_name,c.status AS class_status,
        e.status AS enrollment_status,g.status AS grant_status FROM speaking.learning_tasks t
        JOIN speaking.task_recipients r ON r.tenant_id=t.tenant_id AND r.task_id=t.id
        JOIN speaking.classes c ON c.tenant_id=t.tenant_id AND c.id=t.class_id
        JOIN speaking.course_versions v ON v.id=t.version_id
        JOIN speaking.tenant_courses g ON g.tenant_id=t.tenant_id AND g.version_id=t.version_id
        LEFT JOIN speaking.class_enrollments e ON e.tenant_id=t.tenant_id AND e.class_id=t.class_id AND e.membership_id=r.student_id
        WHERE t.tenant_id=$1 AND r.student_id=$2 ORDER BY t.created_at DESC,t.id`,[tenant,scope.studentId])).rows;
      const sessions=(await tx.query(`SELECT id,activity_id,task_id,status,started_at,jsonb_build_object('outcome',public_view->'outcome','rehearsal',public_view->'rehearsal','expiresAt',public_view->'expiresAt','taskComplete',public_view->'taskComplete','completedAt',public_view->'completedAt') AS public_view,public_view->'outcome' AS outcome,public_view->'rehearsal' AS rehearsal,public_view->>'expiresAt' AS expires_at,
        public_view->>'learnerRoleId' AS "roleId",public_view->>'versionId' AS "versionId",
        (SELECT coalesce(jsonb_agg(jsonb_build_object('id',g->'id','title',g->'title','completed',g->'completed','resultVersion',g->'resultVersion','result',g->'result')),'[]'::jsonb) FROM jsonb_array_elements(coalesce(public_view->'completionEvidence','[]'::jsonb)) g) AS goals FROM speaking.learning_sessions
        WHERE tenant_id=$1 AND student_id=$2 AND content_deleted_at IS NULL AND started_at >= $3
        ORDER BY started_at DESC,id DESC`,[tenant,scope.studentId,new Date(now()-days*day)])).rows;
      return {retentionDays:days,periods:[...new Set([Math.min(7,days),days])].map(period=>familyPeriodSummary(sessions,tasks,{days:period,now:now()})),tasks:await Promise.all(tasks.map(async task=>{
        const attempts=sessions.filter(s=>s.task_id===task.id),latest=attempts[0];
        const progress=taskProgress(await readTaskActivities(tx,tenant,task.id),attempts,now()),availability=await publicationAvailability(tx,task.publication_id,tenant);
        const count=k=>Math.max(0,Math.min(10000,Number.isSafeInteger(latest?.outcome?.[k])?latest.outcome[k]:0));
        return {id:task.id,title:task.title,notice:await taskNotice(tx,tenant,task.id),learningGoal:task.learning_goal,className:task.class_name,dueAt:task.due_at?new Date(task.due_at).toISOString():null,
          available:task.recipient_active&&task.status==='active'&&task.class_status==='active'&&task.enrollment_status==='active'&&task.grant_status==='active'&&availability.canContinue&&(!task.due_at||new Date(task.due_at).getTime()>now()),
          completed:progress.completed,progress:{completedActivities:progress.completedActivities,totalActivities:progress.totalActivities,activities:progress.activities.map(a=>({title:a.title,completed:a.completed,firstCompletedAt:a.firstCompletedAt,attempts:a.attempts,latest:a.latest?{status:a.latest.status,at:a.latest.at,mode:a.latest.mode}:null}))},availability,attempts:attempts.length,
          latest:latest?{status:learningSessionStatus(latest.public_view,latest.status,now()),kind:latest.rehearsal?.kind==='goal'?(latest.rehearsal.variant?'variant':'goal'):latest.rehearsal?'sentence':'task',at:new Date(latest.started_at).toISOString(),spoken:count('spoken'),written:count('written'),help:count('help'),skipped:count('skipped')}:null};
      }))};
    }),
    authorization:(actor,tenant,link)=>links.withChildAccess(actor,tenant,link,'recording_authorization',async(tx,scope)=>({notice:notice(),authorization:await consent(tx,tenant,scope.studentId)}),{allowUnavailable:true}),
    grant:(actor,tenant,link,input)=>links.withChildAccess(actor,tenant,link,'recording_authorization',async(tx,scope)=>{
      requireValue(input&&Object.keys(input).length===4&&['confirmed','noticeVersion','retentionDays','expiresAt'].every(k=>Object.hasOwn(input,k)),'INVALID_INPUT','授权信息不完整。');
      requireValue(input.confirmed===true&&input.noticeVersion===recordingNoticeVersion&&input.retentionDays===days,'AUTHORIZATION_NOTICE_CHANGED','请阅读并确认当前录音告知。',409);
      const expires=typeof input.expiresAt==='string'&&/Z$|[+-]\d{2}:\d{2}$/u.test(input.expiresAt)?Date.parse(input.expiresAt):NaN;
      requireValue(Number.isFinite(expires)&&expires>now()&&expires<=now()+366*day,'INVALID_AUTHORIZATION_PERIOD','请选择未来一年内的授权截止日期。');
      await tx.query("UPDATE speaking.recording_authorizations SET status='superseded' WHERE tenant_id=$1 AND student_membership_id=$2 AND status='active'",[tenant,scope.studentId]);
      const authId=randomUUID();
      await tx.query(`INSERT INTO speaking.recording_authorizations(id,tenant_id,student_membership_id,purpose,notice_version,source,evidence_reference,granted_at,expires_at,recorded_by)
        VALUES($1,$2,$3,'speech_practice',$4,'guardian',$5,$6,$7,$8)`,[authId,tenant,scope.studentId,recordingNoticeVersion,`guardian-link:${link}`,new Date(now()),new Date(expires),actor]);
      await learningAudit(tx,actor,tenant,'student.authorization_recorded',scope.studentId,{purpose:'speech_practice',noticeVersion:recordingNoticeVersion,retentionDays:days,guardianLinkId:link,authorizationId:authId});
      return consent(tx,tenant,scope.studentId);
    }),
    revoke:(actor,tenant,link)=>links.withChildAccess(actor,tenant,link,'recording_authorization',async(tx,scope)=>{
      const rows=await tx.query("UPDATE speaking.recording_authorizations SET status='revoked',revoked_by=$3,revoked_at=$4,revoke_reason='guardian_request' WHERE tenant_id=$1 AND student_membership_id=$2 AND status='active' RETURNING id",[tenant,scope.studentId,actor,new Date(now())]);
      if(rows.rows.length)await learningAudit(tx,actor,tenant,'student.authorization_revoked',scope.studentId,{reason:'guardian_request',guardianLinkId:link});
      return {ok:true};
    },{allowUnavailable:true}),
    // Handoff deliberately ends the parent's login; a child must authenticate as
    // themselves. It does not issue a parent-backed student session.
    handoff:(actor,tenant,link)=>links.withChildAccess(actor,tenant,link,'learning_summary',async(tx,scope)=>{
      await learningAudit(tx,actor,tenant,'guardian.device_handoff',scope.studentId,{guardianLinkId:link,mode:'student_login'});return {ok:true};
    }),
  };
}
