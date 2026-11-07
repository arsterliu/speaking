import {courseArtSlots,artBindingStyle} from '../../server/course-art-description.mjs';
import {effectiveDraftArtSettings} from '../../server/curriculum-art-settings.mjs';

// Fixture-only user decision: keep adopted pictures, explicitly skip missing art.
// Never adopt an unreviewed candidate on behalf of a test's creator.
export async function skipMissingArt(database,id){
  const d=(await database.query('SELECT d.*,r.proposal FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE d.id=$1',[id])).rows[0];
  const settings=await effectiveDraftArtSettings(database,d),slots=courseArtSlots(d.proposal,settings.styleId);
  const rows=(await database.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[id])).rows;
  for(const slot of slots){
    const row=rows.find(r=>r.slot_key===slot.key&&artBindingStyle(slot,r));if(row)continue;
    await database.query('INSERT INTO speaking.course_art_slots(draft_id,slot_key,fingerprint,skipped) VALUES($1,$2,$3,true) ON CONFLICT(draft_id,slot_key) DO UPDATE SET fingerprint=$3,asset_id=NULL,skipped=true',[id,slot.key,slot.fingerprint]);
  }
}
