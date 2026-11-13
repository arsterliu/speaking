import {courseArtManifestFor} from './course-art-manifest.mjs';
import {courseArtPreparationFor} from './course-art-preparation.mjs';
import {courseArtStyle} from './course-art-description.mjs';
import {defaultArtLimits} from './course-art-files.mjs';
import {frozenArtStates} from './curriculum-art-settings.mjs';
import {createOralCourse} from './oral-course.mjs';
import {previewVerified} from './course-preview.mjs';

// Only consume draft IDs from an already-authorized query. No models or writes.
export async function readDraftReadiness(db,drafts,{actor}={}){
  if(!drafts.length)return new Map();
  const ids=drafts.map(d=>d.id);
  const settings=(await db.query(`SELECT d.id,
    l.style_id AS local_style,l.avatar_kb AS local_avatar,l.background_kb AS local_background,
    c.style_id AS parent_style,c.avatar_kb AS parent_avatar,c.background_kb AS parent_background
    FROM speaking.authoring_drafts d LEFT JOIN speaking.course_art_settings l ON l.draft_id=d.id
    LEFT JOIN speaking.curriculum_art_settings c ON c.curriculum_id=d.curriculum_id
      AND EXISTS(SELECT 1 FROM speaking.authoring_plans p WHERE p.curriculum_id=d.curriculum_id)
    WHERE d.id=ANY($1::uuid[])`,[ids])).rows;
  const slots=(await db.query(`SELECT s.*,a.bytes,a.width,a.height,a.kind FROM speaking.course_art_slots s
    LEFT JOIN speaking.course_art_assets a ON a.id=s.asset_id WHERE s.draft_id=ANY($1::uuid[])`,[ids])).rows;
  const previews=(await db.query(`SELECT p.id,p.draft_id,p.actor_id,p.activity_id,p.runtime_version,
    jsonb_build_object('learnerRoleId',p.state->'learnerRoleId','previewMode',p.state->'previewMode',
      'previewArtSignature',p.state->'previewArtSignature','previewSpeechSignature',p.state->'previewSpeechSignature',
      'previewVerification',p.state->'previewVerification','provider',p.state->'provider','courseVersion',p.state->'courseVersion',
      'status',p.state->'status','skipped',p.state->'skipped','completedGoals',p.state->'completedGoals') AS state
    FROM speaking.authoring_previews p
    JOIN speaking.authoring_drafts d ON d.id=p.draft_id AND d.revision=p.revision
    WHERE p.draft_id=ANY($1::uuid[]) AND p.state->>'status'='completed' ORDER BY p.updated_at DESC`,[ids])).rows;
  const speech=(await db.query(`SELECT s.draft_id,s.signature FROM speaking.authoring_revision_speech s
    JOIN speaking.authoring_drafts d ON d.id=s.draft_id AND d.revision=s.revision WHERE s.draft_id=ANY($1::uuid[])`,[ids])).rows;
  const byDraft=rows=>{const map=new Map();for(const row of rows){const list=map.get(row.draft_id)??[];list.push(row);map.set(row.draft_id,list);}return map;};
  const slotMap=byDraft(slots),previewMap=byDraft(previews),settingMap=new Map(settings.map(s=>[s.id,s])),speechMap=new Map(speech.map(s=>[s.draft_id,s.signature]));
  return new Map(drafts.map(d=>{
    const s=settingMap.get(d.id)??{},prefix=s.parent_style&&!(s.local_style&&frozenArtStates.includes(d.approval))?'parent':'local';
    const effective={styleId:s[`${prefix}_style`]??courseArtStyle.id,limits:{avatarKB:s[`${prefix}_avatar`]??defaultArtLimits.avatarKB,backgroundKB:s[`${prefix}_background`]??defaultArtLimits.backgroundKB}};
    const rows=slotMap.get(d.id)??[],art=courseArtManifestFor(d,{settings:effective,rows}),artPreparation=courseArtPreparationFor(d,{settings:effective,manifest:art,rows});
    const completed=previewMap.get(d.id)??[];
    const previewProgress=d.proposal.activities.map(a=>{
      const adapter=createOralCourse(a.package),valid=completed.filter(p=>artPreparation.ready&&p.activity_id===a.id&&previewVerified(p,adapter,artPreparation.signature,speechMap.get(d.id)));
      const roles=adapter.availableRoles?.map(r=>({...r,completed:valid.some(p=>p.state.learnerRoleId===r.id),verifiedPreviewId:valid.find(p=>p.state.learnerRoleId===r.id&&p.actor_id===actor)?.id??null}));
      return{id:a.id,title:a.title,completed:roles?roles.every(r=>r.completed):!!valid.length,verifiedPreviewId:valid.find(p=>p.actor_id===actor)?.id??null,...(roles?{roles}:{})};
    });
    return[d.id,{art,artPreparation,previewProgress}];
  }));
}
