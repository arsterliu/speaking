import {createHash} from 'node:crypto';
import {stableJson} from './authoring-contract.mjs';
import {requireValue} from './errors.mjs';

export const courseArtStyles = Object.freeze([Object.freeze({
  id: 'warm-storybook-v1',
  name: '温暖儿童绘本',
  description: '柔和暖色、圆润线条，适合低龄课堂。',
  prompt: 'Warm children’s storybook illustration. Muted cream, sage green, warm yellow and soft terracotta palette; clean rounded outlines, simple readable shapes, gentle daylight, lightly textured matte colors, friendly natural character proportions. Use the same palette, line treatment, lighting and proportions for every image in this course. No text, lettering, captions, logos or watermarks.',
}),Object.freeze({
  id: 'clean-cartoon-v1', name: '清爽卡通', description: '明亮清晰、简洁色块，人物和物品容易辨认。',
  prompt: 'Clean contemporary cartoon illustration for children’s English lessons. Bright restrained sky blue, mint, coral and cream palette; crisp smooth outlines, simple flat color shapes with minimal cel shading, readable silhouettes, friendly moderately stylized proportions, even soft lighting and uncluttered composition. Use the same palette, line weight, shading and proportions for every image in this course. No photorealism, elaborate textures, text, lettering, captions, logos or watermarks.',
}),Object.freeze({
  id: 'soft-watercolor-v1', name: '柔和水彩', description: '淡雅色彩、轻柔笔触，呈现纸上插画质感。',
  prompt: 'Soft watercolor illustration for children’s English lessons. Delicate translucent washes on warm ivory paper, gentle powder blue, dusty rose, pale ochre and sage palette; loose fine pencil contours, subtle watercolor blooms and paper grain, friendly natural character proportions, soft diffused daylight and generous quiet space. Use the same palette, brushwork, paper texture and proportions for every image in this course. No photorealism, heavy black outlines, glossy 3D effects, text, lettering, captions, logos or watermarks.',
})]);
export const courseArtStyle = courseArtStyles[0];
export function resolveArtStyle(id = courseArtStyle.id) {
  const style=courseArtStyles.find(style=>style.id===id);
  requireValue(style,'ART_STYLE_INVALID','请选择有效的配图画风。');return style;
}
const hash = value => createHash('sha256').update(stableJson(value)).digest('hex');
const text = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const unique = values => [...new Map(values.map(value => [stableJson(value), value])).values()]
  .sort((a, b) => stableJson(a).localeCompare(stableJson(b)));
const identity = role => ({id: role.id, nameZh: text(role.nameZh, 60), relationshipZh: text(role.relationshipZh)});
// Rendering defaults are suggestions, never claims about the source material.
// Seed by identity rather than list position so reordering lessons/roles cannot change a character.
const clothingColors=['muted sky blue','soft terracotta','warm ochre yellow','dusty rose','muted teal','soft lavender','warm coral','slate blue'];
const hairSilhouettes=['short softly cropped hair','a neat side-parted short hairstyle','a rounded chin-length bob','medium-length hair swept back','long hair tied in a low ponytail','hair gathered in a simple bun'];
const faceSilhouettes=['a softly oval face with longer cheeks','a round face with full cheeks','a softly square face with a broader jaw','a heart-shaped face with a wider forehead and narrower chin'];
const clothingSilhouettes=['a simple round-neck top','a shirt with a clearly visible collar','overalls over a plain top','a simple zip-up hoodie'];
function characterDesign(role){
  const character=identity(role),seed=hash(character);
  return{character,fallbackAppearance:{clothingColor:clothingColors[parseInt(seed.slice(0,8),16)%clothingColors.length],hairSilhouette:hairSilhouettes[parseInt(seed.slice(8,16),16)%hairSilhouettes.length],faceSilhouette:faceSilhouettes[parseInt(seed.slice(16,24),16)%faceSilhouettes.length],clothingSilhouette:clothingSilhouettes[parseInt(seed.slice(24,32),16)%clothingSilhouettes.length]}};
}

function lessonContext(activity) {
  const pkg = activity.package;
  return {
    title: text(pkg.title ?? activity.title),
    context: text(pkg.contextZh ?? pkg.description),
    stages: (pkg.stages ?? pkg.tasks ?? []).slice(0, 20).map(stage => ({
      title: text(stage.titleZh), context: text(stage.contextZh),
    })),
    facts: (pkg.facts ?? []).slice(0, 60).map(fact => ({
      text: text(fact.textEn), certainty: text(fact.certainty, 40),
    })),
    dialogue: (pkg.turns ?? []).slice(0, 60).map(turn => ({
      speaker: turn.speakerRoleId, to: turn.addresseeRoleId, text: text(turn.text),
    })),
    vocabulary: (pkg.outputVocabulary ?? []).slice(0, 50).map(word => text(word, 100)),
  };
}

// Conservative matching: repeated IDs alone, or repeated role names alone, do not establish identity.
// The full scene description must match before backgrounds are shared.
export function courseArtSlots(proposal, styleId = courseArtStyle.id) {
  const style=resolveArtStyle(styleId);
  const slots = (proposal?.activities ?? []).flatMap(activity => {
    const pkg = activity.package, roles = pkg.roles ?? pkg.rolePlan?.roles ?? [];
    const lesson = lessonContext(activity), characters = roles.map(identity);
    const legacyScene = {title: activity.title, context: pkg.contextZh ?? pkg.description ?? '', stages: pkg.stages ?? [], roles: roles.map(r => ({id: r.id, nameZh: r.nameZh, relationshipZh: r.relationshipZh}))};
    const {dialogue, vocabulary, ...setting} = lesson;
    return [{
      key: JSON.stringify([activity.id, 'background']), activityId: activity.id,
      kind: 'background', title: `${activity.title} · 场景背景`, lesson, characters,
      group: hash({kind: 'background', sceneId: pkg.sceneId, setting, characters}),
      legacyFingerprint: hash(legacyScene),
    }, ...roles.map(role => ({
      key: JSON.stringify([activity.id, 'avatar', role.id]), activityId: activity.id, roleId: role.id,
      kind: 'avatar', title: `${activity.title} · ${role.nameZh}`, lesson, role: identity(role),
      group: hash({kind: 'avatar', role: identity(role), ...(!role.relationshipZh ? {setting} : {})}),
      legacyFingerprint: hash({role, scene: legacyScene.title}),
    }))];
  });
  return slots.map(slot => {
    const peers = slots.filter(other => other.group === slot.group);
    const description = {
      course: text(proposal.title),
      ...(slot.kind === 'avatar' ? {character: slot.role} : {characters: slot.characters}),
      scenes: unique(peers.map(peer => peer.lesson)),
    };
    const {group, lesson, role, characters, ...result} = slot;
    const styleFingerprints=Object.fromEntries(courseArtStyles.map(preset=>[preset.id,hash({style:preset.id,group,kind:slot.kind,description})]));
    // Prompt improvements must not invalidate adopted images, previews or queued work.
    // Keep rendering guidance outside the identity/content fingerprint.
    const generationContext=slot.kind==='avatar'?{
      target:characterDesign(slot.role),
      cast:unique(peers.flatMap(peer=>{
        const pkg=proposal.activities.find(activity=>activity.id===peer.activityId).package;
        return(pkg.roles??pkg.rolePlan?.roles??[]).map(characterDesign);
      })),
    }:undefined;
    return {...result, description, ...(generationContext?{generationContext}:{}), styleId:style.id, styleFingerprints, fingerprint: styleFingerprints[style.id],
      reuseCount: peers.length, uses: peers.map(peer => ({key: peer.key, title: peer.title}))};
  });
}

export function matchesArtSlot(slot, row, slots = [slot]) {
  if (row.fingerprint === slot.fingerprint) return true;
  const original = slots.find(other => other.key === row.slot_key);
  return slot.styleId===courseArtStyle.id && original?.fingerprint === slot.fingerprint && row.fingerprint === original.legacyFingerprint;
}

// Changing the preferred style affects future candidates; explicitly adopted images remain visible.
export function artBindingStyle(slot,row) {
  if(!row)return null;
  return Object.entries(slot.styleFingerprints).find(([,fingerprint])=>fingerprint===row.fingerprint)?.[0]
    ?? (row.fingerprint===slot.legacyFingerprint?courseArtStyle.id:null);
}

export function artGroupState(slot, rows) {
  const keys = new Set(slot.uses.map(use => use.key));
  return hash({style:slot.styleId,bindings:rows.filter(row => keys.has(row.slot_key)).map(row => ({
    key: row.slot_key, fingerprint: row.fingerprint, assetId: row.asset_id, skipped: row.skipped,
  })).sort((a, b) => a.key.localeCompare(b.key))});
}
