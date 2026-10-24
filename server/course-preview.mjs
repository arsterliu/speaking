import {randomUUID,createHash} from 'node:crypto';
import {createEngine} from './engine.mjs';
import {createStore} from './store.mjs';
import {createProvider,loadConfig} from './providers.mjs';
import {createOralCourse} from './oral-course.mjs';
import {shape,uuid,stableJson} from './authoring-contract.mjs';
import {requireValue,fault} from './errors.mjs';
import {practiceSessionView} from './practice-session-view.mjs';
import {automaticAssessmentReference} from './institution-pronunciation.mjs';
import {loadTencentConfig,assertTencentConfig,createTencentAssessor} from './pronunciation-tencent.mjs';
import {normalizeAudio} from './audio.mjs';
import {pcmFromWave,validateAssessmentResult} from './pronunciation-assessment.mjs';

export const previewRuntimeVersion='student-runtime-v1';
export function previewVerified(row,adapter){
  const s=row.state,v=s?.previewVerification;
  return row.runtime_version===previewRuntimeVersion&&s?.provider==='live'&&s.courseVersion===adapter.course.version
    &&s.status==='completed'&&!(s.skipped??[]).length&&adapter.course.steps.every(id=>s.completedGoals?.includes(id))
    &&v?.speechInput===true&&v?.speechOutput===true&&v?.interaction===true
    &&(!v.pronunciationRequired||v.pronunciation===true);
}
const hash=value=>createHash('sha256').update(stableJson(value)).digest('hex');
export function createCoursePreview(database,{access,config=loadConfig(),providerFactory,assessmentConfig=loadTencentConfig,
  assessorFactory=createTencentAssessor,normalize=normalizeAudio,now=Date.now}={}){
  const running=new Map(),feedbackJobs=new Set(),operations=new Set(),shutdown=new AbortController();
  const provider=usageHooks=>providerFactory?providerFactory({mode:'live',usageHooks}):createProvider({mode:'live',config,usageHooks});
  const assessmentSettings=()=>{try{const c=assessmentConfig();assertTencentConfig(c);return c;}catch{return null;}};
  async function readiness(actor,tenant,draftId){
    await access(actor,tenant,draftId);
    const caps=provider().capabilities;
    return {ready:!!caps.text&&!!caps.speech,text:!!caps.text,speech:!!caps.speech,pronunciation:!!assessmentSettings(),
      notice:'使用与学生相同的对话和语音服务，会产生实际服务用量。测试用量单独记录，不计入学生成果。',
      reason:!caps.text?'学生对话服务尚未配置。':!caps.speech?'学生语音服务尚未配置。':null};
  }
  async function owned(actor,tenant,draftId,id,{write=false,tx=database}={}){
    const d=await access(actor,tenant,draftId,write);
    const row=(await tx.query(`SELECT * FROM speaking.authoring_previews WHERE id=$1 AND draft_id=$2 AND actor_id=$3${write?' FOR UPDATE':''}`,[uuid(id),uuid(draftId),actor])).rows[0];
    requireValue(row,'AUTHORING_NOT_FOUND','没有这次预演或无权查看。',404);
    if(write)requireValue(row.revision===d.revision&&row.runtime_version===previewRuntimeVersion,'AUTHORING_CHANGED','这次预演属于旧版本，请为当前课程开始新的仿真验证。',409);
    return {row,d};
  }
  async function view(row,d){
    const activity=d.proposal.activities.find(a=>a.id===row.activity_id),adapter=activity&&createOralCourse(activity.package);
    if(!row.public_view)return {id:row.id,legacy:true,status:row.state.status??'stopped',conversation:row.state.conversation??[],notice:row.runtime_version===previewRuntimeVersion?'这次仿真未能开始，已有调用记录保留。请核对服务后开始新的验证。':'这是旧版有限文字模拟记录，未验证学生实际体验。请开始新的仿真验证。'};
    const value=structuredClone(row.public_view);
    if((value.expiresAt<=now()||row.revision!==d.revision)&&value.status==='active'){value.status='stopped';value.response.audioUrl=null;}
    const feedback=(await database.query('SELECT * FROM speaking.authoring_preview_feedback WHERE preview_id=$1 ORDER BY created_at',[row.id])).rows;
    value.feedback=feedback.map(f=>({attemptId:f.attempt_id,referenceText:f.reference_text,status:f.status==='pending'&&new Date(f.created_at).getTime()<now()-60000?'unknown':f.status,...(f.result??{}),canRehearse:false,
      message:f.status==='succeeded'?'发音参考仅供练习，不代表语言掌握程度。':f.status==='pending'?'发音反馈正在准备。':'本次发音反馈未完成，可重新录一句验证。'}));
    const verification=row.state.previewVerification??{};
    value.simulation={version:row.runtime_version,interaction:verification.interaction===true,speechInput:verification.speechInput===true,speechOutput:verification.speechOutput===true,
      pronunciation:verification.pronunciation===true,pronunciationRequired:verification.pronunciationRequired===true,complete:row.revision===d.revision&&!!adapter&&previewVerified(row,adapter)};
    value.busy=!!row.lease_id&&new Date(row.lease_until).getTime()>now();
    value.feedbackCoverage={spoken:value.outcome.spoken,obtained:feedback.filter(f=>f.status==='succeeded').length,pending:feedback.filter(f=>f.status==='pending').length};
    return {id:row.id,turnRevision:value.revision,status:value.status,response:value.response.text,conversation:value.conversation,practiceView:value,verification:value.simulation};
  }
  async function get(actor,tenant,draftId,id){const {row,d}=await owned(actor,tenant,draftId,id);return view(row,d);}
  async function authorize(actor,tenant,draftId,id,lease){
    const result=await owned(actor,tenant,draftId,id,{write:true});
    requireValue(result.row.revision===result.d.revision&&result.row.lease_id===lease&&new Date(result.row.lease_until).getTime()>now(),'AUTHORING_CHANGED','预演已结束或课程已变化，本次操作停止。',409);return result;
  }
  function hooks(actor,tenant,draftId,id,lease){return {
    before:async entry=>{await authorize(actor,tenant,draftId,id,lease);return database.transaction(async tx=>{
      await tx.query('SELECT id FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[id]);
      const count=(await tx.query('SELECT count(*)::int n FROM speaking.authoring_preview_usage WHERE preview_id=$1',[id])).rows[0].n;
      requireValue(count<100,'PREVIEW_LIMIT','本次仿真已达到调用上限，请查看已有记录。',429);
      const usageId=randomUUID();await tx.query("INSERT INTO speaking.authoring_preview_usage(id,preview_id,stage,status) VALUES($1,$2,$3,'pending')",[usageId,id,entry.stage]);return usageId;
    });},
    after:async(id,entry)=>{if(id)await database.query('UPDATE speaking.authoring_preview_usage SET status=$2,metrics=$3::jsonb,finished_at=now() WHERE id=$1',[id,entry.ok?'completed':'unknown',JSON.stringify({model:entry.model,usage:entry.usage??null,inputSeconds:entry.inputSeconds??null,inputCharacters:entry.inputCharacters??null,latencyMs:entry.latencyMs??null,errorCode:entry.errorCode??null})]);}
  };}
  async function assess(actor,tenant,draftId,id,state,audio){
    const attempt=state.attempts.at(-1),reference=automaticAssessmentReference(attempt),settings=assessmentSettings();
    if(!audio||!settings||!reference)return;
    const inserted=await database.query("INSERT INTO speaking.authoring_preview_feedback(preview_id,attempt_id,reference_text,status) VALUES($1,$2,$3,'pending') ON CONFLICT DO NOTHING RETURNING attempt_id",[id,attempt.id,reference]);if(!inserted.rows.length)return;
    const work=(async()=>{
      let usageId,status='unknown',result=null;const control=new AbortController(),signal=AbortSignal.any([shutdown.signal,control.signal,AbortSignal.timeout(45000)]);
      const allowed=async()=>{const {row}=await owned(actor,tenant,draftId,id,{write:true});requireValue(row.state.status!=='stopped'&&row.public_view?.expiresAt>now(),'SESSION_ENDED','预演已结束。',409);};
      let checking=false;const timer=setInterval(async()=>{if(checking)return;checking=true;try{await allowed();}catch(e){control.abort(e);}finally{checking=false;}},1000);timer.unref();
      try{
        await allowed();
        const decoded=await normalize(audio,signal),pcm=pcmFromWave(Buffer.from(decoded.base64,'base64')),seconds=pcm.length/32000;
        requireValue(seconds>0&&seconds<=30,'INVALID_AUDIO','录音时长无效。');
        usageId=randomUUID();await database.query("INSERT INTO speaking.authoring_preview_usage(id,preview_id,stage,status) VALUES($1,$2,'pronunciation','pending')",[usageId,id]);
        const assessor=await assessorFactory(settings),raw=await assessor.assess(pcm,{durationSeconds:seconds,referenceText:reference,signal,timeoutMs:38000});
        const validated=validateAssessmentResult(raw);await allowed();signal.throwIfAborted();
        if(validated.status==='assessed'&&validated.segments.length===1){const s=validated.segments[0];result={accuracy:s.accuracy,fluency:s.fluency,words:s.words.map(w=>({word:w.word,accuracy:w.accuracy,review:w.accuracy!==null&&w.accuracy<60}))};status='succeeded';}else status='unassessable';
      }catch{}finally{
        clearInterval(timer);control.abort();
        await database.transaction(async tx=>{
          const r=(await tx.query('SELECT state,revision FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[id])).rows[0];
          const d=(await tx.query('SELECT revision FROM speaking.authoring_drafts WHERE id=$1',[draftId])).rows[0];
          if(r?.state.status==='stopped'||r?.revision!==d?.revision){status='unknown';result=null;}
          await tx.query('UPDATE speaking.authoring_preview_feedback SET status=$3,result=$4::jsonb WHERE preview_id=$1 AND attempt_id=$2',[id,attempt.id,status,JSON.stringify(result)]);
          if(status==='succeeded'&&r?.state.previewVerification){r.state.previewVerification.pronunciation=true;await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb WHERE id=$1',[id,JSON.stringify(r.state)]);}
          if(usageId)await tx.query('UPDATE speaking.authoring_preview_usage SET status=$2,finished_at=now() WHERE id=$1',[usageId,status==='unknown'?'unknown':'completed']);
        });
      }
    })();feedbackJobs.add(work);void work.then(()=>feedbackJobs.delete(work),()=>feedbackJobs.delete(work));
  }
  async function execute(actor,tenant,draftId,row,d,input,action,lease){
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,shutdown.signal,AbortSignal.timeout(115000)]);running.set(row.id,controller);
    let checking=false;const timer=setInterval(async()=>{if(checking)return;checking=true;try{await authorize(actor,tenant,draftId,row.id,lease);}catch(e){controller.abort(e);}finally{checking=false;}},1000);timer.unref();
    try{
      const activity=d.proposal.activities.find(a=>a.id===row.activity_id),adapter=createOralCourse(activity.package),store=createStore({now});if(row.state.id)store.set(row.state);
      const p=provider(hooks(actor,tenant,draftId,row.id,lease));
      const guarded=new Proxy(p,{get(target,key){const fn=target[key];return typeof fn!=='function'?fn:async(...args)=>{signal.throwIfAborted();await authorize(actor,tenant,draftId,row.id,lease);args[1]=AbortSignal.any([signal,...(args[1] instanceof AbortSignal?[args[1]]:[])]);const result=await fn.apply(target,args);await authorize(actor,tenant,draftId,row.id,lease);return result;};}});
      const engine=createEngine({store,config,now,newSessionId:()=>row.id,providerFactory:()=>guarded,courses:{get:id=>id===adapter.course.id?adapter:null,list:()=>[adapter.course]}});
      const args={revision:input.turnRevision,requestId:input.requestId,...(input.text!==undefined?{text:input.text}:{}),...(input.audio?{audio:input.audio}:{}),...(input.kind?{kind:input.kind}:{}),...(input.target?{target:input.target}:{})};
      const raw=action==='start'?await engine.createSession(actor,{mode:'fixed',provider:'live',courseId:adapter.course.id},{requireSpeech:true,classroom:true}):await engine[action](actor,row.id,args);
      const state=store.get(row.id),out=practiceSessionView(raw,{id:row.id,title:d.proposal.title,activity_id:activity.id,activity_title:activity.title});
      const goals=activity.package.tasks.flatMap(t=>t.goals);out.stepLabels=goals.map(g=>g.labelZh);out.currentStep=goals.findIndex(g=>g.id===raw.step)+1;
      out.taskComplete=state.status==='completed'&&!state.skipped.length&&goals.every(g=>state.completedGoals.includes(g.id));
      out.completionEvidence=goals.map(g=>({id:g.id,title:g.labelZh,completed:state.completedGoals.includes(g.id),evidence:state.attempts.filter(a=>a.goalEvidence?.some(e=>e.goalId===g.id)).map(a=>({text:a.transcript,inputMode:a.inputMode})),help:state.helpHistory.filter(h=>h.target===g.id).length}));
      const last=state.attempts.at(-1);out.latestRecording=last?.inputMode==='audio'&&!last.technicalError?{attemptId:last.id,text:last.transcript}:null;
      let media;if(raw.response.audioUrl){const id=raw.response.audioUrl.split('/').at(-1);media={id,...engine.getMedia(actor,row.id,id)};out.response.audioUrl=`sessions/${row.id}/media/${id}`;}
      state.previewVerification={...row.state.previewVerification,pronunciationRequired:!!assessmentSettings(),speechInput:!!row.state.previewVerification?.speechInput||state.attempts.some(a=>a.inputMode==='audio'&&!a.technicalError&&a.transcript),speechOutput:!!row.state.previewVerification?.speechOutput||!!media,
        interaction:out.taskComplete};
      await authorize(actor,tenant,draftId,row.id,lease);
      await database.transaction(async tx=>{
        const current=(await tx.query('SELECT revision FROM speaking.authoring_drafts WHERE id=$1 FOR UPDATE',[draftId])).rows[0];
        requireValue(current?.revision===row.revision,'AUTHORING_CHANGED','课程已变化，请重新开始仿真。',409);
        const latest=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[row.id])).rows[0];
        requireValue(latest.lease_id===lease&&!signal.aborted,'AUTHORING_CHANGED','这次预演操作已失效。',409);
        if(latest.state.previewVerification?.pronunciation)state.previewVerification.pronunciation=true;
        await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb,public_view=$3::jsonb,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1',[row.id,JSON.stringify(state),JSON.stringify(out)]);
        await tx.query("UPDATE speaking.authoring_preview_requests SET status='completed' WHERE preview_id=$1 AND request_id=$2",[row.id,input.requestId]);
        await tx.query('DELETE FROM speaking.authoring_preview_media WHERE preview_id=$1',[row.id]);
        if(media)await tx.query('INSERT INTO speaking.authoring_preview_media VALUES($1,$2,$3,$4,$5,$6)',[row.id,media.id,state.revision,media.mimeType,media.bytes,new Date(raw.expiresAt)]);
      });
      await assess(actor,tenant,draftId,row.id,state,input.audio);
      return get(actor,tenant,draftId,row.id);
    }catch(error){
      await database.transaction(async tx=>{
        await tx.query("UPDATE speaking.authoring_preview_requests SET status='unknown' WHERE preview_id=$1 AND request_id=$2 AND status='pending'",[row.id,input.requestId]);
        await tx.query('UPDATE speaking.authoring_previews SET lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2',[row.id,lease]);
      });
      throw fault('PREVIEW_INTERRUPTED','本次仿真操作未完成，已有记录保留；不会自动重发或改用文字模拟。请查看服务状态后再试。',409);
    }finally{clearInterval(timer);running.delete(row.id);controller.abort();}
  }
  async function run(actor,tenant,draftId,input){
    shape(input,['activityId','revision','previewId','action','text','audio','kind','target','requestId','turnRevision','confirmed']);
    const action=input.previewId?(input.action??'get'):'start';requireValue(['start','get','submit','help','skip','stop','access'].includes(action),'AUTHORING_INVALID','预演操作无效。');
    if(action==='get')return get(actor,tenant,draftId,input.previewId);
    if(action==='access'){const {row}=await owned(actor,tenant,draftId,input.previewId,{write:true});requireValue(row.state.status==='active'&&row.public_view?.expiresAt>now(),'SESSION_ENDED','预演已结束。',409);return{ok:true};}
    if(action==='stop'){
      const {row}=await owned(actor,tenant,draftId,input.previewId,{write:true});running.get(row.id)?.abort();
      await database.transaction(async tx=>{const r=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[row.id])).rows[0];if(r.state.status!=='active'&&!r.lease_id)return;r.state.status='stopped';r.state.revision=(r.state.revision??0)+1;if(r.public_view){r.public_view.status='stopped';r.public_view.revision=r.state.revision;r.public_view.response.audioUrl=null;}
        await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb,public_view=$3::jsonb,lease_id=NULL,lease_until=NULL WHERE id=$1',[row.id,JSON.stringify(r.state),JSON.stringify(r.public_view)]);await tx.query('DELETE FROM speaking.authoring_preview_media WHERE preview_id=$1',[row.id]);});return get(actor,tenant,draftId,row.id);
    }
    uuid(input.requestId);
    const available=await readiness(actor,tenant,draftId);requireValue(available.ready,'PREVIEW_SERVICE_UNAVAILABLE',available.reason,503);
    const d=await access(actor,tenant,draftId,true);requireValue(d.revision===input.revision,'AUTHORING_CHANGED','课程已修订，请开始新版仿真。',409);
    requireValue(d.proposal.activities.some(a=>a.id===input.activityId),'AUTHORING_INVALID','没有这个活动。');
    if(action==='start')requireValue(input.confirmed===true,'PREVIEW_CONFIRM_REQUIRED','开始学生体验仿真会使用实际服务并产生测试用量。',409);
    await database.query('DELETE FROM speaking.authoring_preview_media WHERE expires_at<$1',[new Date(now())]);
    const fingerprint=hash(input);
    const reserved=await database.transaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`preview:${actor}:${draftId}`]);
      let row;
      if(action==='start')row=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE draft_id=$1 AND actor_id=$2 AND start_request=$3 FOR UPDATE',[draftId,actor,input.requestId])).rows[0];
      else row=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE id=$1 AND draft_id=$2 AND actor_id=$3 FOR UPDATE',[uuid(input.previewId),draftId,actor])).rows[0];
      if(row){
        requireValue(row.revision===d.revision&&row.activity_id===input.activityId&&row.runtime_version===previewRuntimeVersion,'AUTHORING_CHANGED','预演内容已变化。',409);
        const prior=(await tx.query('SELECT * FROM speaking.authoring_preview_requests WHERE preview_id=$1 AND request_id=$2',[row.id,input.requestId])).rows[0];
        if(prior){requireValue(prior.fingerprint===fingerprint,'REQUEST_CONFLICT','操作编号与内容不一致。',409);requireValue(prior.status==='completed','REQUEST_UNCERTAIN','本次请求尚未确认完成，请查看已有记录；不会自动重试。',409);return{row,existing:true};}
        requireValue(!row.lease_id||new Date(row.lease_until).getTime()<=now(),'SESSION_BUSY','正在处理上一句话。',409);
        requireValue(row.state.status==='active'&&row.public_view?.expiresAt>now()&&row.state.revision===input.turnRevision,'AUTHORING_CHANGED','预演进度已变化或已结束，请刷新。',409);
      }else{
        requireValue(action==='start','AUTHORING_NOT_FOUND','没有这次预演。',404);
        const id=randomUUID();row=(await tx.query('INSERT INTO speaking.authoring_previews(id,draft_id,revision,activity_id,actor_id,state,runtime_version,start_request) VALUES($1,$2,$3,$4,$5,\'{}\',$6,$7) RETURNING *',[id,draftId,d.revision,input.activityId,actor,previewRuntimeVersion,input.requestId])).rows[0];
      }
      const lease=randomUUID();await tx.query('UPDATE speaking.authoring_previews SET lease_id=$2,lease_until=$3 WHERE id=$1',[row.id,lease,new Date(now()+120000)]);
      await tx.query("INSERT INTO speaking.authoring_preview_requests VALUES($1,$2,$3,'pending')",[row.id,input.requestId,fingerprint]);return{row,lease};
    });
    if(reserved.existing)return view(reserved.row,d);
    const operation=execute(actor,tenant,draftId,reserved.row,d,input,action,reserved.lease);operations.add(operation);
    try{return await operation;}finally{operations.delete(operation);}
  }
  async function media(actor,tenant,draftId,id,mediaId){
    const {row}=await owned(actor,tenant,draftId,id,{write:true});requireValue(row.state.status!=='stopped','MEDIA_EXPIRED','预演已结束。',410);
    const data=(await database.query('SELECT * FROM speaking.authoring_preview_media WHERE preview_id=$1 AND id=$2 AND revision=$3 AND expires_at>$4',[id,uuid(mediaId),row.state.revision,new Date(now())])).rows[0];requireValue(data,'MEDIA_EXPIRED','这段音频已过期，请继续练习。',410);return{bytes:data.bytes,mimeType:data.mime_type};
  }
  return {run,get,readiness,media,drain:()=>Promise.allSettled([...feedbackJobs]),async close(){shutdown.abort();for(const c of running.values())c.abort();await Promise.allSettled([...operations,...feedbackJobs]);}};
}
