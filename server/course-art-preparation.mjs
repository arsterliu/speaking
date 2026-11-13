import {createHash} from 'node:crypto';
import {stableJson} from './authoring-contract.mjs';
import {courseArtSlots,artBindingStyle} from './course-art-description.mjs';
import {courseArtManifest} from './course-art-manifest.mjs';
import {effectiveDraftArtSettings} from './curriculum-art-settings.mjs';

// Readiness describes explicit image decisions, not whether generation succeeded.
// Candidate creation never changes this signature or adopts a picture.
export async function courseArtPreparation(tx,d,{manifest}={}){
  const settings=await effectiveDraftArtSettings(tx,d);
  manifest??=await courseArtManifest(tx,d);
  const rows=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[d.id])).rows;
  return courseArtPreparationFor(d,{settings,manifest,rows});
}
export function courseArtPreparationFor(d,{settings,manifest,rows}){
  const slots=courseArtSlots(d.proposal,settings.styleId).map(slot=>{
    const row=rows.find(r=>r.slot_key===slot.key&&artBindingStyle(slot,r));
    const art=manifest.activities[slot.activityId];
    const asset=slot.kind==='avatar'?art?.avatars[slot.roleId]:art?.background;
    return{key:slot.key,activityId:slot.activityId,assetId:asset?.id??null,skipped:!!row?.skipped&&!asset};
  });
  const adopted=slots.filter(s=>s.assetId).length,skipped=slots.filter(s=>s.skipped).length;
  return{ready:slots.every(s=>s.assetId||s.skipped),total:slots.length,adopted,skipped,resolved:adopted+skipped,
    signature:createHash('sha256').update(stableJson(slots)).digest('hex'),
    activities:d.proposal.activities.map(a=>{const own=slots.filter(s=>s.activityId===a.id);return{id:a.id,ready:own.every(s=>s.assetId||s.skipped),total:own.length,resolved:own.filter(s=>s.assetId||s.skipped).length};})};
}
