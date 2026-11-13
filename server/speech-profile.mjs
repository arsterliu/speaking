import {createHash} from 'node:crypto';
import {stableJson,shape} from './authoring-contract.mjs';
import {requireValue} from './errors.mjs';
import {roleVoices} from './role-speech.mjs';
import {voiceIds,validVoice,preferredVoices,supportsVoiceSelection} from './speech-voices.mjs';
export const speechHash=value=>createHash('sha256').update(stableJson(value)).digest('hex');
export const speechService=config=>speechHash({model:config.ttsModel,url:config.ttsUrl});
export const rolesOf=pkg=>pkg?.roles??pkg?.rolePlan?.roles??[];
export function legacySpeech(proposal,config){
  return {schemaVersion:'speech-profile-v1',provider:'dashscope',model:config.ttsModel,serviceFingerprint:speechService(config),defaultVoice:config.ttsVoice,
    activities:Object.fromEntries(proposal.activities.map(a=>[a.id,{roles:Object.fromEntries(roleVoices(rolesOf(a.package),config))}]))};
}
export function resolveSpeech(proposal,config,baseline,choices=[],previous){
  requireValue(supportsVoiceSelection(config),'SPEECH_UNSUPPORTED_MODEL','当前语音服务尚不支持后台选音色。',409);
  requireValue(Array.isArray(choices)&&choices.length<=24,'SPEECH_VOICE_INVALID','人物声音设置不完整。');
  const known=new Map(proposal.activities.flatMap(a=>rolesOf(a.package).map(r=>[JSON.stringify([a.id,r.id]),r]))),seen=new Set();
  for(const c of choices){shape(c,['activityId','roleId','mode','voiceId']);const key=JSON.stringify([c.activityId,c.roleId]);
    requireValue(known.has(key)&&!seen.has(key)&&['auto','manual'].includes(c.mode),'SPEECH_VOICE_INVALID','人物已变化，请刷新后选择声音。');seen.add(key);if(c.mode==='manual')validVoice(c.voiceId);else requireValue(c.voiceId===undefined,'SPEECH_VOICE_INVALID','自动建议不接受手动音色。');}
  const profile={schemaVersion:'speech-profile-v1',provider:'dashscope',model:config.ttsModel,serviceFingerprint:speechService(config),defaultVoice:baseline.defaultVoice,activities:{}};
  for(const a of proposal.activities){
    const cast=[...rolesOf(a.package)].sort((x,y)=>x.id.localeCompare(y.id)),used=new Set(),resolved=Object.create(null);
    for(const r of cast){const c=choices.find(c=>c.activityId===a.id&&c.roleId===r.id);if(c?.mode==='manual'){
      requireValue(baseline.enabledVoiceIds.includes(c.voiceId)||previous?.activities[a.id]?.roles[r.id]===c.voiceId,'SPEECH_VOICE_INVALID','这个音色暂不开放新选择。');resolved[r.id]=c.voiceId;used.add(c.voiceId);}}
    for(const r of cast)if(!choices.some(c=>c.activityId===a.id&&c.roleId===r.id)&&previous?.activities[a.id]?.roles[r.id])used.add(previous.activities[a.id].roles[r.id]);
    for(const r of cast)if(!resolved[r.id]){const old=previous?.activities[a.id]?.roles[r.id];
      const explicit=choices.some(c=>c.activityId===a.id&&c.roleId===r.id);
      const voice=!explicit&&old?old:[...preferredVoices(r),...voiceIds].find(v=>baseline.enabledVoiceIds.includes(v)&&!used.has(v))??baseline.defaultVoice;
      resolved[r.id]=voice;used.add(voice);}
    profile.activities[a.id]={roles:resolved};
  }
  return profile;
}
export function speechForActivity(speech,activityId){if(!speech)return null;return {schemaVersion:speech.schemaVersion,provider:speech.provider,model:speech.model,serviceFingerprint:speech.serviceFingerprint,defaultVoice:speech.defaultVoice,roles:speech.activities[activityId]?.roles??{}};}
export function speechRuntime(config,profile){
  if(!profile)return config;
  requireValue(profile.schemaVersion==='speech-profile-v1'&&profile.model===config.ttsModel&&profile.serviceFingerprint===speechService(config),'SPEECH_PROFILE_MISMATCH','课程语音配置与当前服务不一致，请联系平台管理员。',409);
  return {...config,ttsVoice:profile.defaultVoice,speechProfile:profile};
}
export const sessionVoice=(session,config)=>session?.speech?.roles?.[session.learnerRoleId]??config.speechProfile?.roles?.[session?.learnerRoleId]??config.ttsVoice;
export async function draftSpeech(tx,d,config){
  const row=(await tx.query('SELECT * FROM speaking.authoring_revision_speech WHERE draft_id=$1 AND revision=$2',[d.id,d.revision])).rows[0];
  if(row)return {...row,explicit:true};
  const platform=(await tx.query('SELECT * FROM speaking.platform_speech_settings WHERE id=1')).rows[0];
  const legacy=platform?.legacy_baseline??{ttsModel:config.ttsModel,ttsVoice:config.ttsVoice,ttsUrl:config.ttsUrl};
  const profile=legacySpeech(d.proposal,legacy);
  return {profile,signature:speechHash(profile),settings:{defaultVoice:legacy.ttsVoice,enabledVoiceIds:voiceIds,roles:[]},change_kind:'initial',explicit:false};
}
export async function saveRevisionSpeech(tx,d,config,{previous,kind='initial'}={}){
  const platform=(await tx.query('SELECT * FROM speaking.platform_speech_settings WHERE id=1')).rows[0];
  if(!platform&&!previous)return;
  const base=previous?.settings??{defaultVoice:platform.default_voice,enabledVoiceIds:platform.enabled_voice_ids,roles:[]};
  const known=new Set(d.proposal.activities.flatMap(a=>rolesOf(a.package).map(r=>JSON.stringify([a.id,r.id]))));
  const settings={...base,roles:(base.roles??[]).filter(c=>known.has(JSON.stringify([c.activityId,c.roleId])))};
  const profile=supportsVoiceSelection(config)?resolveSpeech(d.proposal,config,base,settings.roles,previous?.profile)
    :previous?{...previous.profile,activities:Object.fromEntries(d.proposal.activities.map(a=>[a.id,{roles:Object.fromEntries(rolesOf(a.package).map(r=>[r.id,previous.profile.activities[a.id]?.roles[r.id]??base.defaultVoice]))}]))}:legacySpeech(d.proposal,platform.legacy_baseline);
  await tx.query('INSERT INTO speaking.authoring_revision_speech(draft_id,revision,profile,settings,signature,change_kind,created_by) VALUES($1,$2,$3::jsonb,$4::jsonb,$5,$6,$7)',[d.id,d.revision,JSON.stringify(profile),JSON.stringify(settings),speechHash(profile),kind,d.created_by]);
}
