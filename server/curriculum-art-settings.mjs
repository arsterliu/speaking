import {shape} from './authoring-contract.mjs';
import {requireValue} from './errors.mjs';
import {defaultArtLimits,validateArtLimits} from './course-art-files.mjs';
import {courseArtStyle,courseArtStyles,resolveArtStyle} from './course-art-description.mjs';

export const frozenArtStates=['pending','approved','published'];
export function validateCurriculumArt(value){
  shape(value,['enabled','styleId','limits']);
  requireValue(value.enabled===undefined||typeof value.enabled==='boolean','ART_INVALID','图片设置无效。');
  // Keep the legacy field readable, but an old client cannot enable unattended work.
  return{enabled:false,styleId:resolveArtStyle(value.styleId).id,limits:validateArtLimits(value.limits)};
}
export async function curriculumArtSettings(tx,id){
  const row=(await tx.query('SELECT * FROM speaking.curriculum_art_settings WHERE curriculum_id=$1',[id])).rows[0];
  return{enabled:false,styleId:row?.style_id??courseArtStyle.id,limits:row?{avatarKB:row.avatar_kb,backgroundKB:row.background_kb}:{...defaultArtLimits},version:row?.version??0};
}
export function artSettingsDTO(value){return{...value,style:courseArtStyles.find(s=>s.id===value.styleId)?.name,styles:courseArtStyles.map(({prompt,...s})=>s)};}
export async function saveNewCurriculumArt(tx,id,actor,input){
  const value=input===undefined?{enabled:false,styleId:courseArtStyle.id,limits:{...defaultArtLimits}}:validateCurriculumArt(input);
  await tx.query('INSERT INTO speaking.curriculum_art_settings(curriculum_id,actor_id,enabled,style_id,avatar_kb,background_kb) VALUES($1,$2,$3,$4,$5,$6)',[id,actor,value.enabled,value.styleId,value.limits.avatarKB,value.limits.backgroundKB]);
}
export async function effectiveDraftArtSettings(tx,d,{lock=false}={}){
  const local=(await tx.query('SELECT * FROM speaking.course_art_settings WHERE draft_id=$1',[d.id])).rows[0];
  const parent=d.curriculum_id?(await tx.query(`SELECT s.*,c.title FROM speaking.curriculum_art_settings s JOIN speaking.authoring_curricula c ON c.id=s.curriculum_id WHERE s.curriculum_id=$1 AND EXISTS(SELECT 1 FROM speaking.authoring_plans p WHERE p.curriculum_id=c.id)${lock?' FOR SHARE OF s':''}`,[d.curriculum_id])).rows[0]:null;
  const row=parent&&!(local&&frozenArtStates.includes(d.approval))?parent:local;
  let curriculum=null;
  if(parent){const plan=(await tx.query('SELECT id FROM speaking.authoring_plans WHERE curriculum_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',[parent.curriculum_id])).rows[0];curriculum={id:parent.curriculum_id,title:parent.title,planId:plan?.id??null,enabled:false,version:parent.version,frozen:!!local&&frozenArtStates.includes(d.approval)};}
  return{styleId:row?.style_id??courseArtStyle.id,limits:row?{avatarKB:row.avatar_kb,backgroundKB:row.background_kb}:{...defaultArtLimits},curriculum};
}
export async function freezeDraftArtSettings(tx,d){
  if(!d.curriculum_id)return;
  const s=await effectiveDraftArtSettings(tx,d,{lock:true});
  await tx.query('INSERT INTO speaking.course_art_settings(draft_id,style_id,avatar_kb,background_kb) VALUES($1,$2,$3,$4) ON CONFLICT(draft_id) DO UPDATE SET style_id=$2,avatar_kb=$3,background_kb=$4',[d.id,s.styleId,s.limits.avatarKB,s.limits.backgroundKB]);
}
