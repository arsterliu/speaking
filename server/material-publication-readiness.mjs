// Read-only guidance after the caller has authorized the plan or draft.
// Keep this outside publication source snapshots/content hashes.
export async function materialPublicationReadiness(tx,{materialId,revision,tenant,actor,canManage=false,sourceValid=true}){
  const material=(await tx.query(`SELECT m.owner_tenant_id,m.state,m.allow_adapt,m.visibility,m.latest_revision,m.public_revision,
    EXISTS(SELECT 1 FROM speaking.material_shared_revisions r WHERE r.material_id=m.id AND r.revision=$2) AS shared
    FROM speaking.materials m WHERE m.id=$1`,[materialId,revision])).rows[0];
  const scope=tenant?'tenant_private':'platform_shared';
  const valid=Boolean(sourceValid&&material?.state==='active'&&material.allow_adapt);
  const shared=Boolean(material?.owner_tenant_id===null&&material.visibility==='platform_shared'&&material.shared);
  const code=!valid?'source_unavailable':!tenant&&!shared?'revision_not_shared':'ready';
  return {scope,ready:code==='ready',code,materialId,revision,latestRevision:material?.latest_revision??null,publicRevision:material?.public_revision??null,
    canManageMaterial:Boolean(canManage&&material&&material.owner_tenant_id===tenant)};
}
