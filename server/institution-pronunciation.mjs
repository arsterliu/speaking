import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { normalizeAudio, inputAudioHash } from './audio.mjs';
import { pcmFromWave, validateAssessmentResult } from './pronunciation-assessment.mjs';
import { loadTencentConfig, assertTencentConfig, normalizeTencentReference, createTencentAssessor, tencentFailureDetails, tencentResultDetails } from './pronunciation-tencent.mjs';
import { creditReservation } from './pronunciation-cost.mjs';
import { requireValue, fault } from './errors.mjs';
import { reserveService, beginUsage, finishUsage } from './service-usage.mjs';
import { feedbackDto } from './learning-feedback.mjs';
import { createFeedbackWaiters } from './feedback-wait.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const adapterHash=hash(readFileSync(new URL('./pronunciation-tencent.mjs',import.meta.url),'utf8').replace(/\r\n/gu,'\n'));
// Only accepted task turns with an ordinary reply can produce automatic feedback.
// The reference is always the stored ASR text, never a client-supplied correction.
export function automaticAssessmentReference(attempt) {
  if(attempt?.inputMode!=='audio'||attempt.technicalError||attempt.informationComplete!==true
    ||!['answer','question','choice'].includes(attempt.understanding?.intent)
    ||!attempt.response||attempt.response.recovery||attempt.response.fallbackReason)return null;
  try{return normalizeTencentReference(attempt.transcript);}catch{return null;}
}
export function createInstitutionPronunciation(database,{session,now=Date.now,config=loadTencentConfig,assessorFactory=createTencentAssessor,normalize=normalizeAudio}={}) {
  const jobs=new Set(),shutdown=new AbortController(),waiters=createFeedbackWaiters();
  function settings() {try{const value=config();assertTencentConfig(value);return value;}catch{throw fault('FEEDBACK_UNAVAILABLE','发音反馈暂未开放，口语对话仍可继续。',503);}}
  function available(){try{settings();return true;}catch{return false;}}
  async function allowed(tx,p,id,idle=false) {
    const row=await session(tx,p,id,true);
    requireValue(['active','completed'].includes(row.status)&&row.public_view?.expiresAt>now(),'FEEDBACK_CLOSED','本次录音反馈窗口已结束，已保存的反馈仍可查看。',409);
    if(idle)requireValue(!row.lease_id||new Date(row.lease_until).getTime()<=now(),'SESSION_BUSY','请先等当前对话处理完成。',409);
    return row;
  }
  return {available,lookup:waiters.lookup,
    async drain(){await Promise.allSettled([...jobs]);},
    async close(){shutdown.abort();waiters.close();await Promise.allSettled([...jobs]);},
    async assess(p,id,input,externalSignal,{background=false,normalizedWaveBase64}={}) {
      requireValue(Object.keys(input).every(k=>['attemptId','audio'].includes(k)),'INVALID_FEEDBACK_INPUT','发音反馈由本轮对话自动生成。');
      requireValue(typeof input.attemptId==='string'&&input.attemptId.length<=100&&input.audio&&typeof input.audio.base64==='string'&&input.audio.base64.length<=12*1024*1024&&typeof input.audio.mimeType==='string'&&/^audio\/(webm|mp4|ogg|wav)(;.*)?$/u.test(input.audio.mimeType),'INVALID_AUDIO','请使用本次练习的录音。');
      const preflight=await database.transaction(async tx=>{
        const row=await allowed(tx,p,id,true),attempt=row.state?.attempts?.find(a=>a.id===input.attemptId);
        requireValue(attempt?.inputMode==='audio'&&!attempt.technicalError&&attempt.inputAudioHash===inputAudioHash(input.audio),'RECORDING_MISMATCH','录音与本次表达不匹配，请重新进入练习。',409);
        const reference=automaticAssessmentReference(attempt);
        requireValue(reference!==null,'FEEDBACK_NOT_ELIGIBLE','这轮对话不生成发音反馈，练习记录已保留。',409);
        const fingerprint=hash(JSON.stringify([attempt.inputAudioHash,reference]));
        const prior=(await tx.query('SELECT * FROM speaking.learning_assessments WHERE tenant_id=$1 AND session_id=$2 AND attempt_id=$3',[p.tenantId,id,input.attemptId])).rows[0];
        if(prior)requireValue(prior.fingerprint===fingerprint,'FEEDBACK_CONFLICT','这段录音已经提交，请查看原反馈；不会再次评测。',409);
        return {prior,attempt,reference,fingerprint};
      });
      if(preflight.prior)return feedbackDto(preflight.prior,now());
      const {reference,fingerprint}=preflight;
      const setting=settings(),controller=new AbortController(),deadline=AbortSignal.timeout(45_000),signal=AbortSignal.any([controller.signal,shutdown.signal,deadline,...(externalSignal?[externalSignal]:[])]);
      let pcm;
      try {
        // Automatic feedback and ASR share one decode. A separate assessment
        // request still needs normalization after checking the raw audio hash.
        const wave=normalizedWaveBase64??(await normalize(input.audio,signal)).base64;
        pcm=pcmFromWave(Buffer.from(wave,'base64'));
      }
      catch {throw fault('FEEDBACK_AUDIO_UNAVAILABLE','这段录音暂时无法用于发音反馈，已保存的对话不受影响。',422);}
      const seconds=pcm.length/32000;
      requireValue(seconds>0&&seconds<=30,'AUDIO_TOO_LONG','发音反馈每段最多 30 秒，已保存的对话不受影响。');
      const assessor=await assessorFactory(setting),cost=creditReservation(setting);
      const scoreVersion=hash(JSON.stringify(['sentence-v2-auto-normal-recorded',adapterHash,setting.scoreCoeff,setting.locale]));
      signal.throwIfAborted();
      const reserved=await database.transaction(async tx=>{
        await allowed(tx,p,id);
        const prior=(await tx.query('SELECT * FROM speaking.learning_assessments WHERE tenant_id=$1 AND session_id=$2 AND attempt_id=$3',[p.tenantId,id,input.attemptId])).rows[0];
        if(prior){requireValue(prior.fingerprint===fingerprint,'FEEDBACK_CONFLICT','这段录音已经提交，请查看原反馈。',409);return {prior};}
        const reservation=await reserveService(tx,{tenantId:p.tenantId,sessionId:id,kind:'assessment',key:`${id}:${input.attemptId}`,now:now()});
        const usageId=await beginUsage(tx,{tenantId:p.tenantId,sessionId:id,provider:'tencent',stage:'pronunciation',model:'sentence-16k-en',reservedCny:cost.amount,priceBasis:`configured-credit:${setting.unitPrice}x${setting.reservedUnits}`,now:now()});
        const row=(await tx.query(`INSERT INTO speaking.learning_assessments(id,tenant_id,session_id,attempt_id,reference_text,original_text,score_version,fingerprint,reservation_id,usage_id,status,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12) RETURNING *`,[randomUUID(),p.tenantId,id,input.attemptId,reference,preflight.attempt.transcript,scoreVersion,fingerprint,reservation.id,usageId,new Date(now()),new Date(now()+45_000)])).rows[0];return {row};
      });
      if(reserved.prior)return feedbackDto(reserved.prior,now());
      const row=reserved.row;
      const publish=waiters.begin(p.tenantId,id,row.attempt_id);
      const complete=async()=>{
        let result=null,status='unknown',responded=false,checking=false,phase='authorization',abortReason=null,diagnostic=null,latencyMs;
        const authorize=()=>database.transaction(tx=>allowed(tx,p,id));
        const timer=setInterval(async()=>{if(checking)return;checking=true;try{await authorize();}catch{abortReason='authorization-unavailable';controller.abort();}finally{checking=false;}},1000);timer.unref();
        try {
          signal.throwIfAborted();await authorize();
          phase='provider';
          let raw;
          const started=performance.now();
          try {
            raw=await assessor.assess(pcm,{durationSeconds:seconds,referenceText:reference,signal,timeoutMs:38000,recorded:true});
            responded=true;
          } finally {latencyMs=Math.round(performance.now()-started);}
          phase='validation';
          const validated=validateAssessmentResult(raw);signal.throwIfAborted();
          if(validated.status==='assessed'&&validated.segments.length===1) {
            const segment=validated.segments[0];result={accuracy:segment.accuracy,fluency:segment.fluency,words:segment.words.map(w=>({word:w.word,accuracy:w.accuracy,review:w.accuracy!==null&&w.accuracy<60}))};status='succeeded';
          } else status='unassessable';
          diagnostic=tencentResultDetails(raw)??{version:1,outcome:status,stage:'validation',reason:status==='succeeded'?'assessed':validated.issues[0]??'unexpected-result'};
          phase='authorization';
          await database.transaction(async tx=>{await allowed(tx,p,id);signal.throwIfAborted();phase='persistence';await tx.query('UPDATE speaking.learning_assessments SET status=$3,result=$4::jsonb WHERE tenant_id=$1 AND id=$2',[p.tenantId,row.id,status,JSON.stringify(result)]);});
        } catch (error) {
          status='unknown';result=null;
          // Only the adapter's WeakMap is trusted; exception fields/messages may
          // contain arbitrary provider content or credentials.
          const provider=tencentFailureDetails(error)?.diagnostic;
          const reason=abortReason??(deadline.aborted?'timeout':signal.aborted?'canceled':phase==='authorization'?'authorization-unavailable':phase==='persistence'?'save-failed':phase==='validation'?'invalid-assessment':provider?.reason??'request-failed');
          diagnostic={version:1,outcome:status,stage:abortReason?'authorization':provider?.stage??phase,reason,...(provider?{providerCode:provider.providerCode,audioBytesSent:provider.audioBytesSent}:{})};
          await database.query("UPDATE speaking.learning_assessments SET status='unknown',result=NULL WHERE tenant_id=$1 AND id=$2",[p.tenantId,row.id]);
        } finally {
          // Both success and failure have settled in storage. The read does
          // not need to wait for the independent usage ledger to finish.
          publish();
          clearInterval(timer);controller.abort();
          await finishUsage(database,p.tenantId,row.usage_id,{sessionId:id,stage:'pronunciation',model:'sentence-16k-en',inputSeconds:seconds,latencyMs,ok:responded,assessmentDiagnostic:diagnostic});
          await database.query('UPDATE speaking.service_reservations SET status=$3 WHERE tenant_id=$1 AND id=$2',[p.tenantId,row.reservation_id,status==='unknown'?'unknown':'consumed']);
        }
        // A revoked or switched identity never receives a late result.
        await database.transaction(tx=>session(tx,p,id,true));
        return feedbackDto({...row,result,status},now());
      };
      const work=complete();jobs.add(work);
      // Handle rejection even if the browser has left. An unfinished persisted
      // reservation becomes unknown on read; it is never resubmitted on refresh.
      void work.then(()=>jobs.delete(work),()=>jobs.delete(work));
      return background?feedbackDto(row,now()):work;
    },
  };
}
