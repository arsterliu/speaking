import {randomUUID} from 'node:crypto';
import {loadConfig} from './providers.mjs';
import {requireValue} from './errors.mjs';
import {shape,uuid,stableJson} from './authoring-contract.mjs';
import {catalogVersion,speechVoices,voiceIds,validVoice,supportsVoiceSelection,sampleVersion,speechSample} from './speech-voices.mjs';
import {draftSpeech,resolveSpeech,speechHash,speechService,rolesOf} from './speech-profile.mjs';

export async function initializeSpeechSettings(db,config){
  new URL(config.ttsUrl);requireValue(typeof config.ttsVoice==='string'&&config.ttsVoice.length>0&&config.ttsVoice.length<=100,'SPEECH_VOICE_INVALID','默认音色配置无效。');
  return db.transaction(async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(187031,28)');
    const old=(await tx.query('SELECT * FROM speaking.platform_speech_settings WHERE id=1')).rows[0];
    if(old)return old;
    if(supportsVoiceSelection(config))validVoice(config.ttsVoice);
    return (await tx.query('INSERT INTO speaking.platform_speech_settings(id,default_voice,enabled_voice_ids,legacy_baseline) VALUES(1,$1,$2::jsonb,$3::jsonb) RETURNING *',[config.ttsVoice,JSON.stringify(supportsVoiceSelection(config)?voiceIds:[]),JSON.stringify({ttsModel:config.ttsModel,ttsVoice:config.ttsVoice,ttsUrl:config.ttsUrl,resolverVersion:'role-voice-v1'})])).rows[0];
  });
}
export function createSpeechSettings(database,{publication,config=loadConfig(),now=Date.now}={}){
  async function platform(actor){await publication.access(actor,null);}
  async function settings(tx=database){return (await tx.query('SELECT * FROM speaking.platform_speech_settings WHERE id=1')).rows[0];}
  const editable=()=>supportsVoiceSelection(config);
  async function initialized(tx=database){const s=await settings(tx);requireValue(s,'SPEECH_NOT_INITIALIZED','音色设置尚未初始化，请联系平台管理员。',409);return s;}
  async function context(tx,actor,tenant,id,write=false){
    const d=await publication.artAccess(tx,actor,tenant,uuid(id),write);
    if(write)requireValue(d.canEdit,'CONTENT_FORBIDDEN','没有这份工作稿的编辑权限。',403);
    return d;
  }
  async function event(tx,actor,tenant,input,action,draftId,work){
    uuid(input.requestId);const fingerprint=speechHash({tenant,input,action,draftId});
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`speech-write:${actor}:${input.requestId}`]);
    const old=(await tx.query('SELECT * FROM speaking.content_workflow_events WHERE actor_id=$1 AND request_id=$2',[actor,input.requestId])).rows[0];
    if(old){requireValue(old.fingerprint===fingerprint,'REQUEST_CONFLICT','操作编号与内容不一致。',409);return old.response;}
    const result=await work();
    await tx.query('INSERT INTO speaking.content_workflow_events(id,tenant_id,actor_id,request_id,action,fingerprint,draft_id,details,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)',[randomUUID(),tenant,actor,input.requestId,action,fingerprint,draftId,JSON.stringify({revision:result.revision??null}),JSON.stringify(result)]);
    await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[randomUUID(),actor,tenant,action,draftId??actor,JSON.stringify({revision:result.revision??null})]);
    return result;
  }
  async function catalog(actor,tenant,draftId){
    if(tenant||draftId){requireValue(draftId,'CONTENT_FORBIDDEN','请从有权编辑的工作稿选择音色。',403);await database.transaction(tx=>context(tx,actor,tenant,draftId));}else await platform(actor);
    const s=await settings();return {catalogVersion,ready:!!s,editable:!!s&&editable(),reason:!s?'音色设置尚未初始化。':!editable()?'当前语音模型尚不支持后台选择音色。':null,
      voices:speechVoices.filter(v=>s?.enabled_voice_ids.includes(v.id)),sampleVersion,sample:speechSample};
  }
  async function getSettings(actor){await platform(actor);const s=await settings();
    const usage=(await database.query("SELECT status,count(*)::int AS calls,coalesce(sum((metrics->>'inputCharacters')::int),0)::int AS known_characters FROM speaking.speech_preview_requests WHERE dispatched_at IS NOT NULL GROUP BY status")).rows;
    return {ready:!!s,editable:!!s&&editable(),version:s?.version??0,defaultVoice:s?.default_voice??config.ttsVoice,enabledVoiceIds:s?.enabled_voice_ids??[],voices:speechVoices,model:config.ttsModel,previewUsage:usage,reason:!s?'请先在服务所在机器初始化音色设置。':!editable()?'当前语音模型尚不支持后台选择音色。':null};}
  async function saveSettings(actor,input){
    await platform(actor);shape(input,['requestId','version','defaultVoice','enabledVoiceIds']);validVoice(input.defaultVoice);
    requireValue(editable(),'SPEECH_UNSUPPORTED_MODEL','当前语音服务不支持音色选择。',409);
    requireValue(Array.isArray(input.enabledVoiceIds)&&input.enabledVoiceIds.length>0&&input.enabledVoiceIds.length<=voiceIds.length&&new Set(input.enabledVoiceIds).size===input.enabledVoiceIds.length&&input.enabledVoiceIds.includes(input.defaultVoice),'SPEECH_VOICE_INVALID','请保留默认音色并选择可用音色。');input.enabledVoiceIds.forEach(validVoice);
    return database.transaction(async tx=>event(tx,actor,null,input,'speech.defaults_saved',null,async()=>{
      await initialized(tx);const row=(await tx.query('UPDATE speaking.platform_speech_settings SET default_voice=$1,enabled_voice_ids=$2::jsonb,version=version+1,updated_by=$3,updated_at=$4 WHERE id=1 AND version=$5 RETURNING version',[input.defaultVoice,JSON.stringify(input.enabledVoiceIds),actor,new Date(now()),input.version])).rows[0];
      requireValue(row,'SPEECH_SETTINGS_CHANGED','音色设置已变化，请刷新后保存。',409);return {version:row.version,saved:true};
    }));
  }
  async function getDraft(actor,tenant,id){return database.transaction(async tx=>{
    const d=await context(tx,actor,tenant,id),s=await initialized(tx),speech=await draftSpeech(tx,d,config);
    const prior=speech.change_kind==='voice'&&d.revision>1?await draftSpeech(tx,{...d,revision:d.revision-1},config):null;
    const changes=prior?d.proposal.activities.flatMap(a=>rolesOf(a.package).filter(r=>prior.profile.activities[a.id]?.roles[r.id]!==speech.profile.activities[a.id]?.roles[r.id]).map(r=>({nameZh:r.nameZh,before:prior.profile.activities[a.id]?.roles[r.id]??prior.profile.defaultVoice,after:speech.profile.activities[a.id]?.roles[r.id]??speech.profile.defaultVoice}))):[];
    if(prior&&prior.profile.defaultVoice!==speech.profile.defaultVoice)changes.unshift({nameZh:'默认声音',before:prior.profile.defaultVoice,after:speech.profile.defaultVoice});
    const suggested=editable()?resolveSpeech(d.proposal,config,{defaultVoice:s.default_voice,enabledVoiceIds:s.enabled_voice_ids}):null;
    return {revision:d.revision,signature:speech.signature,defaultVoice:speech.profile.defaultVoice,roles:d.proposal.activities.flatMap(a=>rolesOf(a.package).map(r=>({activityId:a.id,activityTitle:a.title,roleId:r.id,nameZh:r.nameZh,relationshipZh:r.relationshipZh,voiceId:speech.profile.activities[a.id]?.roles[r.id]??speech.profile.defaultVoice,mode:speech.settings.roles?.find(c=>c.activityId===a.id&&c.roleId===r.id)?.mode??'auto'}))),
      voices:speechVoices,enabledVoiceIds:s.enabled_voice_ids,defaultsVersion:s.version,suggestion:suggested,changes,editable:d.canEdit&&!['pending','published'].includes(d.approval)&&editable(),supported:editable(),state:d.approval,changeKind:speech.change_kind};
  });}
  async function saveDraft(actor,tenant,id,input){
    shape(input,['requestId','revision','defaultVoice','roles','useCurrentDefaults','defaultsVersion']);
    requireValue(editable(),'SPEECH_UNSUPPORTED_MODEL','当前语音服务不支持音色选择。',409);
    return database.transaction(async tx=>{
      const d=await context(tx,actor,tenant,id,true);
      return event(tx,actor,tenant,input,'speech.revision_created',id,async()=>{
        requireValue(d.revision===input.revision,'CONTENT_CHANGED','工作稿已变化，请刷新后保存。',409);
        const busy=(await tx.query("SELECT id FROM speaking.authoring_jobs WHERE target_draft_id=$1 AND operation='revise' AND base_revision=$2 AND status NOT IN ('adopted','canceled') LIMIT 1",[id,d.revision])).rows;
        requireValue(!busy.length,'AUTHORING_CHANGED','请先采用或结束当前修改方案，再调整人物声音。',409);
        const s=await initialized(tx),old=await draftSpeech(tx,d,config);
        let baseline={...old.settings},choices=input.roles??old.settings.roles??[];
        if(input.useCurrentDefaults===true){requireValue(input.roles===undefined&&input.defaultVoice===undefined,'SPEECH_VOICE_INVALID','请单独采用平台建议。');requireValue(input.defaultsVersion===s.version,'SPEECH_SETTINGS_CHANGED','平台建议已变化，请刷新后再采用。',409);baseline={defaultVoice:s.default_voice,enabledVoiceIds:s.enabled_voice_ids,roles:[]};choices=[];}
        else {requireValue(input.useCurrentDefaults===undefined||input.useCurrentDefaults===false,'SPEECH_VOICE_INVALID','音色操作无效。');
          if(input.defaultVoice!==undefined){validVoice(input.defaultVoice);requireValue(s.enabled_voice_ids.includes(input.defaultVoice)||old.profile.defaultVoice===input.defaultVoice,'SPEECH_VOICE_INVALID','默认声音暂不开放选择。');baseline.defaultVoice=input.defaultVoice;}}
        // The saved baseline drives automatic choices; new manual choices use the current allow-list.
        const resolving=choices.filter(c=>c.mode==='manual'||old.settings.roles?.some(p=>p.mode==='manual'&&p.activityId===c.activityId&&p.roleId===c.roleId));
        const profile=resolveSpeech(d.proposal,config,{...baseline,enabledVoiceIds:baseline.enabledVoiceIds.filter(v=>s.enabled_voice_ids.includes(v))},resolving,input.useCurrentDefaults?undefined:old.profile);
        for(const c of choices.filter(c=>c.mode==='manual'))requireValue(s.enabled_voice_ids.includes(c.voiceId)||old.profile.activities[c.activityId]?.roles[c.roleId]===c.voiceId,'SPEECH_VOICE_INVALID','音色暂不开放新选择。');
        const settingsValue={...baseline,roles:choices.filter(c=>c.mode==='manual')};
        if(stableJson(profile)===stableJson(old.profile)&&stableJson(settingsValue)===stableJson(old.settings))return {revision:d.revision,unchanged:true};
        const revision=d.revision+1;
        await tx.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',[id,revision,d.job_id,JSON.stringify(d.proposal),JSON.stringify(d.review)]);
        await tx.query('INSERT INTO speaking.authoring_revision_speech(draft_id,revision,profile,settings,signature,change_kind,created_by) VALUES($1,$2,$3::jsonb,$4::jsonb,$5,\'voice\',$6)',[id,revision,JSON.stringify(profile),JSON.stringify(settingsValue),speechHash(profile),actor]);
        await tx.query("UPDATE speaking.authoring_reviews SET state='invalidated' WHERE draft_id=$1 AND state='approved'",[id]);
        await tx.query("UPDATE speaking.authoring_drafts SET revision=$2,approval='unreviewed',updated_at=$3 WHERE id=$1",[id,revision,new Date(now())]);
        return {revision,saved:true,requiresPreview:true};
      });
    });
  }
  async function previewAccess(actor,tenant,draftId){
    if(draftId)return database.transaction(tx=>context(tx,actor,tenant,draftId,true));
    requireValue(tenant===null,'CONTENT_FORBIDDEN','请从工作稿试听人物声音。',403);await platform(actor);
  }
  return {catalog,getSettings,saveSettings,getDraft,saveDraft,previewAccess,settings:initialized,config,now};
}
