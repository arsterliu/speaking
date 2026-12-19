import {completionEvidence as projectCompletion} from './practice-results.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {createEngine} from './engine.mjs';
import {createStore} from './store.mjs';
import {createProvider,loadConfig} from './providers.mjs';
import {createOralCourse} from './oral-course.mjs';
import {shape,uuid,stableJson} from './authoring-contract.mjs';
import {requireValue,fault} from './errors.mjs';
import {practiceSessionView,practiceRoleCast} from './practice-session-view.mjs';
import {automaticAssessmentReference} from './institution-pronunciation.mjs';
import {loadTencentConfig,assertTencentConfig,createTencentAssessor,tencentFailureDetails,tencentResultDetails} from './pronunciation-tencent.mjs';
import {safeAssessmentDiagnostic} from './assessment-diagnostics.mjs';
import {normalizeAudio} from './audio.mjs';
import {pcmFromWave,validateAssessmentResult} from './pronunciation-assessment.mjs';
import {courseDialogueIssues} from './course-dialogue-checks.mjs';
import {courseArtManifest} from './course-art-manifest.mjs';
import {courseArtPreparation} from './course-art-preparation.mjs';
import {recoveryFor} from './conversation-recovery.mjs';
import {draftSpeech,speechForActivity,speechRuntime} from './speech-profile.mjs';
import {teachingProgress} from '../public/course-structure.js';
import {createFixedSpeechCache} from './fixed-speech-cache.mjs';
import {createTranscriptProgress,pendingTranscript} from './transcript-progress.mjs';

export const previewRuntimeVersion='student-runtime-v1';
export function previewVerified(row,adapter,artSignature,speechSignature){
  if(speechSignature!==undefined&&row.state?.previewSpeechSignature!==speechSignature)return false;
  if(row.state?.previewMode==='trial'||artSignature!==undefined&&row.state?.previewArtSignature!==artSignature)return false;
  if(adapter?.definition&&courseDialogueIssues({activities:[{package:adapter.definition}]}).length)return false;
  const s=row.state,v=s?.previewVerification;
  if(adapter?.forRole){if(!adapter.availableRoles.some(r=>r.id===s?.learnerRoleId))return false;adapter=adapter.forRole(s.learnerRoleId);}
  return row.runtime_version===previewRuntimeVersion&&s?.provider==='live'&&s.courseVersion===adapter.course.version
    &&s.status==='completed'&&!(s.skipped??[]).length&&adapter.course.steps.every(id=>s.completedGoals?.includes(id))
    &&v?.speechInput===true&&v?.speechOutput===true&&v?.interaction===true
    &&(!v.pronunciationRequired||v.pronunciation===true);
}
const hash=value=>createHash('sha256').update(stableJson(value)).digest('hex');
const previewMediaDurationMs=15*60*1000;
export function createCoursePreview(database,{access,config=loadConfig(),providerFactory,assessmentConfig=loadTencentConfig,
  assessorFactory=createTencentAssessor,normalize=normalizeAudio,now=Date.now,speechCache}={}){
  const fixedSpeechCache=speechCache??(!providerFactory?createFixedSpeechCache():null),publishTranscript=createTranscriptProgress(database,'preview');
  const running=new Map(),feedbackJobs=new Set(),operations=new Set(),shutdown=new AbortController();
  const provider=(usageHooks,runtimeConfig=config)=>{
    const previewConfig={...runtimeConfig,maxCalls:Infinity};
    return providerFactory?providerFactory({mode:'live',usageHooks,config:previewConfig}):createProvider({mode:'live',config:previewConfig,usageHooks});
  };
  const assessmentSettings=()=>{try{const c=assessmentConfig();assertTencentConfig(c);return c;}catch{return null;}};
  async function callBudget(tx,row){
    const used=(await tx.query('SELECT count(*)::int n FROM speaking.authoring_preview_usage WHERE preview_id=$1',[row.id])).rows[0].n;
    return {used,limit:null,remaining:null,exhausted:false};
  }
  async function recordUsage(row,stage){
    return database.transaction(async tx=>{
      await tx.query('SELECT id FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[row.id]);
      const usageId=randomUUID();
      await tx.query("INSERT INTO speaking.authoring_preview_usage(id,preview_id,stage,status) VALUES($1,$2,$3,'pending')",[usageId,row.id,stage]);
      return usageId;
    });
  }
  async function readiness(actor,tenant,draftId){
    const d=await access(actor,tenant,draftId),issues=courseDialogueIssues(d.proposal);
    const caps=provider().capabilities;
    return {ready:!!caps.text&&!!caps.speech&&!issues.length,text:!!caps.text,speech:!!caps.speech,pronunciation:!!assessmentSettings(),
      ...(issues.length?{contentIssues:issues}:{}),
      notice:'管理端演练不限制累计次数和时长。使用与学生相同的对话和语音服务，会产生实际服务用量。测试用量单独记录，不计入学生成果。',
      reason:issues.length?'课程中的伙伴台词与学生表达范本冲突，请先修订课程后再预演。':!caps.text?'学生对话服务尚未配置。':!caps.speech?'学生语音服务尚未配置。':null};
  }
  async function owned(actor,tenant,draftId,id,{write=false,tx=database}={}){
    const d=await access(actor,tenant,draftId,write);
    const row=(await tx.query(`SELECT * FROM speaking.authoring_previews WHERE id=$1 AND draft_id=$2 AND actor_id=$3${write?' FOR UPDATE':''}`,[uuid(id),uuid(draftId),actor])).rows[0];
    requireValue(row,'AUTHORING_NOT_FOUND','没有这次预演或无权查看。',404);
    if(write)requireValue(row.revision===d.revision&&row.runtime_version===previewRuntimeVersion,'AUTHORING_CHANGED','这次预演属于旧版本，请为当前课程开始新的仿真验证。',409);
    if(write&&row.state.previewMode==='formal'){
      requireValue(!courseDialogueIssues(d.proposal).length,'COURSE_DIALOGUE_INVALID','课程台词归属存在冲突，请先修订课程后再预演。',409);
      requireValue(row.state.previewArtSignature===(await courseArtPreparation(tx,d)).signature,'PREVIEW_ART_CHANGED','配图已变化，请确认当前配图后重新开始正式预演。',409);
    }
    return {row,d};
  }
  async function view(row,d){
    const activity=d.proposal.activities.find(a=>a.id===row.activity_id),adapter=activity&&createOralCourse(activity.package);
    if(!row.public_view)return {id:row.id,legacy:true,status:row.state.status??'stopped',conversation:row.state.conversation??[],notice:row.runtime_version===previewRuntimeVersion?'这次仿真未能开始，已有调用记录保留。请核对服务后开始新的验证。':'这是旧版有限文字模拟记录，未验证学生实际体验。请开始新的仿真验证。'};
    const value=structuredClone(row.public_view);
    delete value.pendingTranscript;
    value.callBudget=await callBudget(database,row);
    // Sessions have no cumulative time cap. Cached speech still expires.
    const audioExpiresAt=value.response.audioExpiresAt??value.expiresAt;
    value.expiresAt=null;
    if(value.response.audioUrl){value.response.audioExpiresAt=audioExpiresAt;if(!Number.isFinite(audioExpiresAt)||audioExpiresAt<=now())value.response.audioUrl=null;}
    // Only enrich from a matching revision; old previews keep their saved map.
    if(row.revision===d.revision)Object.assign(value,teachingProgress(activity?.package,{...value,learnerRoleId:value.learnerRoleId??row.state.learnerRoleId,completedGoals:row.state.completedGoals,skipped:row.state.skipped}));
    // Explain old active rehearsals affected by Chinese-only ASR without
    // rewriting their transcript, scoring, media or historical response.
    if(value.status==='active'&&row.revision===d.revision&&adapter?.course.engineType==='oral'&&row.state.response?.recovery?.kind==='conversation'){
      const attempt=row.state.attempts?.at(-1);
      const recovery=recoveryFor({inputMode:attempt?.inputMode,transcript:attempt?.transcript,practiceLanguage:'English',understanding:attempt?.understanding,action:{type:'uncertain'}});
      if(recovery?.kind==='recognition_language')value.response={...value.response,text:recovery.text,speaker:'system',audioUrl:null};
    }
    value.languageReview=structuredClone(row.state.languageReview??null);
    value.canRequestLanguageReview=row.revision===d.revision&&row.runtime_version===previewRuntimeVersion&&['completed','stopped'].includes(row.state.status)&&!['safety','course_archived'].includes(row.state.endReason);
    if(row.revision!==d.revision)value.languageReviewUnavailableReason='这次预演属于旧课程修订，仅保留已有建议供回看。请在当前修订完成预演后生成新建议。';
    if(value.languageReview?.items)for(const item of value.languageReview.items){
      const attempt=row.state.attempts?.find(a=>a.id===item.attemptId);
      if(attempt){item.target=attempt.target;item.dialogue=attempt.dialogue;const messageId=`${attempt.response?.revision}-user`;if(value.conversation?.some(m=>m.id===messageId&&m.role==='user'))item.messageId=messageId;}
    }
    value.expressionAttempts=(row.state.attempts??[]).filter(a=>a.transcript&&!a.technicalError).map(a=>({id:a.id,target:a.target,text:a.transcript,inputMode:a.inputMode,dialogue:a.dialogue,completed:a.informationComplete===true}));
    const preparation=await courseArtPreparation(database,d);
    if(row.revision===d.revision)value.art=Object.hasOwn(row.state,'previewArt')?row.state.previewArt:(await courseArtManifest(database,d)).activities[row.activity_id]??null;
    const artChanged=row.state.previewMode==='formal'&&row.state.previewArtSignature!==preparation.signature;
    if(!value.roleCast&&row.revision===d.revision)value.roleCast=practiceRoleCast(activity?.package,row.state.learnerRoleId);
    // Rebuild links from saved attempts so older cached previews receive the
    // same goal/feedback/conversation relationships without rewriting history.
    for(const goal of value.completionEvidence??[])goal.evidence=(row.state.attempts??[]).filter(a=>!a.technicalError&&a.goalEvidence?.some(e=>e.goalId===goal.id&&e.informationComplete===true)).map(a=>{
      const candidates=[`${a.response?.revision}-user`,`legacy-${a.id}-user`],messageId=candidates.find(id=>value.conversation?.some(m=>m.id===id&&m.role==='user'));
      return {attemptId:a.id,...(messageId?{messageId}:{}),text:a.transcript,inputMode:a.inputMode};
    });
    const dialogueIssues=courseDialogueIssues(d.proposal);
    if(dialogueIssues.length){value.status='stopped';value.response={text:'课程中的伙伴台词与学生表达范本冲突，请先修订课程后再预演。',speaker:'system',audioUrl:null};}
    if((row.revision!==d.revision||artChanged)&&value.status==='active'){value.status='stopped';value.response.audioUrl=null;}
    const feedback=(await database.query('SELECT * FROM speaking.authoring_preview_feedback WHERE preview_id=$1 ORDER BY created_at',[row.id])).rows;
    value.feedback=feedback.map(f=>{const status=f.status==='pending'&&new Date(f.created_at).getTime()<now()-60000?'unknown':f.status;
      return {attemptId:f.attempt_id,referenceText:f.reference_text,status,...(f.result??{}),canRehearse:false,
        message:status==='succeeded'?'发音参考仅供练习，不代表语言掌握程度。':status==='pending'?'发音反馈正在准备，你可以继续练习。':status==='unassessable'&&f.result?.reason==='invalid_assessment'?'本次评测已结束，但返回结果未通过校验，未生成评分。对话和完成成果已保留。':'本次评测未取得可用评分，对话和完成成果已保留。'};});
    for(const attempt of row.state.attempts??[])if(attempt.inputMode==='audio'&&!value.feedback.some(f=>f.attemptId===attempt.id))value.feedback.push({attemptId:attempt.id,referenceText:attempt.transcript??'',status:'not_requested',canRehearse:false,
      message:'这次暂时没有发音反馈，已有的练习记录不受影响。'});
    const order=new Map((row.state.attempts??[]).map((a,i)=>[a.id,i]));value.feedback.sort((a,b)=>(order.get(a.attemptId)??0)-(order.get(b.attemptId)??0));
    const verification=row.state.previewVerification??{};
    value.simulation={version:row.runtime_version,interaction:verification.interaction===true,speechInput:verification.speechInput===true,speechOutput:verification.speechOutput===true,
      pronunciation:verification.pronunciation===true,pronunciationRequired:verification.pronunciationRequired===true,complete:row.revision===d.revision&&preparation.ready&&!!adapter&&previewVerified(row,adapter,preparation.signature),mode:row.state.previewMode??'formal',artChanged};
    value.busy=!!row.lease_id&&new Date(row.lease_until).getTime()>now();
    value.feedbackCoverage={spoken:value.outcome.spoken,obtained:value.feedback.filter(f=>f.status==='succeeded').length,pending:value.feedback.filter(f=>f.status==='pending').length,
      notSent:value.feedback.filter(f=>f.status==='not_requested').length,unavailable:value.feedback.filter(f=>!['succeeded','pending','not_requested'].includes(f.status)).length};
    return {id:row.id,previewMode:row.state.previewMode??'formal',turnRevision:value.revision,status:value.status,response:value.response.text,conversation:value.conversation,practiceView:value,verification:value.simulation};
  }
  async function get(actor,tenant,draftId,id){const {row,d}=await owned(actor,tenant,draftId,id);return view(row,d);}
  async function authorize(actor,tenant,draftId,id,lease){
    const result=await owned(actor,tenant,draftId,id,{write:true});
    requireValue(result.row.revision===result.d.revision&&result.row.lease_id===lease&&new Date(result.row.lease_until).getTime()>now(),'AUTHORING_CHANGED','预演已结束或课程已变化，本次操作停止。',409);return result;
  }
  function hooks(actor,tenant,draftId,id,lease){return {
    before:async entry=>{const {row}=await authorize(actor,tenant,draftId,id,lease);return recordUsage(row,entry.stage);},
    after:async(id,entry)=>{if(id)await database.query('UPDATE speaking.authoring_preview_usage SET status=$2,metrics=$3::jsonb,finished_at=now() WHERE id=$1',[id,entry.ok?'completed':'unknown',JSON.stringify({model:entry.model,usage:entry.usage??null,inputSeconds:entry.inputSeconds??null,inputCharacters:entry.inputCharacters??null,latencyMs:entry.latencyMs??null,errorCode:entry.errorCode??null})]);}
  };}
  async function assess(actor,tenant,draftId,id,state,audio){
    const attempt=state.attempts.at(-1),reference=automaticAssessmentReference(attempt),settings=assessmentSettings();
    if(!audio||!settings||!reference)return;
    const inserted=await database.query("INSERT INTO speaking.authoring_preview_feedback(preview_id,attempt_id,reference_text,status) VALUES($1,$2,$3,'pending') ON CONFLICT DO NOTHING RETURNING attempt_id",[id,attempt.id,reference]);if(!inserted.rows.length)return;
    const work=(async()=>{
      let usageId,status='unknown',result=null,diagnostic=null,phase='authorization';const control=new AbortController(),deadline=AbortSignal.timeout(45000),signal=AbortSignal.any([shutdown.signal,control.signal,deadline]);
      const allowed=async()=>{const {row}=await owned(actor,tenant,draftId,id,{write:true});requireValue(row.state.status!=='stopped','SESSION_ENDED','预演已结束。',409);};
      let checking=false;const timer=setInterval(async()=>{if(checking)return;checking=true;try{await allowed();}catch(e){control.abort(e);}finally{checking=false;}},1000);timer.unref();
      try{
        await allowed();
        const decoded=await normalize(audio,signal),pcm=pcmFromWave(Buffer.from(decoded.base64,'base64')),seconds=pcm.length/32000;
        requireValue(seconds>0&&seconds<=30,'INVALID_AUDIO','录音时长无效。');
        const current=await owned(actor,tenant,draftId,id,{write:true});
        usageId=await recordUsage(current.row,'pronunciation');
        phase='provider';
        // Like a student submission, this is an already completed recording.
        const assessor=await assessorFactory(settings),raw=await assessor.assess(pcm,{durationSeconds:seconds,referenceText:reference,signal,timeoutMs:38000,recorded:true});
        phase='validation';
        const validated=validateAssessmentResult(raw);phase='authorization';await allowed();signal.throwIfAborted();phase='validation';
        if(validated.status==='assessed'&&validated.segments.length===1){const s=validated.segments[0];result={accuracy:s.accuracy,fluency:s.fluency,words:s.words.map(w=>({word:w.word,accuracy:w.accuracy,review:w.accuracy!==null&&w.accuracy<60}))};status='succeeded';}else{status='unassessable';result={reason:validated.issues?.includes('no-match')?'no_match':validated.issues?.includes('incomplete-stream')?'incomplete_stream':'invalid_assessment'};}
        diagnostic=tencentResultDetails(raw)??{version:1,outcome:status,stage:'validation',reason:status==='succeeded'?'assessed':validated.issues[0]??'unexpected-result'};
      }catch(error){
        result={reason:error.code==='PREVIEW_LIMIT'?'preview_limit':signal.aborted?'interrupted':'service_error'};
        const provider=tencentFailureDetails(error)?.diagnostic;
        diagnostic={version:1,outcome:'unknown',...(provider??{}),stage:provider?.stage??phase,reason:deadline.aborted?'timeout':signal.aborted?'canceled':provider?.reason??(phase==='validation'?'invalid-assessment':phase==='authorization'?'authorization-unavailable':'request-failed')};
      }finally{
        clearInterval(timer);control.abort();
        await database.transaction(async tx=>{
          const r=(await tx.query('SELECT state,revision FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[id])).rows[0];
          const d=(await tx.query('SELECT revision FROM speaking.authoring_drafts WHERE id=$1',[draftId])).rows[0];
          if(r?.state.status==='stopped'||r?.revision!==d?.revision){status='unknown';result=null;diagnostic={version:1,outcome:'unknown',stage:'authorization',reason:'authorization-unavailable'};}
          await tx.query('UPDATE speaking.authoring_preview_feedback SET status=$3,result=$4::jsonb WHERE preview_id=$1 AND attempt_id=$2',[id,attempt.id,status,JSON.stringify(result)]);
          if(status==='succeeded'&&r?.state.previewVerification){r.state.previewVerification.pronunciation=true;await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb WHERE id=$1',[id,JSON.stringify(r.state)]);}
          if(usageId)await tx.query('UPDATE speaking.authoring_preview_usage SET status=$2,metrics=$3::jsonb,finished_at=now() WHERE id=$1',[usageId,status==='unknown'?'unknown':'completed',JSON.stringify({assessmentStatus:status,...(result?.reason?{reason:result.reason}:{}),assessmentDiagnostic:safeAssessmentDiagnostic(diagnostic)})]);
        });
      }
    })();feedbackJobs.add(work);void work.then(()=>feedbackJobs.delete(work),()=>feedbackJobs.delete(work));
  }
  async function execute(actor,tenant,draftId,row,d,input,action,lease){
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,shutdown.signal,AbortSignal.timeout(115000)]);running.set(row.id,controller);
    let checking=false;const timer=setInterval(async()=>{if(checking)return;checking=true;try{await authorize(actor,tenant,draftId,row.id,lease);}catch(e){controller.abort(e);}finally{checking=false;}},1000);timer.unref();
    try{
      const activity=d.proposal.activities.find(a=>a.id===row.activity_id),rootAdapter=createOralCourse(activity.package),adapter=rootAdapter.forRole?rootAdapter.forRole(row.state.learnerRoleId??input.roleId):rootAdapter,store=createStore({now,ttlMs:Infinity});if(row.state.id)store.set(row.state);
      const runtimeSpeech=row.state.speech??speechForActivity((await draftSpeech(database,d,config)).profile,row.activity_id);
      const runtimeConfig=speechRuntime(config,runtimeSpeech);
      const p=provider(hooks(actor,tenant,draftId,row.id,lease),runtimeConfig);
      const guarded=new Proxy(p,{get(target,key){const fn=target[key];return typeof fn!=='function'?fn:async(...args)=>{signal.throwIfAborted();await authorize(actor,tenant,draftId,row.id,lease);args[1]=AbortSignal.any([signal,...(args[1] instanceof AbortSignal?[args[1]]:[])]);const result=await fn.apply(target,args);await authorize(actor,tenant,draftId,row.id,lease);return result;};}});
      const engine=createEngine({store,config:runtimeConfig,now,enforceSessionLimits:false,newSessionId:()=>row.id,providerFactory:()=>guarded,courses:{get:id=>id===adapter.course.id?adapter:null,list:()=>[adapter.course]},
        fixedSpeechCache,speechCacheScope:`${tenant}:${draftId}:${row.revision}`,onTranscript:async value=>{await authorize(actor,tenant,draftId,row.id,lease);await publishTranscript(row.id,lease,value);}});
      if(action==='review'){
        await engine.languageReview(actor,row.id,{revision:row.state.revision});
        await authorize(actor,tenant,draftId,row.id,lease);signal.throwIfAborted();
        const reviewed=store.get(row.id);
        await database.transaction(async tx=>{
          const draft=(await tx.query('SELECT revision FROM speaking.authoring_drafts WHERE id=$1 FOR UPDATE',[draftId])).rows[0];
          requireValue(draft?.revision===row.revision,'AUTHORING_CHANGED','课程已变化，本次建议停止。',409);
          if(row.state.previewMode==='formal')requireValue(row.state.previewArtSignature===(await courseArtPreparation(tx,d)).signature,'PREVIEW_ART_CHANGED','配图已变化，本次建议停止。',409);
          const current=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[row.id])).rows[0];
          requireValue(current.lease_id===lease&&current.state.revision===row.state.revision&&!signal.aborted,'AUTHORING_CHANGED','预演记录已变化，本次建议停止。',409);
          // Merge only review output: pronunciation may finish concurrently.
          current.state.languageReview=reviewed.languageReview;current.state.usage=reviewed.usage;current.state.privateAudits=reviewed.privateAudits;
          await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1',[row.id,JSON.stringify(current.state)]);
          await tx.query("UPDATE speaking.authoring_preview_requests SET status='completed' WHERE preview_id=$1 AND request_id=$2",[row.id,input.requestId]);
        });
        return get(actor,tenant,draftId,row.id);
      }
      const args={revision:input.turnRevision,requestId:input.requestId,...(input.text!==undefined?{text:input.text}:{}),...(input.audio?{audio:input.audio}:{}),...(input.kind?{kind:input.kind}:{}),...(input.target?{target:input.target}:{})};
      const raw=action==='start'?await engine.createSession(actor,{mode:'fixed',provider:'live',courseId:adapter.course.id,roleId:input.roleId},{requireSpeech:true,classroom:true,speech:runtimeSpeech}):await engine[action](actor,row.id,args);
      const state=store.get(row.id),out=practiceSessionView(raw,{id:row.id,title:d.proposal.title,activity_id:activity.id,activity_title:activity.title},activity.package);
      const goals=adapter.definition.tasks.flatMap(t=>t.goals);out.stepLabels=goals.map(g=>g.labelZh);out.currentStep=goals.findIndex(g=>g.id===raw.step)+1;
      out.taskComplete=state.status==='completed'&&!state.skipped.length&&goals.every(g=>state.completedGoals.includes(g.id));
      out.completionEvidence=projectCompletion(state,goals);
      const last=state.attempts.at(-1);out.latestRecording=last?.inputMode==='audio'&&!last.technicalError?{attemptId:last.id,text:last.transcript}:null;
      let media;if(raw.response.audioUrl){const id=raw.response.audioUrl.split('/').at(-1);media={id,...engine.getMedia(actor,row.id,id)};out.response.audioUrl=`sessions/${row.id}/media/${id}`;out.response.audioExpiresAt=now()+previewMediaDurationMs;}
      state.previewVerification={...row.state.previewVerification,pronunciationRequired:!!assessmentSettings(),speechInput:!!row.state.previewVerification?.speechInput||state.attempts.some(a=>a.inputMode==='audio'&&!a.technicalError&&a.transcript),speechOutput:!!row.state.previewVerification?.speechOutput||!!media,
        interaction:out.taskComplete};
      state.speech=runtimeSpeech;state.previewSpeechSignature=row.state.previewSpeechSignature;
      state.previewMode=row.state.previewMode??'formal';state.previewArtSignature=row.state.previewArtSignature;state.previewArt=row.state.previewArt;
      await authorize(actor,tenant,draftId,row.id,lease);
      await database.transaction(async tx=>{
        const current=(await tx.query('SELECT revision FROM speaking.authoring_drafts WHERE id=$1 FOR UPDATE',[draftId])).rows[0];
        requireValue(current?.revision===row.revision,'AUTHORING_CHANGED','课程已变化，请重新开始仿真。',409);
        if(state.previewMode==='formal')requireValue(state.previewArtSignature===(await courseArtPreparation(tx,d)).signature,'PREVIEW_ART_CHANGED','配图已变化，请重新预演。',409);
        const latest=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[row.id])).rows[0];
        requireValue(latest.lease_id===lease&&!signal.aborted,'AUTHORING_CHANGED','这次预演操作已失效。',409);
        if(latest.state.previewVerification?.pronunciation)state.previewVerification.pronunciation=true;
        await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb,public_view=$3::jsonb,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1',[row.id,JSON.stringify(state),JSON.stringify(out)]);
        await tx.query("UPDATE speaking.authoring_preview_requests SET status='completed' WHERE preview_id=$1 AND request_id=$2",[row.id,input.requestId]);
        await tx.query('DELETE FROM speaking.authoring_preview_media WHERE preview_id=$1',[row.id]);
        if(media)await tx.query('INSERT INTO speaking.authoring_preview_media VALUES($1,$2,$3,$4,$5,$6)',[row.id,media.id,state.revision,media.mimeType,media.bytes,new Date(out.response.audioExpiresAt)]);
      });
      if(action==='submit')await assess(actor,tenant,draftId,row.id,state,input.audio);
      return get(actor,tenant,draftId,row.id);
    }catch(error){
      await database.transaction(async tx=>{
        await tx.query("UPDATE speaking.authoring_preview_requests SET status='unknown' WHERE preview_id=$1 AND request_id=$2 AND status='pending'",[row.id,input.requestId]);
        await tx.query("UPDATE speaking.authoring_previews SET public_view=public_view-'pendingTranscript',lease_id=NULL,lease_until=NULL WHERE id=$1 AND lease_id=$2",[row.id,lease]);
      });
      if(error.code==='PREVIEW_LIMIT')throw error;
      throw fault('PREVIEW_INTERRUPTED','本次仿真操作未完成，已有记录保留；不会自动重发或改用文字模拟。请查看服务状态后再试。',409);
    }finally{clearInterval(timer);running.delete(row.id);controller.abort();}
  }
  async function run(actor,tenant,draftId,input){
    shape(input,['activityId','revision','previewId','action','text','audio','kind','target','requestId','turnRevision','confirmed','roleId','previewMode']);
    if(input.previewMode!==undefined)requireValue(['formal','trial'].includes(input.previewMode),'AUTHORING_INVALID','请选择正式预演或先试对话。');
    const action=input.previewId?(input.action??'get'):'start';requireValue(['start','get','submit','help','skip','stop','access','review'].includes(action),'AUTHORING_INVALID','预演操作无效。');
    if(action==='get')return get(actor,tenant,draftId,input.previewId);
    if(action==='access'){const {row,d}=await owned(actor,tenant,draftId,input.previewId,{write:true});requireValue(!courseDialogueIssues(d.proposal).length,'COURSE_DIALOGUE_INVALID','课程台词归属存在冲突，请先修订课程后再预演。',409);requireValue(row.state.status==='active','SESSION_ENDED','预演已结束。',409);return{ok:true,...(pendingTranscript(row,now())?{pendingTranscript:pendingTranscript(row,now())}:{})};}
    if(action==='stop'){
      const {row}=await owned(actor,tenant,draftId,input.previewId,{write:true});running.get(row.id)?.abort();
      await database.transaction(async tx=>{const r=(await tx.query('SELECT * FROM speaking.authoring_previews WHERE id=$1 FOR UPDATE',[row.id])).rows[0];if(r.state.status!=='active'&&!r.lease_id)return;r.state.status='stopped';r.state.revision=(r.state.revision??0)+1;if(r.public_view){r.public_view.status='stopped';r.public_view.revision=r.state.revision;r.public_view.response.audioUrl=null;}
        await tx.query('UPDATE speaking.authoring_previews SET state=$2::jsonb,public_view=$3::jsonb,lease_id=NULL,lease_until=NULL WHERE id=$1',[row.id,JSON.stringify(r.state),JSON.stringify(r.public_view)]);await tx.query('DELETE FROM speaking.authoring_preview_media WHERE preview_id=$1',[row.id]);});return get(actor,tenant,draftId,row.id);
    }
    uuid(input.requestId);
    const available=await readiness(actor,tenant,draftId);requireValue(!available.contentIssues?.length,'COURSE_DIALOGUE_INVALID',available.reason,409);requireValue(action==='review'?available.text:available.ready,'PREVIEW_SERVICE_UNAVAILABLE',available.reason,503);
    const d=await access(actor,tenant,draftId,true);requireValue(d.revision===input.revision,'AUTHORING_CHANGED','课程已修订，请开始新版仿真。',409);
    requireValue(d.proposal.activities.some(a=>a.id===input.activityId),'AUTHORING_INVALID','没有这个活动。');
    const selection=createOralCourse(d.proposal.activities.find(a=>a.id===input.activityId).package);
    if(action==='start'&&selection.forRole)selection.forRole(input.roleId);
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
        requireValue(input.roleId===undefined||row.state.learnerRoleId===input.roleId,'AUTHORING_CHANGED','这次预演的角色已固定，换角色请开始新的预演。',409);
        const prior=(await tx.query('SELECT * FROM speaking.authoring_preview_requests WHERE preview_id=$1 AND request_id=$2',[row.id,input.requestId])).rows[0];
        if(prior){requireValue(prior.fingerprint===fingerprint,'REQUEST_CONFLICT','操作编号与内容不一致。',409);requireValue(prior.status==='completed','REQUEST_UNCERTAIN','本次请求尚未确认完成，请查看已有记录；不会自动重试。',409);return{row,existing:true};}
        requireValue(!row.lease_id||new Date(row.lease_until).getTime()<=now(),'SESSION_BUSY','正在处理上一句话。',409);
        requireValue((action==='review'?['completed','stopped'].includes(row.state.status):row.state.status==='active')&&row.state.revision===input.turnRevision,'AUTHORING_CHANGED','预演进度已变化或不适用本次操作，请刷新。',409);
      }else{
        requireValue(action==='start','AUTHORING_NOT_FOUND','没有这次预演。',404);
        const current=(await tx.query('SELECT revision FROM speaking.authoring_drafts WHERE id=$1 FOR UPDATE',[draftId])).rows[0];
        requireValue(current?.revision===d.revision,'AUTHORING_CHANGED','课程已修订，请重新开始。',409);
        const manifest=await courseArtManifest(tx,d),preparation=await courseArtPreparation(tx,d,{manifest}),mode=input.previewMode??'formal';
        if(mode==='formal')requireValue(preparation.ready,'ART_CONFIRM_REQUIRED','请先确认课程配图，或明确选择本课暂不配图，再开始正式预演。',409);
        const speech=await draftSpeech(tx,d,config);
        const state={speech:speechForActivity(speech.profile,input.activityId),previewSpeechSignature:speech.signature,...(selection.forRole?{learnerRoleId:input.roleId}:{}),previewMode:mode,previewArtSignature:preparation.signature,previewArt:manifest.activities[input.activityId]??null};
        const id=randomUUID();row=(await tx.query('INSERT INTO speaking.authoring_previews(id,draft_id,revision,activity_id,actor_id,state,runtime_version,start_request) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING *',[id,draftId,d.revision,input.activityId,actor,JSON.stringify(state),previewRuntimeVersion,input.requestId])).rows[0];
      }
      const lease=randomUUID();await tx.query('UPDATE speaking.authoring_previews SET lease_id=$2,lease_until=$3 WHERE id=$1',[row.id,lease,new Date(now()+120000)]);
      await tx.query("INSERT INTO speaking.authoring_preview_requests VALUES($1,$2,$3,'pending')",[row.id,input.requestId,fingerprint]);return{row,lease};
    });
    if(reserved.existing)return view(reserved.row,d);
    const operation=execute(actor,tenant,draftId,reserved.row,d,input,action,reserved.lease);operations.add(operation);
    try{return await operation;}finally{operations.delete(operation);}
  }
  async function media(actor,tenant,draftId,id,mediaId){
    const {row,d}=await owned(actor,tenant,draftId,id,{write:true});requireValue(!courseDialogueIssues(d.proposal).length,'COURSE_DIALOGUE_INVALID','课程台词归属存在冲突，请先修订课程后再预演。',409);requireValue(row.state.status!=='stopped','MEDIA_EXPIRED','预演已结束。',410);
    const data=(await database.query('SELECT * FROM speaking.authoring_preview_media WHERE preview_id=$1 AND id=$2 AND revision=$3 AND expires_at>$4',[id,uuid(mediaId),row.state.revision,new Date(now())])).rows[0];requireValue(data,'MEDIA_EXPIRED','这段音频已过期，请继续练习。',410);return{bytes:data.bytes,mimeType:data.mime_type};
  }
  return {run,get,readiness,media,drain:()=>Promise.allSettled([...feedbackJobs]),async close(){shutdown.abort();for(const c of running.values())c.abort();await Promise.allSettled([...operations,...feedbackJobs]);}};
}
