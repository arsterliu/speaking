// Only publish metadata crosses institutions. Issue text, people and learning
// records never enter an affected class's notification.
export async function readCourseUpdate(tx,tenant,publicationId){
  if(!publicationId)return null;
  const r=(await tx.query(`SELECT p.id,p.revision,p.snapshot->'proposal'->>'title' AS title,st.state,m.state AS source_state,m.allow_adapt
    FROM speaking.course_issues i JOIN speaking.course_publications p ON p.id=i.replacement_publication_id
    JOIN speaking.course_publication_state st ON st.publication_id=p.id JOIN speaking.material_selections s ON s.id=p.selection_id JOIN speaking.materials m ON m.id=s.material_id
    WHERE i.publication_id=$1 AND i.state='resolved' AND (p.owner_tenant_id=$2 OR p.visibility='platform_shared') ORDER BY i.updated_at DESC,i.id DESC LIMIT 1`,[publicationId,tenant])).rows[0];
  if(!r)return null;const available=r.state==='active'&&r.source_state==='active'&&r.allow_adapt;
  return{publicationId:r.id,title:r.title,revision:r.revision,available,message:available?'这份课程已有经核对的修订版。原任务和成果保留，请查看新版后按需重新布置。':'关联的修订版暂不可使用，原学习记录保留，请联系内容负责人。'};
}
