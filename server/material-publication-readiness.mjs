// Read-only guidance after the caller has authorized the plan or draft.
// Keep this outside publication source snapshots/content hashes.
export async function materialPublicationReadiness(tx,{materialId,revision,tenant,actor,canManage=false,sourceValid=true,draftId,selectionId}){
  const material=(await tx.query(`SELECT m.owner_tenant_id,m.state,m.allow_adapt,m.visibility,m.latest_revision,m.public_revision,
    EXISTS(SELECT 1 FROM speaking.material_shared_revisions r WHERE r.material_id=m.id AND r.revision=$2) AS shared
    FROM speaking.materials m WHERE m.id=$1`,[materialId,revision])).rows[0];
  const scope=tenant?'tenant_private':'platform_shared';
  const valid=Boolean(sourceValid&&material?.state==='active'&&material.allow_adapt);
  const shared=Boolean(material?.owner_tenant_id===null&&material.visibility==='platform_shared'&&material.shared);
  const confirmation=draftId&&selectionId?(await tx.query(`SELECT u.confirmed_by,u.confirmed_at FROM speaking.course_material_uses u
    JOIN speaking.authoring_drafts d ON d.id=u.draft_id AND d.selection_id=u.selection_id
    JOIN speaking.material_selections s ON s.id=u.selection_id
    WHERE u.draft_id=$1 AND u.selection_id=$2 AND s.material_id=$3 AND s.revision=$4 AND u.scope='platform_shared'`,[draftId,selectionId,materialId,revision])).rows[0]:null;
  const code=!valid?'source_unavailable':!tenant&&!shared&&!confirmation?'course_use_required':'ready';
  return {scope,ready:code==='ready',code,materialId,revision,latestRevision:material?.latest_revision??null,publicRevision:material?.public_revision??null,
    draftId,selectionId,materialShared:shared,courseUseConfirmed:!!confirmation,
    canConfirmCourseUse:Boolean(draftId&&selectionId&&valid&&canManage&&tenant===null&&material?.owner_tenant_id===null),
    canManageMaterial:Boolean(canManage&&material&&material.owner_tenant_id===tenant)};
}
