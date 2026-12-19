import {artBytes,claimResource} from './course-resources.mjs';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {shape} from './authoring-contract.mjs';
import {artBindingStyle,courseArtSlots,matchesArtSlot} from './course-art-description.mjs';
import {effectiveDraftArtSettings,validateCurriculumArt} from './curriculum-art-settings.mjs';
import {draftSpeech,rolesOf,speechHash,speechService} from './speech-profile.mjs';
import {voiceIds,supportsVoiceSelection} from './speech-voices.mjs';
import {check,digest,take} from './course-package-archive.mjs';

export async function imageAsset(files,assets,key,format){
  check(typeof key==='string'&&/^[a-f0-9]{64}$/u.test(key));
  const name=`assets/${key}.${format}`;
  if(!assets.has(name)){
    const bytes=take(files,name);
    check(bytes.length<=(format==='png'?5:2)*1024*1024);
    try{
      const image=sharp(bytes,{limitInputPixels:20000000,failOn:'warning'});
      const {width,height,format:type,pages}=await image.metadata();
      check(type===format&&(!pages||pages===1));
      await image.resize(1,1).raw().toBuffer();
      assets.set(name,{width,height,bytes});
    }catch{check(false,'无法读取图片 '+name);}
  }
  return assets.get(name);
}

export async function exportArt(tx,d,store,add){
  const {styleId,limits}=await effectiveDraftArtSettings(tx,d);
  const slots=courseArtSlots(d.proposal,styleId);
  const rows=(await tx.query('SELECT * FROM speaking.course_art_slots WHERE draft_id=$1',[d.id])).rows;
  const images=(await tx.query('SELECT * FROM speaking.course_art_assets WHERE draft_id=$1 ORDER BY created_at DESC,id DESC',[d.id])).rows.filter(a=>!a.archived);
  const cache=new Map();
  async function ref(image){
    check(image,'课时缺少已采用的配图');
    if(!cache.has(image.id)){
      const bytes=await artBytes(tx,store,image);
      check(bytes.length===image.bytes,'配图文件不完整');
      cache.set(image.id,add(bytes,'webp'));
    }
    return cache.get(image.id);
  }
  const bindings=[];
  for(const slot of slots){
    const row=rows.find(r=>r.slot_key===slot.key&&artBindingStyle(slot,r));
    const adopted=row?.asset_id?await ref(images.find(a=>a.id===row.asset_id)):null;
    const candidates=[];
    for(const image of images.slice(0,300).filter(a=>matchesArtSlot(slot,a,slots)).slice(0,6)){
      const key=await ref(image);
      if(key!==adopted&&!candidates.includes(key))candidates.push(key);
    }
    bindings.push({key:slot.key,style:artBindingStyle(slot,row)??styleId,adopted,skipped:!!row?.skipped,candidates});
  }
  return {settings:{styleId,limits},bindings};
}

export async function inspectArt(lesson,files,assets){
  const {settings,bindings}=lesson.art;
  shape(lesson.art,['settings','bindings']);
  const {styleId,limits}=validateCurriculumArt(settings);
  const slots=courseArtSlots(lesson.proposal,styleId);
  check(Array.isArray(bindings)&&bindings.length===slots.length,'配图位置数量不匹配');
  for(const [i,slot] of slots.entries()){
    const b=bindings[i];
    shape(b,['key','style','adopted','skipped','candidates']);
    check(b.key===slot.key&&Object.hasOwn(slot.styleFingerprints,b.style)&&typeof b.skipped==='boolean'
      &&(!b.skipped||b.adopted===null)&&Array.isArray(b.candidates)&&b.candidates.length<=6,'配图位置不匹配 '+slot.key);
    for(const key of [...b.candidates,...(b.adopted===null?[]:[b.adopted])]){
      const {bytes}=await imageAsset(files,assets,key,'webp');
      check(bytes.length<=1024*(slot.kind==='avatar'?100:2048),'配图过大 '+slot.key);
    }
  }
  return {slots,styleId,limits,bindings};
}

export async function writeArt(tx,id,art,assets,store,written,staged){
  const {styleId,limits,slots,bindings}=art;
  await tx.query('DELETE FROM speaking.course_art_slots WHERE draft_id=$1',[id]);
  await tx.query('UPDATE speaking.course_art_assets SET archived=true WHERE draft_id=$1 AND NOT archived',[id]);
  await tx.query(`INSERT INTO speaking.course_art_settings(draft_id,style_id,avatar_kb,background_kb)
    VALUES($1,$2,$3,$4) ON CONFLICT(draft_id) DO UPDATE SET style_id=$2,avatar_kb=$3,background_kb=$4`,[id,styleId,limits.avatarKB,limits.backgroundKB]);
  const ids=new Map();
  for(const [i,slot] of slots.entries()){
    const b=bindings[i],fingerprint=slot.styleFingerprints[b.style];
    async function save(hash,fp,position){
      const ref=fp+hash;
      if(ids.has(ref))return ids.get(ref);
      const {width,height,bytes}=assets.get(`assets/${hash}.webp`);
      const asset=randomUUID(), resource=staged?.get(slot.kind+'/'+hash);
      let key;
      if (resource) {
        check(resource.sha256===hash,'配图写入不完整');
        key=asset+'.webp';
      } else {
        check(!tx.resources,'缺少待提交配图');
        key=await store.put(bytes);
        written.push(key);
        check(digest(await store.read(key))===hash,'配图写入不完整');
      }
      await tx.query(`INSERT INTO speaking.course_art_assets(id,draft_id,slot_key,fingerprint,storage_key,bytes,width,height,kind,origin,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'upload',now()-$10::int*interval '1 millisecond')`,
        [asset,id,slot.key,fp,key,bytes.length,width,height,slot.kind,position]);
      if (resource) await tx.query('UPDATE speaking.course_art_assets SET resource_id=$2 WHERE id=$1',[asset,await claimResource(tx,resource)]);
      ids.set(ref,asset);
      return asset;
    }
    for(const [j,key] of b.candidates.entries())await save(key,slot.fingerprint,j);
    if(b.adopted||b.skipped)await tx.query('INSERT INTO speaking.course_art_slots(draft_id,slot_key,fingerprint,asset_id,skipped) VALUES($1,$2,$3,$4,$5)',
      [id,slot.key,fingerprint,b.adopted?await save(b.adopted,fingerprint,7):null,b.skipped]);
  }
}

const cast=proposal=>proposal.activities.flatMap(a=>rolesOf(a.package).map(r=>({activityId:a.id,roleId:r.id,name:r.nameZh??r.id})));
export async function exportSpeech(tx,d,config){
  const {profile,settings}=await draftSpeech(tx,d,config);
  return {provider:profile.provider,model:profile.model,defaultVoice:profile.defaultVoice,roles:cast(d.proposal).map(({activityId,roleId})=>({
    activityId,roleId,voiceId:profile.activities[activityId]?.roles[roleId]??profile.defaultVoice,
    mode:settings.roles?.find(c=>c.activityId===activityId&&c.roleId===roleId)?.mode??'auto'
  }))};
}
export async function targetSpeech(tx,config){
  const row=(await tx.query('SELECT * FROM speaking.platform_speech_settings WHERE id=1')).rows[0];
  const enabled=supportsVoiceSelection(config)?voiceIds.filter(id=>!row||row.enabled_voice_ids.includes(id)):[];
  const preferred=row?.default_voice??config.ttsVoice;
  return {defaultVoice:enabled.length&&!enabled.includes(preferred)?enabled[0]:preferred,enabledVoiceIds:enabled};
}
export function mapSpeech(lesson,base,config){
  const speech=lesson.speech,roles=cast(lesson.proposal),fallbacks=[];
  shape(speech,['provider','model','defaultVoice','roles']);
  check([speech.provider,speech.model,speech.defaultVoice].every(v=>typeof v==='string'&&v.length<=200),'声音设置不完整');
  check(Array.isArray(speech.roles)&&speech.roles.length===roles.length,'角色音色数量不匹配');
  const match=id=>speech.provider==='dashscope'&&base.enabledVoiceIds.includes(id);
  const defaultVoice=match(speech.defaultVoice)?speech.defaultVoice:base.defaultVoice;
  const profile={schemaVersion:'speech-profile-v1',model:config.ttsModel,provider:'dashscope',serviceFingerprint:speechService(config),defaultVoice,
    activities:Object.fromEntries(lesson.proposal.activities.map(a=>[a.id,{roles:Object.create(null)}]))};
  const settings={...base,defaultVoice,roles:roles.map(({activityId,roleId,name},i)=>{
    const c=speech.roles[i];
    shape(c,['activityId','roleId','mode','voiceId']);
    check(c.activityId===activityId&&c.roleId===roleId&&['auto','manual'].includes(c.mode)&&typeof c.voiceId==='string'&&c.voiceId.length<=128,'角色音色引用无效');
    const voiceId=match(c.voiceId)?c.voiceId:base.defaultVoice;
    if(!match(c.voiceId))fallbacks.push({activityId,roleId,name,from:c.voiceId,to:voiceId});
    profile.activities[activityId].roles[roleId]=voiceId;
    return c.mode==='manual'&&match(c.voiceId)?{activityId,roleId,mode:'manual',voiceId}:{activityId,roleId,mode:'auto'};
  })};
  return {profile,settings,signature:speechHash(profile),fallbacks};
}
