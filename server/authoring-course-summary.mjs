import { courseStatus, attentionStatuses, courseAction } from '../public/workspace-course-state.js';
import {courseWorkflow} from '../public/course-workflow.js';
import {readDraftReadiness} from './course-readiness.mjs';

// One read model for navigation and counts. Detail/mutation APIs still check source access.
export async function readCourseSummaries(db, {tenant=null, actor, canManage=false, membershipId=null}) {
  const params=[tenant,canManage,actor,membershipId];
  const drafts=(await db.query(`SELECT d.id AS "draftId",origin.job_id AS id,d.revision,d.approval,
    r.proposal->>'title' AS title,r.proposal AS "_proposal",(r.review->>'ready')::boolean AS "machineReady",
    o.source_snapshot->>'title' AS "sourceTitle",s.material_id AS "materialId",o.batch_id AS "batchId",o.curriculum_id AS "curriculumId",curr.title AS "curriculumTitle",
    (r.review->>'importPending')::boolean AS "importPending",
    pkg.value->>'unit' AS "packageUnit",(pkg.value->>'order')::integer AS "packageOrder",
    GREATEST(d.updated_at,COALESCE(j.updated_at,d.updated_at)) AS "updatedAt",
    j.id AS "revisionJobId",j.status AS "revisionStatus",j.base_revision AS "baseRevision",j.mode AS "revisionMode"
    FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision
    JOIN speaking.authoring_revisions origin ON origin.draft_id=d.id AND origin.revision=1
    JOIN speaking.authoring_jobs o ON o.id=origin.job_id JOIN speaking.material_selections s ON s.id=d.selection_id LEFT JOIN speaking.authoring_curricula curr ON curr.id=o.curriculum_id
    LEFT JOIN LATERAL jsonb_each(CASE WHEN o.operation='import' THEN to_jsonb(curr)->'package_state' END) pkg ON pkg.value->>'draftId'=d.id::text
    LEFT JOIN LATERAL (SELECT id,status,base_revision,updated_at,requirements->>'practiceMode' AS mode FROM speaking.authoring_jobs
      WHERE target_draft_id=d.id AND operation='revise' AND owner_tenant_id IS NOT DISTINCT FROM $1::uuid
      AND ($2::boolean OR created_by=$3) ORDER BY created_at DESC,id DESC LIMIT 1) j ON true
    WHERE d.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR d.created_by=$3 OR EXISTS(
      SELECT 1 FROM speaking.authoring_draft_editors e WHERE e.draft_id=d.id AND e.tenant_id=$1 AND e.membership_id=$4))`,params)).rows;
  const jobs=(await db.query(`SELECT j.id,j.id AS "jobId",j.status AS state,
    COALESCE(j.requirements->'coursePlan'->>'title',j.source_snapshot->>'title') AS title,
    j.source_snapshot->>'title' AS "sourceTitle",s.material_id AS "materialId",j.batch_id AS "batchId",j.curriculum_id AS "curriculumId",curr.title AS "curriculumTitle",j.updated_at AS "updatedAt"
    FROM speaking.authoring_jobs j JOIN speaking.material_selections s ON s.id=j.selection_id LEFT JOIN speaking.authoring_curricula curr ON curr.id=j.curriculum_id
    WHERE j.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR j.created_by=$3)
    AND j.operation='create' AND j.target_draft_id IS NULL AND j.status<>'canceled'`,params.slice(0,3))).rows;
  const plans=(await db.query(`SELECT DISTINCT ON(curriculum_id) id,curriculum_id FROM speaking.authoring_plans
    WHERE owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR created_by=$3)
    ORDER BY curriculum_id,created_at DESC,id DESC`,params.slice(0,3))).rows;
  const readiness=await readDraftReadiness(db,drafts.map(d=>({id:d.draftId,revision:d.revision,approval:d.approval,proposal:d._proposal})),{actor});
  return [...drafts.map(({_proposal,...d})=>{
    const revision=d.baseRevision===d.revision&&!['adopted','canceled'].includes(d.revisionStatus)&&d.revisionJobId
      &&d.approval!=='pending'&&(d.approval!=='published'||d.revisionMode==='fill');
    const state=revision?(d.revisionStatus==='reviewable'?'candidate':d.revisionStatus)
      :d.approval==='unreviewed'&&d.machineReady===false?'needs_revision':d.approval;
    return {...d,state,jobId:revision?d.revisionJobId:null,workflow:courseWorkflow({...d,state,...readiness.get(d.draftId)})};
  }),...jobs].map(c=>({...c,planId:plans.find(p=>p.curriculum_id===c.curriculumId)?.id??null,label:c.workflow?.label??courseStatus[c.state]??'已保存',action:c.workflow?.action??courseAction(c.state),needsAttention:attentionStatuses.includes(c.state)}))
    .sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt));
}

export function attachCourseSummaries(rows,courses){
  return rows.map(row=>{
    const current=courses.find(c=>row.draftId?c.draftId===row.draftId:c.id===row.jobId);
    return {...row,...(current?{courseId:current.id,currentState:current.state,currentLabel:current.label,currentAction:current.action,currentJobId:current.jobId,workflow:current.workflow}: {})};
  });
}
