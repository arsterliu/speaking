import {courseArtSlots,courseArtStyle,artBindingStyle} from './course-art-description.mjs';
import {effectiveDraftArtSettings} from './curriculum-art-settings.mjs';
export {courseArtSlots} from './course-art-description.mjs';
export async function courseArtManifest(tx,d){
  const settings=await effectiveDraftArtSettings(tx,d);
  const rows=(await tx.query('SELECT s.*,a.bytes,a.width,a.height,a.kind FROM speaking.course_art_slots s LEFT JOIN speaking.course_art_assets a ON a.id=s.asset_id WHERE s.draft_id=$1',[d.id])).rows;
  return courseArtManifestFor(d,{settings,rows});
}
export function courseArtManifestFor(d,{settings,rows}){
  const limits=settings.limits;
  const activities={};
  const styleId=settings.styleId,slots=courseArtSlots(d.proposal,styleId);
  for(const slot of slots){
    const row=rows.find(r=>r.slot_key===slot.key&&artBindingStyle(slot,r));
    if(!row?.asset_id||row.bytes>limits[slot.kind==='avatar'?'avatarKB':'backgroundKB']*1024)continue;
    const activity=activities[slot.activityId]??={avatars:{}};
    const asset={id:row.asset_id,bytes:row.bytes,width:row.width,height:row.height};
    if(slot.kind==='avatar')activity.avatars[slot.roleId]=asset;else activity.background=asset;
  }
  // Preserve the original default-style review hash for already-reviewed drafts.
  return{limits,...(styleId!==courseArtStyle.id?{styleId}:{}),activities};
}
export function artContains(art,id){return art?.background?.id===id||Object.values(art?.avatars??{}).some(a=>a.id===id);}
