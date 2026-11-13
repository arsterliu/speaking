import { createHash,randomUUID } from 'node:crypto';
import { assertPublicationUsable,restorePublishedActivities } from './course-publication.mjs';
import {speechForActivity} from './speech-profile.mjs';
import { courseRuntimeHash } from './learning-catalog.mjs';
import { stableJson } from './authoring-contract.mjs';
import { requireValue } from './errors.mjs';

export const assignmentHash=input=>createHash('sha256').update(stableJson(input)).digest('hex');
export function selectActivities(snapshot,ids) {
  const all=snapshot.proposal.activities;
  requireValue(Array.isArray(ids)&&ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>all.some(a=>a.id===id)),'INVALID_ACTIVITIES','请从这份课程版本中选择至少一个活动。');
  const selected=all.filter(a=>ids.includes(a.id)),missing=[...new Set(selected.flatMap(a=>a.prerequisites).filter(id=>!ids.includes(id)))];
  requireValue(!missing.length,'ACTIVITY_PREREQUISITES',`请同时选入前置活动：${missing.map(id=>all.find(a=>a.id===id)?.title).join('、')}。`,409);
  return selected;
}
export async function materializeActivities(tx,p,tenant) {
  // Serialize public-course projection across tenants, without mutating releases.
  await tx.query('SELECT id FROM speaking.course_publications WHERE id=$1 FOR UPDATE',[p.id]);
  const adapters=restorePublishedActivities(p.snapshot),result=[];
  for(const a of p.snapshot.proposal.activities) {
    let version=(await tx.query('SELECT version_id FROM speaking.publication_activity_versions WHERE publication_id=$1 AND activity_id=$2',[p.id,a.id])).rows[0]?.version_id;
    if(!version){
      const adapter=adapters.find(x=>x.id===a.id).adapter,runtime=p.snapshot.runtime.activities.find(x=>x.id===a.id);
      const definition={kind:'oral',packageSource:runtime.packageSource,runtimeHash:courseRuntimeHash,...(p.snapshot.speech?{speech:speechForActivity(p.snapshot.speech.profile,a.id)}:{}),...(p.snapshot.art?.activities[a.id]?{art:p.snapshot.art.activities[a.id]}:{})};
      const metadata={title:a.title,description:p.snapshot.proposal.description,steps:adapter.course.steps.length};
      version=randomUUID();
      await tx.query(`INSERT INTO speaking.course_versions(id,course_key,engine_version,content_hash,definition,metadata,owner_tenant_id,reviewed_by,review_note,published_at)
        VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10)`,[version,runtime.courseKey,runtime.engineVersion,assignmentHash({publication:p.id,activity:a.id,definition}),JSON.stringify(definition),JSON.stringify(metadata),p.owner_tenant_id,p.published_by,p.snapshot.review.note,p.published_at]);
      await tx.query('INSERT INTO speaking.publication_activity_versions VALUES($1,$2,$3)',[p.id,a.id,version]);
    }
    await tx.query("INSERT INTO speaking.tenant_courses(tenant_id,version_id,status) VALUES($1,$2,'active') ON CONFLICT(tenant_id,version_id) DO NOTHING",[tenant,version]);
    result.push({...a,versionId:version});
  }
  return result;
}
export async function readTaskActivities(tx,tenant,task) {
  const rows=(await tx.query(`SELECT a.activity_id AS id,a.version_id AS "versionId",a.title,a.minutes,a.prerequisites,v.definition FROM speaking.learning_task_activities a JOIN speaking.course_versions v ON v.id=a.version_id WHERE a.tenant_id=$1 AND a.task_id=$2 ORDER BY a.position`,[tenant,task])).rows;
  return rows.map(({definition,...a})=>{const pkg=definition.kind==='oral'?JSON.parse(definition.packageSource):null;return{...a,...(definition.art?{art:definition.art}:{}),...(pkg?.schemaVersion==='oral-scene-package-v1'?{roles:pkg.roles.filter(r=>r.playable).map(r=>({id:r.id,nameZh:r.nameZh,relationshipZh:r.relationshipZh,goals:pkg.turns.filter(t=>t.speakerRoleId===r.id).map(t=>t.goal.labelZh)}))}:{})};});
}
export async function taskNotice(tx,tenant,task) {
  const row=(await tx.query("SELECT created_at FROM speaking.audit_events WHERE tenant_id=$1 AND target_id=$2 AND action='task.deadline_changed' ORDER BY created_at DESC,id DESC LIMIT 1",[tenant,task])).rows[0];
  return row?{at:row.created_at,message:'老师已调整这项练习的截止时间，请以当前任务页为准。'}:null;
}
export function taskProgress(activities,records,now=Date.now()) {
  const list=activities.map(a=>{
    const attempts=records.filter(r=>(r.activity_id??'legacy')===a.id),full=attempts.filter(r=>!(r.public_view??r.result)?.rehearsal);
    const complete=full.filter(r=>{const view=r.public_view??r.result;return view?.taskComplete??(r.status==='completed');}).sort((a,b)=>new Date((a.public_view??a.result)?.completedAt??a.started_at??a.startedAt)-new Date((b.public_view??b.result)?.completedAt??b.started_at??b.startedAt));
    const latest=full[0],view=latest?.public_view??latest?.result,active=attempts.find(r=>r.status==='active'&&(r.public_view??r.result)?.expiresAt>now);
    return {...a,completed:complete.length>0,firstCompletedAt:(complete[0]?.public_view??complete[0]?.result)?.completedAt??complete[0]?.started_at??complete[0]?.startedAt??null,
      attempts:full.length,rehearsals:attempts.length-full.length,activeSessionId:active?.id??null,
      latest:latest?{id:latest.id,status:latest.status==='completed'&&view?.taskComplete===false?'ended':latest.status==='active'&&view?.expiresAt<=now?'stopped':latest.status,at:latest.started_at??latest.startedAt,
        mode:view?.outcome?.spoken?(view.outcome.written?'mixed':'audio'):view?.outcome?.written?'text':'none',outcome:view?.outcome??null}:null};
  });
  for(const a of list){a.blockedBy=a.prerequisites.filter(id=>!list.find(other=>other.id===id)?.completed);a.ready=a.blockedBy.length===0;}
  return{activities:list,completed:list.length>0&&list.every(a=>a.completed),completedActivities:list.filter(a=>a.completed).length,totalActivities:list.length,
    nextActivityId:list.find(a=>!a.completed&&a.ready)?.id??null};
}
export async function activityAssignment(tx,row,activityId,{write=false,continuation=false}={}) {
  const activities=await readTaskActivities(tx,row.tenant_id,row.id??row.task_id);
  const chosen=activityId??(activities.length===1?activities[0].id:null);
  const a=activities.find(a=>a.id===chosen);requireValue(a,'ACTIVITY_REQUIRED','请选择老师布置的一个活动。',409);
  if(write&&row.publication_id)await assertPublicationUsable(tx,row.publication_id,row.tenant_id,{continuation});
  const v=(await tx.query(`SELECT v.*,g.status AS grant_status FROM speaking.course_versions v JOIN speaking.tenant_courses g ON g.version_id=v.id WHERE v.id=$1 AND g.tenant_id=$2`,[a.versionId,row.tenant_id])).rows[0];
  requireValue(v,'COURSE_NOT_FOUND','活动版本暂不可用。',409);
  return{...row,definition:v.definition,metadata:v.metadata,engine_version:v.engine_version,course_key:v.course_key,version_id:a.versionId,
    grant_status:v.grant_status,activity_id:a.id,activity_title:a.title,taskActivities:activities};
}
export async function publicationAvailability(tx,id,tenant) {
  if(!id)return{canStart:true,canContinue:true,reason:null};
  const row=(await tx.query(`SELECT st.state,st.reason,m.state AS source_state,m.allow_adapt FROM speaking.course_publications p
    JOIN speaking.course_publication_state st ON st.publication_id=p.id JOIN speaking.material_selections s ON s.id=p.selection_id JOIN speaking.materials m ON m.id=s.material_id
    WHERE p.id=$1 AND (p.owner_tenant_id=$2 OR p.visibility='platform_shared')`,[id,tenant])).rows[0];
  const canContinue=!!(row?.allow_adapt&&['active','stopped'].includes(row.state)&&!['revoked','deleted'].includes(row.source_state));
  const canStart=canContinue&&row.state==='active'&&row.source_state==='active';
  return{canStart,canContinue,reason:canStart?null:canContinue?'老师正在调整课程，已开始的活动可以继续。':'这份课程暂不可练习，已有学习记录保留。'};
}
