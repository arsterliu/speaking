import {completionEvidence as projectCompletion} from './practice-results.mjs';
import {learningTaskComplete,learningSessionStatus} from './learning-completion.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { createTeachingService } from './teaching-service.mjs';
import {legacySpeech,speechForActivity,speechRuntime} from './speech-profile.mjs';
import { createEngine } from './engine.mjs';
import { createStore } from './store.mjs';
import { createProvider, loadConfig } from './providers.mjs';
import { requireValue, fault } from './errors.mjs';
import {restoreCurriculum} from './learning-catalog.mjs';
import {within, learningId} from './learning-context.mjs';
import { reserveService, beginUsage, finishUsage } from './service-usage.mjs';
import { createInstitutionPronunciation, automaticAssessmentReference } from './institution-pronunciation.mjs';
import { readFeedback } from './learning-feedback.mjs';
import {lessonReview} from './lesson-review.mjs';
import { capturePracticeContext, prepareRehearsal } from './learning-rehearsal.mjs';
import { activityAssignment,readTaskActivities,taskProgress,publicationAvailability,taskNotice } from './learning-activities.mjs';
import { assertPublicationUsable } from './course-publication.mjs';

const duration=15*60_000;
const clone=value=>structuredClone(value);
import { practiceSessionView as publicView,practiceRoleCast } from './practice-session-view.mjs';
import {artContains} from './course-art-manifest.mjs';
import {teachingProgress} from '../public/course-structure.js';
import {savedReview} from '../public/learning-review.js';
import {createFixedSpeechCache} from './fixed-speech-cache.mjs';
import {readyStudentRecordings,studentRecordingDto} from './student-recordings.mjs';
import {createTranscriptProgress,pendingTranscript} from './transcript-progress.mjs';
export function createInstitutionLearning(database,{enabled=false,preview=false,config=loadConfig(),providerFactory,fixedMedia=new Map(),courseMedia=new Map(),now=Date.now,pronunciation={},speechCache,recordings}={}) {
  const fixedSpeechCache=speechCache??(!providerFactory?createFixedSpeechCache():null),publishTranscript=createTranscriptProgress(database,'learning');
  const running=new Map(),budget={used:0};
  const transaction=work=>database.transaction(work);
  const teaching=tx=>createTeachingService(within(tx),{now});
  async function principal(tx,p,write=false) {
    learningId(p.tenantId);
    if(write) await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[p.tenantId]);
    if(p.stationToken) {
      const station=await teaching(tx).getStation(p.stationToken);
      requireValue(station.tenantId===p.tenantId,'FORBIDDEN','学生模式与机构不匹配。',403);
      return {studentId:station.student.id,classId:station.classId};
    }
    const authenticated=(await tx.query(`SELECT a.id FROM speaking.auth_sessions s JOIN speaking.accounts a ON a.auth_subject=s."userId" AND a.auth_issuer='https://speaking.internal/credentials-v1'
      JOIN speaking.workspace_sessions w ON w.auth_session_id=s.id WHERE s.id=$1 AND a.id=$2 AND s."expiresAt">$3 AND w.selected_tenant_id=$4`,[p.sessionId,p.actorId,new Date(now()),p.tenantId])).rows[0];
    requireValue(authenticated,'LOGIN_REQUIRED','登录或机构已变化，请重新进入。',401);
    const ctx=await createTenantService(within(tx),{now}).getAccess(p.actorId,p.tenantId);
    requireValue(ctx.membership.roles.includes('student'),'STUDENT_REQUIRED','需要当前学生身份。',403);
    if(write) await teaching(tx).assertStudentCanRecord(p.actorId,p.tenantId);
    return {studentId:ctx.membership.id};
  }
  async function task(tx,p,taskId,write=false,activityId,checkPublication=true) {
    const who=await principal(tx,p,write);
    const row=(await tx.query(`SELECT t.*,r.active AS recipient_active,v.definition,v.engine_version,v.course_key,v.metadata,g.status AS grant_status,c.status AS class_status,
      e.status AS enrollment_status FROM speaking.learning_tasks t JOIN speaking.task_recipients r ON r.tenant_id=t.tenant_id AND r.task_id=t.id
      JOIN speaking.course_versions v ON v.id=t.version_id JOIN speaking.tenant_courses g ON g.tenant_id=t.tenant_id AND g.version_id=t.version_id
      JOIN speaking.classes c ON c.tenant_id=t.tenant_id AND c.id=t.class_id LEFT JOIN speaking.class_enrollments e ON e.tenant_id=t.tenant_id AND e.class_id=t.class_id AND e.membership_id=r.student_id
      WHERE t.tenant_id=$1 AND t.id=$2 AND r.student_id=$3 AND (v.owner_tenant_id IS NULL OR v.owner_tenant_id=$1)`,[p.tenantId,learningId(taskId),who.studentId])).rows[0];
    requireValue(row && (!who.classId || who.classId===row.class_id),'TASK_NOT_FOUND','练习不存在或未布置给你。',404);
    if(write) {
      requireValue(enabled,'LEARNING_NOT_OPEN','口语练习正在准备，请联系老师。',503);
      requireValue(row.recipient_active && row.status==='active' && row.grant_status==='active' && row.class_status==='active' && row.enrollment_status==='active' && (!row.due_at || new Date(row.due_at).getTime()>now()),'TASK_UNAVAILABLE','任务已结束或暂不可练习，已有记录保留。',403);
      requireValue((await tx.query('SELECT id FROM speaking.service_periods WHERE tenant_id=$1 AND enabled=true AND starts_at<=$2 AND ends_at>$2',[p.tenantId,new Date(now())])).rows.length,'SERVICE_ALLOWANCE','练习服务暂不可用，请联系老师。',403);
    }
    return activityAssignment(tx,{...row,student_id:who.studentId},activityId,{write:write&&checkPublication,continuation:true});
  }
  async function session(tx,p,id,write=false) {
    if(write)await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(p.tenantId)]);
    const row=(await tx.query('SELECT * FROM speaking.learning_sessions WHERE tenant_id=$1 AND id=$2',[p.tenantId,learningId(id)])).rows[0];
    requireValue(row,'SESSION_NOT_FOUND','练习记录不存在。',404);
    const assignment=await task(tx,p,row.task_id,write,row.activity_id);
    requireValue(row.student_id===assignment.student_id,'SESSION_NOT_FOUND','练习记录不存在。',404);
    requireValue(!row.content_deleted_at,'LEARNING_CONTENT_DELETED','这次练习的内容已清除，不能继续访问或提交。',410);
    return {...assignment,...row,title:assignment.title};
  }
  function visible(row) {
    requireValue(!row.content_deleted_at,'LEARNING_CONTENT_DELETED','这次练习的内容已清除，请重新开始练习。',410);
    requireValue(row.public_view,'SESSION_PENDING','练习尚未准备完成，请稍后刷新。',409);
    const result=clone(row.public_view);
    if(!result.rehearsal&&row.status==='completed')result.taskComplete=learningTaskComplete(result,row.status);
    delete result.pendingTranscript;
    if(result.status==='active' && result.expiresAt<=now()) {result.status='stopped';result.response.audioUrl=null;}
    if(row.lease_id && new Date(row.lease_until).getTime()>now()) result.busy=true;
    return result;
  }
  const feedback=createInstitutionPronunciation(database,{...pronunciation,session,now});
  async function detail(tx,row) {
    const output=visible(row),attempt=[...(row.state?.attempts??[])].reverse().find(a=>a.inputMode==='audio'&&!a.technicalError&&a.inputAudioHash);
    // Labels describe the saved course, not whether earlier steps were completed.
    const pkg=row.definition.kind==='fruit'?null:JSON.parse(row.definition.packageSource),root=restoreCurriculum(row),selected=root.forRole?root.forRole(row.state?.learnerRoleId??output.learnerRoleId):root,goals=pkg?selected.definition.tasks.flatMap(task=>task.goals):null;
    output.roleCast=practiceRoleCast(pkg,row.state?.learnerRoleId??output.learnerRoleId);
    Object.assign(output,teachingProgress(pkg,{...output,learnerRoleId:output.learnerRoleId??row.state?.learnerRoleId,completedGoals:row.state?.completedGoals,skipped:row.state?.skipped}));
    const stepLabels=output.rehearsal?['再练这一句']:row.definition.kind==='fruit'
      ?['聊聊苹果','聊聊香蕉','问问小伙伴','一起选水果']
      :goals.map(goal=>goal.labelZh);
    // Oral progress counts resolved goals; it is not the active goal's ordinal.
    const currentStep=output.status!=='active'?null:output.rehearsal?1:goals?goals.findIndex(goal=>goal.id===output.step)+1:output.progress.current;
    const scores=await readFeedback(tx,row.tenant_id,row.id,now());
    for(const score of scores) {
      score.canRehearse=false;
      if(output.status!=='active')try{prepareRehearsal(row,score.attemptId,restoreCurriculum(row),score);score.canRehearse=true;}catch{}
    }
    const records=(await tx.query('SELECT id,activity_id,status,started_at,public_view FROM speaking.learning_sessions WHERE tenant_id=$1 AND task_id=$2 AND student_id=$3 AND content_deleted_at IS NULL ORDER BY started_at DESC,id DESC',[row.tenant_id,row.task_id,row.student_id])).rows;
    const progress=taskProgress(row.taskActivities,records,now()),availability=await publicationAvailability(tx,row.publication_id,row.tenant_id);
    for(const score of scores)score.canRehearse&&=availability.canStart;
    const state=row.state,completionEvidence=goals?projectCompletion(state,goals):undefined;
    const spoken=output.outcome?.spoken??0;
    const result={...output,taskProgress:progress,availability,taskDueAt:row.due_at,notice:await taskNotice(tx,row.tenant_id,row.task_id),completionEvidence,feedbackCoverage:{spoken,obtained:scores.filter(s=>s.status==='succeeded').length,pending:scores.filter(s=>s.status==='pending').length,unavailable:scores.filter(s=>!['pending','succeeded'].includes(s.status)).length,notSent:Math.max(0,spoken-scores.length)},stepLabels,currentStep,feedbackAvailable:feedback.available(),latestRecording:attempt?{attemptId:attempt.id,text:attempt.transcript}:null,feedback:scores};
    const [recording]=recordings?.enabled&&!preview?await readyStudentRecordings(tx,row.tenant_id,{sessionId:row.id,now:now()}):[];
    return {...result,...(recording?{recording:studentRecordingDto(recording)}:{}),learningReview:lessonReview(row,scores,result)};
  }
  async function execute(p,row,operation,input,lease,externalSignal) {
    const controller=new AbortController();running.set(row.id,controller);
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(115_000),...(externalSignal?[externalSignal]:[])]);
    async function authorize() {
      signal.throwIfAborted();
      await transaction(async tx=>{const current=await session(tx,p,row.id,true);requireValue(current.lease_id===lease && new Date(current.lease_until).getTime()>now(),'STALE_REQUEST','练习操作已失效，请刷新查看已保存的进度。',409);});
      signal.throwIfAborted();
    }
    let checking=false;
    const timer=setInterval(async()=>{if(checking)return;checking=true;try{await authorize();}catch(error){controller.abort(error);}finally{checking=false;}},1000);timer.unref();
    try {
    const store=createStore({now});if(row.state?.id) store.set(row.state);
    const rootCurriculum=restoreCurriculum(row),curriculum=rootCurriculum.forRole?rootCurriculum.forRole(row.state?.learnerRoleId??input.roleId):rootCurriculum;
    const adapter=row.rehearsalSeed?{...curriculum,...(curriculum.responseDialogue?{initialDialogue:row.rehearsalSeed.context.dialogue??curriculum.responseDialogue(row.rehearsalSeed.context.state,{action:{}})}:{}),initialDialogueTurns:row.rehearsalSeed.context.dialogueTurns,start:row.rehearsalSeed.context.prompt,initialState:()=>({...curriculum.initialState(),...clone(row.rehearsalSeed.context.state),attempts:[],helpHistory:[]})}:curriculum;
    const practiceContext=operation==='submit'?capturePracticeContext(row.state,adapter):null;
    const usageHooks={before:entry=>transaction(async tx=>{
      const current=await session(tx,p,row.id,true);requireValue(current.lease_id===lease,'STALE_REQUEST','本次练习操作已结束。',409);signal.throwIfAborted();
      return beginUsage(tx,{tenantId:p.tenantId,sessionId:row.id,provider:entry.provider,stage:entry.stage,model:entry.model,now:now()});
    }),after:(usageId,entry)=>finishUsage(database,p.tenantId,usageId,{...entry,sessionId:row.id})};
    let speech=row.state?.speech??row.definition.speech;
    if(!speech){const platform=(await database.query('SELECT legacy_baseline FROM speaking.platform_speech_settings WHERE id=1')).rows[0];const pkg=row.definition.kind==='oral'?JSON.parse(row.definition.packageSource):{};speech={...speechForActivity(legacySpeech({activities:[{id:row.activity_id,package:pkg}]},platform?.legacy_baseline??config),row.activity_id),legacyMedia:true};}
    const runtimeConfig=speechRuntime(config,speech);
    const provider=providerFactory?providerFactory({usageHooks,config:runtimeConfig}):createProvider({mode:preview?'demo':'live',config:runtimeConfig,budget,usageHooks});
    const guarded=new Proxy(provider,{get(target,key){const value=target[key];if(typeof value!=='function')return value;return async(...args)=>{
      if(key==='transcribe')requireValue(args[0].durationSeconds<=30.25,'AUDIO_TOO_LONG','每次录音最多 30 秒。');
      await authorize();args[1]=AbortSignal.any([signal,...(args[1] instanceof AbortSignal?[args[1]]:[])]);
      const result=await value.apply(target,args);await authorize();return result;
    };}});
    const engine=createEngine({store,now,newSessionId:()=>row.id,config:runtimeConfig,providerFactory:()=>guarded,fixedMedia,courseMedia,courses:{get:id=>id===adapter.course.id?adapter:undefined,list:()=>[]},
      fixedSpeechCache,speechCacheScope:`${p.tenantId}:${row.version_id}:${row.activity_id}`,onTranscript:async value=>{await authorize();await publishTranscript(row.id,lease,value);}});
      await authorize();
      let value=operation==='start'?await engine.createSession(row.student_id,{courseId:adapter.course.id,provider:preview?'demo':'live',mode:'fixed',roleId:row.state?.learnerRoleId??input.roleId},{requireSpeech:!preview,classroom:true,speech}):await engine[operation](row.student_id,row.id,input);
      await authorize();const state=store.get(row.id);state.speech=speech;
      if(row.rehearsalSeed) {
        state.rehearsal=clone(row.rehearsalSeed.details);
        // The engine resets skipped goals on creation. Restore them for the
        // original task context, but exclude them from this attempt's counters.
        state.rehearsalPriorSkipped=clone(row.rehearsalSeed.context.state.skipped??[]);
        state.skipped=clone(state.rehearsalPriorSkipped);
        store.set(state);
        value=engine.get(row.student_id,row.id);
      }
      if(operation==='submit'&&state.attempts?.length>row.state.attempts.length)state.attempts.at(-1).practiceContext=practiceContext;
      const lastAttempt=state.attempts?.at(-1);
      if(state.rehearsal&&((operation==='submit'&&lastAttempt?.informationComplete&&!lastAttempt.technicalError&&!lastAttempt.response?.recovery&&!lastAttempt.response?.fallbackReason)||operation==='skip')) {
        state.status=operation==='skip'?'stopped':'completed';
        state.step='done';state.response={text:operation==='skip'?'这句先练到这里。':'这一句练完啦！',audioUrl:null};
        value.status=state.status;value.step=state.step;value.response=clone(state.response);
      }
      value.rehearsal=state.rehearsal??null;
      if(state.rehearsal)value.skipped=(value.skipped??[]).filter(step=>!(state.rehearsalPriorSkipped??[]).includes(step));
      // forRole().definition is compiled into legacy tasks. Persist the map
      // from the immutable source package so reports retain teaching stages.
      const output=publicView(value,row,row.definition.kind==='fruit'?null:JSON.parse(row.definition.packageSource));
      if(row.publication_id)output.taskComplete=!state.rehearsal&&state.status==='completed'&&!(state.skipped??[]).length&&adapter.definition.tasks.flatMap(t=>t.goals).every(g=>state.completedGoals.includes(g.id));
      else if(state.status==='completed')output.taskComplete=learningTaskComplete(output,state.status);
      if(output.taskComplete)output.completedAt=new Date(now()).toISOString();
      if(row.publication_id)output.completionEvidence=projectCompletion(state,adapter.definition.tasks.flatMap(t=>t.goals));
      let media;
      if(value.response?.audioUrl) {
        const id=value.response.audioUrl.split('/').at(-1);media={id,...engine.getMedia(row.student_id,row.id,id)};
        output.response.audioUrl=`sessions/${row.id}/media/${id}`;
      }
      await transaction(async tx=>{
        const current=await session(tx,p,row.id,true);requireValue(current.lease_id===lease && new Date(current.lease_until).getTime()>now(),'STALE_REQUEST','这次操作已失效。',409);
        await tx.query(`UPDATE speaking.learning_sessions SET state=$3::jsonb,public_view=$4::jsonb,status=$5,revision=$6,lease_id=NULL,lease_until=NULL,updated_at=$7 WHERE tenant_id=$1 AND id=$2`,[p.tenantId,row.id,JSON.stringify(state),JSON.stringify(output),state.status,state.revision,new Date(now())]);
        await tx.query("UPDATE speaking.learning_requests SET status='completed' WHERE tenant_id=$1 AND session_id=$2 AND request_id=$3",[p.tenantId,row.id,input.requestId]);
        await tx.query('DELETE FROM speaking.learning_media WHERE tenant_id=$1 AND session_id=$2',[p.tenantId,row.id]);
        if(media) await tx.query('INSERT INTO speaking.learning_media(tenant_id,session_id,id,revision,mime_type,bytes,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[p.tenantId,row.id,media.id,state.revision,media.mimeType,media.bytes,new Date(Math.min(now()+duration,output.expiresAt))]);
        if(operation==='start')await tx.query("UPDATE speaking.service_reservations SET status='consumed' WHERE tenant_id=$1 AND kind='practice' AND operation_key=$2",[p.tenantId,row.id]);
      });
      const attempt=state.attempts?.at(-1);
      if(operation==='submit'&&input.audio&&!preview&&!output.rehearsal) {
        try { await recordings?.save(p.tenantId,row.id,state.revision,attempt,input.audio); }
        catch { process.stderr.write('作业录音保存失败，练习进度已保留。\n'); }
      }
      if(operation==='submit'&&input.audio&&automaticAssessmentReference(attempt)!==null&&feedback.available()) {
        // Save the conversation first. Optional feedback must never roll it back
        // or keep the student waiting for the assessment provider.
        try{await feedback.assess(p,row.id,{attemptId:attempt.id,audio:input.audio},undefined,{background:true});}catch{}
      }
      return transaction(async tx=>detail(tx,await session(tx,p,row.id)));
    } catch(error) {
      // The request reservation survives failure. Never replay uncertain external calls.
      await transaction(async tx=>{
        await tx.query("UPDATE speaking.learning_requests SET status='unknown' WHERE tenant_id=$1 AND session_id=$2 AND request_id=$3 AND status='pending'",[p.tenantId,row.id,input.requestId]);
        await tx.query(`UPDATE speaking.learning_sessions SET public_view=public_view-'pendingTranscript',lease_id=NULL,lease_until=NULL,status=CASE WHEN status='starting' THEN 'failed' ELSE status END WHERE tenant_id=$1 AND id=$2 AND lease_id=$3`,[p.tenantId,row.id,lease]);
        if(operation==='start')await tx.query("UPDATE speaking.service_reservations SET status='unknown' WHERE tenant_id=$1 AND kind='practice' AND operation_key=$2",[p.tenantId,row.id]);
      });
      throw fault('LEARNING_INTERRUPTED','本次操作未完成，已保存的进度保留。请刷新查看；不会自动重发录音。',409);
    } finally {clearInterval(timer);if(running.get(row.id)===controller)running.delete(row.id);controller.abort();}
  }
  return {
    async list(p) {return transaction(async tx=>{
      const who=await principal(tx,p);
      const tasks=(await tx.query(`SELECT t.id,t.title,t.note,r.active AS "recipientActive",t.status,t.publication_id,t.due_at AS "dueAt",t.class_id AS "classId",COALESCE(t.assignment_snapshot->>'courseTitle',v.metadata->>'title') AS "courseTitle",c.name AS "className",g.status AS "courseStatus",c.status AS "classStatus",e.status AS "enrollmentStatus" FROM speaking.learning_tasks t
        JOIN speaking.task_recipients r ON r.tenant_id=t.tenant_id AND r.task_id=t.id JOIN speaking.course_versions v ON v.id=t.version_id
        JOIN speaking.tenant_courses g ON g.tenant_id=t.tenant_id AND g.version_id=t.version_id JOIN speaking.classes c ON c.tenant_id=t.tenant_id AND c.id=t.class_id
        LEFT JOIN speaking.class_enrollments e ON e.tenant_id=t.tenant_id AND e.class_id=t.class_id AND e.membership_id=r.student_id
        WHERE t.tenant_id=$1 AND r.student_id=$2 AND ($3::uuid IS NULL OR t.class_id=$3) ORDER BY t.created_at DESC`,[p.tenantId,who.studentId,who.classId ?? null])).rows;
      const records=(await tx.query(`SELECT id,activity_id,task_id AS "taskId",public_view,started_at AS "startedAt",status FROM speaking.learning_sessions WHERE tenant_id=$1 AND student_id=$2 AND content_deleted_at IS NULL AND ($3::uuid IS NULL OR class_id=$3) ORDER BY started_at DESC,id DESC`,[p.tenantId,who.studentId,who.classId ?? null])).rows;
      const assessments=records.length?(await tx.query("SELECT session_id,result->'words' AS words FROM speaking.learning_assessments WHERE tenant_id=$1 AND session_id=ANY($2::uuid[]) AND status='succeeded' ORDER BY created_at",[p.tenantId,records.map(r=>r.id)])).rows:[];
      for(const t of tasks){t.progress=taskProgress(await readTaskActivities(tx,p.tenantId,t.id),records.filter(r=>r.taskId===t.id),now());t.availability=await publicationAvailability(tx,t.publication_id,p.tenantId);t.notice=await taskNotice(tx,p.tenantId,t.id);delete t.publication_id;}
      return {enabled,preview,recordingAllowed:p.actorId?(await teaching(tx).myLearning(p.actorId,p.tenantId)).student.authorization.allowed:true,tasks,records:records.map(r=>({id:r.id,activityId:r.activity_id,taskId:r.taskId,startedAt:r.startedAt,status:learningSessionStatus(r.public_view,r.status,now()),outcome:r.public_view?.outcome,rehearsal:!!r.public_view?.rehearsal,review:savedReview({...r.public_view,feedback:assessments.filter(a=>a.session_id===r.id).map(a=>({status:'succeeded',words:a.words}))})}))};
    });},
    async get(p,id) {return transaction(async tx=>detail(tx,await session(tx,p,id)));},
    async authorizeArt(p,resource,id,assetId){return transaction(async tx=>{
      if(resource==='sessions'){
        const row=await session(tx,p,id);if(row.publication_id)await assertPublicationUsable(tx,row.publication_id,p.tenantId,{continuation:true});
        requireValue(artContains(row.definition?.art,assetId),'ART_NOT_FOUND','图片不存在。',404);
      }else{
        const activities=await readTaskActivities(tx,p.tenantId,learningId(id)),a=activities.find(a=>artContains(a.art,assetId));
        requireValue(a,'ART_NOT_FOUND','图片不存在。',404);const row=await task(tx,p,id,false,a.id);
        if(row.publication_id)await assertPublicationUsable(tx,row.publication_id,p.tenantId,{continuation:true});
      }
    });},
    async assess(p,id,input,signal) {return feedback.assess(p,id,input,signal);},
    async drainFeedback(){await feedback.drain();},
    async close(){for(const controller of running.values())controller.abort();await feedback.close();},
    async access(p,id) {return transaction(async tx=>{const row=await session(tx,p,id,true);requireValue(row.status==='active'&&row.public_view?.expiresAt>now(),'SESSION_ENDED','本次练习已结束。',409);return {ok:true,...(pendingTranscript(row,now())?{pendingTranscript:pendingTranscript(row,now())}:{})};});},
    async start(p,input,signal) {
      requireValue(input&&Object.keys(input).every(key=>['taskId','activityId','requestId','retry','roleId'].includes(key)),'INVALID_INPUT','包含不允许的字段。');
      if(input.retry){requireValue(Object.keys(input.retry).length===2&&Object.keys(input.retry).every(key=>['sessionId','attemptId'].includes(key)),'INVALID_INPUT','请选择原练习中的一句话。');learningId(input.retry.sessionId);learningId(input.retry.attemptId);}
      learningId(input.requestId);
      const reserved=await transaction(async tx=>{
        const source=input.retry?await session(tx,p,input.retry.sessionId):null;
        const assignment=await task(tx,p,learningId(input.taskId),true,input.activityId??source?.activity_id,false);
        const root=restoreCurriculum(assignment),roleId=input.retry?source.state?.learnerRoleId:input.roleId;
        if(root.forRole)root.forRole(roleId);
        requireValue(!source||source.activity_id===assignment.activity_id&&source.task_id===input.taskId,'REHEARSAL_UNAVAILABLE','请选择当前活动中的一句话。',409);
        const prior=(await tx.query('SELECT * FROM speaking.learning_sessions WHERE tenant_id=$1 AND student_id=$2 AND start_request=$3',[p.tenantId,assignment.student_id,input.requestId])).rows[0];
        if(prior) {requireValue(prior.task_id===input.taskId&&prior.activity_id===assignment.activity_id&&(!root.forRole||prior.state?.learnerRoleId===roleId)&&(prior.state?.rehearsal?.sourceSessionId??null)===(input.retry?.sessionId??null)&&(prior.state?.rehearsal?.sourceAttemptId??null)===(input.retry?.attemptId??null),'REQUEST_CONFLICT','操作编号已用于其他任务或角色。',409);if(assignment.publication_id)await assertPublicationUsable(tx,assignment.publication_id,p.tenantId,{continuation:true});return {result:await detail(tx,{...assignment,...prior})};}
        let rehearsalSeed;
        if(input.retry){
          requireValue(source.task_id===input.taskId,'REHEARSAL_UNAVAILABLE','请选择当前任务中的一句话。',409);
          const score=(await readFeedback(tx,p.tenantId,source.id,now())).find(item=>item.attemptId===input.retry.attemptId);
          rehearsalSeed=prepareRehearsal(source,input.retry.attemptId,root.forRole?root.forRole(roleId):root,score);
        }
        const active=(await tx.query("SELECT * FROM speaking.learning_sessions WHERE tenant_id=$1 AND task_id=$2 AND student_id=$3 AND activity_id=$4 AND status IN ('active','starting')",[p.tenantId,input.taskId,assignment.student_id,assignment.activity_id])).rows[0];
        if(active && (active.public_view?.expiresAt>now() || active.lease_id && new Date(active.lease_until).getTime()>now())) {
          requireValue(!root.forRole||active.state?.learnerRoleId===roleId,'PRACTICE_IN_PROGRESS','另一个角色的练习还未结束，请先继续或结束原练习。',409);
          requireValue(!input.retry||active.state?.rehearsal?.sourceSessionId===input.retry.sessionId&&active.state?.rehearsal?.sourceAttemptId===input.retry.attemptId,'PRACTICE_IN_PROGRESS','还有一段练习未结束，请先返回任务继续或结束它。',409);
          if(assignment.publication_id)await assertPublicationUsable(tx,assignment.publication_id,p.tenantId,{continuation:true});
          return {result:await detail(tx,{...assignment,...active})};
        }
        if(active) await tx.query("UPDATE speaking.learning_sessions SET status='stopped',lease_id=NULL,lease_until=NULL WHERE id=$1",[active.id]);
        if(assignment.publication_id){
          await assertPublicationUsable(tx,assignment.publication_id,p.tenantId);
          const records=(await tx.query('SELECT id,activity_id,status,started_at,public_view FROM speaking.learning_sessions WHERE tenant_id=$1 AND task_id=$2 AND student_id=$3 AND content_deleted_at IS NULL ORDER BY started_at DESC,id DESC',[p.tenantId,input.taskId,assignment.student_id])).rows;
          requireValue(taskProgress(assignment.taskActivities,records,now()).activities.find(a=>a.id===assignment.activity_id)?.ready,'ACTIVITY_LOCKED','请先完成老师安排的前置活动。',409);
        }
        const id=randomUUID(),lease=randomUUID();
        await tx.query(`INSERT INTO speaking.learning_sessions(id,tenant_id,task_id,class_id,version_id,student_id,status,start_request,lease_id,lease_until,started_at,activity_id,state) VALUES($1,$2,$3,$4,$5,$6,'starting',$7,$8,$9,$10,$11,$12::jsonb)`,[id,p.tenantId,input.taskId,assignment.class_id,assignment.version_id,assignment.student_id,input.requestId,lease,new Date(now()+120_000),new Date(now()),assignment.activity_id,JSON.stringify(roleId?{learnerRoleId:roleId}:{})]);
        await reserveService(tx,{tenantId:p.tenantId,sessionId:id,kind:'practice',key:id,now:now()});
        await tx.query("INSERT INTO speaking.learning_requests VALUES($1,$2,$3,$4,'pending')",[p.tenantId,id,input.requestId,'start']);
        return {row:{...assignment,id,task_id:input.taskId,rehearsalSeed,...(roleId?{state:{learnerRoleId:roleId}}:{})},lease};
      });
      return reserved.result ?? execute(p,reserved.row,'start',input,reserved.lease,signal);
    },
    async action(p,id,operation,input,signal) {
      requireValue(['submit','help','skip','decide'].includes(operation),'INVALID_ACTION','练习操作无效。');learningId(input.requestId);
      const allowed={submit:['revision','requestId','text','audio'],help:['revision','requestId','kind','target','audio'],skip:['revision','requestId'],decide:['revision','requestId','choice']}[operation];
      requireValue(Object.keys(input).every(k=>allowed.includes(k)),'INVALID_INPUT','包含不允许的字段。');
      const fingerprint=createHash('sha256').update(JSON.stringify([operation,Object.keys(input).sort().map(k=>[k,input[k]])])).digest('hex');
      const reserved=await transaction(async tx=>{
        const row=await session(tx,p,id,true);
        const prior=(await tx.query('SELECT * FROM speaking.learning_requests WHERE tenant_id=$1 AND session_id=$2 AND request_id=$3',[p.tenantId,id,input.requestId])).rows[0];
        if(prior) {requireValue(prior.fingerprint===fingerprint,'REQUEST_CONFLICT','操作编号与原内容不一致。',409);requireValue(prior.status==='completed','REQUEST_UNCERTAIN','这次操作尚未确认完成，请刷新查看进度，不会自动重试。',409);return {result:await detail(tx,row)};}
        requireValue(row.status==='active' && row.public_view.expiresAt>now(),'SESSION_ENDED','本次练习已结束，请查看记录。',409);
        requireValue(row.revision===input.revision,'STALE_TURN','另一页面已更新练习，请刷新查看。',409);
        requireValue(!row.lease_id || new Date(row.lease_until).getTime()<=now(),'SESSION_BUSY','正在处理上一句话，请稍候。',409);
        const lease=randomUUID();await tx.query("UPDATE speaking.learning_requests SET status='unknown' WHERE tenant_id=$1 AND session_id=$2 AND status='pending'",[p.tenantId,id]);
        await tx.query("INSERT INTO speaking.learning_requests VALUES($1,$2,$3,$4,'pending')",[p.tenantId,id,input.requestId,fingerprint]);
        await tx.query('UPDATE speaking.learning_sessions SET lease_id=$3,lease_until=$4 WHERE tenant_id=$1 AND id=$2',[p.tenantId,id,lease,new Date(now()+120_000)]);return {row,lease};
      });return reserved.result ?? execute(p,reserved.row,operation,input,reserved.lease,signal);
    },
    async stop(p,id) {return transaction(async tx=>{
      await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[p.tenantId]);const row=await session(tx,p,id);
      running.get(id)?.abort();
      const output=row.public_view?clone(row.public_view):{id,status:'stopped',revision:row.revision,response:{text:'本次练习已结束。',audioUrl:null},conversation:[],outcome:{}};
      if(['active','starting'].includes(row.status)){output.status='stopped';output.revision++;output.response.audioUrl=null;await tx.query("UPDATE speaking.learning_sessions SET status='stopped',revision=$3,public_view=$4::jsonb,lease_id=NULL,lease_until=NULL WHERE tenant_id=$1 AND id=$2",[p.tenantId,id,output.revision,JSON.stringify(output)]);}
      await tx.query('DELETE FROM speaking.learning_media WHERE tenant_id=$1 AND session_id=$2',[p.tenantId,id]);return detail(tx,await session(tx,p,id));
    });},
    async media(p,id,mediaId) {return transaction(async tx=>{const row=await session(tx,p,id);if(row.publication_id)await assertPublicationUsable(tx,row.publication_id,p.tenantId,{continuation:true});requireValue(row.status!=='stopped' && row.public_view?.expiresAt>now(),'MEDIA_EXPIRED','这段播放音频已过期。',410);
      const data=(await tx.query('SELECT bytes,mime_type FROM speaking.learning_media WHERE tenant_id=$1 AND session_id=$2 AND id=$3 AND revision=$4 AND expires_at>$5',[p.tenantId,id,learningId(mediaId),row.revision,new Date(now())])).rows[0];requireValue(data,'MEDIA_EXPIRED','这段播放音频已过期。',410);return {bytes:data.bytes,mimeType:data.mime_type};});},
    async sweep() {await database.query('DELETE FROM speaking.learning_media WHERE expires_at<$1',[new Date(now())]);},
  };
}
