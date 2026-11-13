import {randomUUID} from 'node:crypto';
import {createProvider,normalizeSynthesizedAudio} from './providers.mjs';
import {shape,uuid} from './authoring-contract.mjs';
import {requireValue} from './errors.mjs';
import {speechHash,speechService} from './speech-profile.mjs';
import {speechSample,sampleVersion,validVoice,supportsVoiceSelection} from './speech-voices.mjs';

export function createSpeechPreview(database,{settings,providerFactory,now=Date.now,autoRun=true}={}){
  const tasks=new Set(),controllers=new Set();let closed=false;
  async function cleanup(){
    await database.query("UPDATE speaking.speech_preview_requests SET status='unknown',error_code='REQUEST_UNCERTAIN',finished_at=$1 WHERE status='running' AND lease_until<$1",[new Date(now())]);
    await database.query('UPDATE speaking.speech_preview_requests SET audio_bytes=NULL WHERE audio_bytes IS NOT NULL AND expires_at<$1',[new Date(now())]);
    await database.query("DELETE FROM speaking.speech_preview_requests WHERE created_at<$1 AND status NOT IN ('queued','running')",[new Date(now()-30*86400000)]);
  }
  const timer=autoRun?setInterval(()=>{void cleanup().catch(()=>{});},60000):null;timer?.unref();
  async function owned(actor,tenant,id){
    const r=(await database.query('SELECT * FROM speaking.speech_preview_requests WHERE id=$1 AND actor_id=$2 AND tenant_id IS NOT DISTINCT FROM $3::uuid',[uuid(id),actor,tenant])).rows[0];
    requireValue(r,'CONTENT_NOT_FOUND','没有这次音色试听。',404);await settings.previewAccess(actor,tenant,r.draft_id);return r;
  }
  const view=r=>({id:r.id,status:r.status,voiceId:r.voice_id,expiresAt:r.expires_at,available:r.status==='ready'&&!!(r.audio_bytes||r.audio_source_id)&&new Date(r.expires_at).getTime()>now(),message:r.status==='unknown'?'本次结果待核实，不会自动重试。':r.status==='failed'?'试听暂未成功，可稍后明确重新试听。':null});
  async function execute(row){
    const controller=new AbortController();controllers.add(controller);const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
    try{
      await settings.previewAccess(row.actor_id,row.tenant_id,row.draft_id);
      const provider=providerFactory?providerFactory():createProvider({mode:'live',config:settings.config});
      const audio=await provider.synthesize({text:speechSample,voice:row.voice_id},signal);
      audio.bytes=normalizeSynthesizedAudio(audio.bytes);
      requireValue(Buffer.isBuffer(audio?.bytes)&&audio.bytes.length>44&&audio.bytes.length<=2*1024*1024&&audio.bytes.toString('ascii',0,4)==='RIFF'&&audio.bytes.toString('ascii',8,12)==='WAVE','TTS_INVALID_AUDIO','试听音频无效。',502);
      await settings.previewAccess(row.actor_id,row.tenant_id,row.draft_id);
      await database.query("UPDATE speaking.speech_preview_requests SET status='ready',mime_type='audio/wav',audio_bytes=$2,expires_at=$3,finished_at=$4,metrics=$5::jsonb WHERE id=$1 AND status='running'",[row.id,audio.bytes,new Date(now()+1800000),new Date(now()),JSON.stringify({inputCharacters:[...speechSample].length})]);
    }catch(error){await database.query("UPDATE speaking.speech_preview_requests SET status=$2,error_code=$3,finished_at=$4 WHERE id=$1 AND status='running'",[row.id,['TimeoutError','AbortError'].includes(error.name)||!error.code?'unknown':'failed',String(error.code??'REQUEST_UNCERTAIN').slice(0,80),new Date(now())]);}
    finally{controllers.delete(controller);}
  }
  async function start(actor,tenant,input){
    shape(input,['requestId','voiceId','sampleVersion','confirmed','draftId']);uuid(input.requestId);validVoice(input.voiceId);
    requireValue(input.confirmed===true&&input.sampleVersion===sampleVersion,'SPEECH_CONFIRM_REQUIRED','请确认试听将使用语音服务额度。');
    const draftId=input.draftId?uuid(input.draftId):null;
    await settings.previewAccess(actor,tenant,draftId);requireValue(supportsVoiceSelection(settings.config),'SPEECH_UNSUPPORTED_MODEL','当前服务不支持音色选择。',409);
    requireValue(!closed,'SERVICE_UNAVAILABLE','试听服务正在关闭。',503);
    const s=await settings.settings();requireValue(s.enabled_voice_ids.includes(input.voiceId)||draftId&&(await settings.getDraft(actor,tenant,draftId)).roles.some(r=>r.voiceId===input.voiceId),'SPEECH_VOICE_INVALID','这个音色暂不开放试听。');
    const fingerprint=speechHash({tenant,input}),service=speechService(settings.config);
    const reserved=await database.transaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`speech-preview-scope:${tenant??'platform'}`]);
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`speech-preview-actor:${actor}`]);
      const old=(await tx.query('SELECT * FROM speaking.speech_preview_requests WHERE actor_id=$1 AND request_id=$2',[actor,input.requestId])).rows[0];
      if(old){requireValue(old.fingerprint===fingerprint,'REQUEST_CONFLICT','操作编号与试听内容不一致。',409);return {row:old};}
      const cached=(await tx.query("SELECT * FROM speaking.speech_preview_requests WHERE actor_id=$1 AND tenant_id IS NOT DISTINCT FROM $2::uuid AND draft_id IS NOT DISTINCT FROM $3::uuid AND voice_id=$4 AND model=$5 AND service_fingerprint=$6 AND sample_version=$7 AND status='ready' AND (audio_bytes IS NOT NULL OR audio_source_id IS NOT NULL) AND expires_at>$8 ORDER BY created_at DESC LIMIT 1",[actor,tenant,draftId,input.voiceId,settings.config.ttsModel,service,sampleVersion,new Date(now())])).rows[0];
      // Persist an alias with its own request fingerprint so a retried click cannot change meaning.
      const counts=(await tx.query(`SELECT count(*) FILTER(WHERE actor_id=$1 AND status='running' AND lease_until>$3)::int AS running,
        count(*) FILTER(WHERE actor_id=$1 AND created_at>$3::timestamptz-interval '1 minute' AND dispatched_at IS NOT NULL)::int AS minute,
        count(*) FILTER(WHERE actor_id=$1 AND dispatched_at IS NOT NULL)::int AS day,
        count(*) FILTER(WHERE tenant_id IS NOT DISTINCT FROM $2::uuid AND dispatched_at IS NOT NULL)::int AS scope,
        count(*) FILTER(WHERE actor_id=$1)::int AS requests
        FROM speaking.speech_preview_requests WHERE created_at>date_trunc('day',$3::timestamptz AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`,[actor,tenant,new Date(now())])).rows[0];
      requireValue(counts.requests<200&&(cached||counts.running===0&&counts.minute<6&&counts.day<30&&counts.scope<200),'SPEECH_PREVIEW_LIMIT','试听次数较多或已有试听处理中，请稍后再试。',429);
      const id=randomUUID(),row=(await tx.query(`INSERT INTO speaking.speech_preview_requests(id,actor_id,tenant_id,draft_id,request_id,fingerprint,voice_id,model,service_fingerprint,sample_version,status,lease_until,dispatched_at,mime_type,expires_at,audio_source_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,[id,actor,tenant,draftId,input.requestId,fingerprint,input.voiceId,settings.config.ttsModel,service,sampleVersion,cached?'ready':'running',new Date(now()+35000),cached?null:new Date(now()),cached?.mime_type??null,cached?.expires_at??null,cached?(cached.audio_source_id??cached.id):null])).rows[0];
      return {row,send:!cached};
    });
    if(reserved.send){const task=execute(reserved.row);tasks.add(task);void task.catch(()=>{}).finally(()=>tasks.delete(task));}
    return view(reserved.row);
  }
  async function status(actor,tenant,id){return view(await owned(actor,tenant,id));}
  async function audio(actor,tenant,id){const r=await owned(actor,tenant,id);requireValue(view(r).available,'MEDIA_EXPIRED','试听音频已过期，请明确重新试听。',410);
    const media=r.audio_source_id?(await database.query('SELECT * FROM speaking.speech_preview_requests WHERE id=$1 AND actor_id=$2 AND tenant_id IS NOT DISTINCT FROM $3::uuid AND draft_id IS NOT DISTINCT FROM $4::uuid',[r.audio_source_id,actor,tenant,r.draft_id])).rows[0]:r;
    requireValue(media?.audio_bytes&&new Date(media.expires_at).getTime()>now(),'MEDIA_EXPIRED','试听音频已过期，请明确重新试听。',410);return {bytes:media.audio_bytes,mimeType:media.mime_type};}
  return {start,status,audio,cleanup,drain:()=>Promise.allSettled([...tasks]),async close(){closed=true;if(timer)clearInterval(timer);for(const c of controllers)c.abort();await Promise.allSettled([...tasks]);}};
}
