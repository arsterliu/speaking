import { readCourseSummaries,attachCourseSummaries } from './authoring-course-summary.mjs';
import { createHash,randomUUID } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { shape,text,uuid,stableJson,authoringPurposes } from './authoring-contract.mjs';
import { batchLimits,pageNumbers,validateScan,validatePlan,planDiff,scanQuestions,applyScanQuestions,planRepairContext } from './batch-contract.mjs';
import { createContentMaterials } from './content-materials.mjs';
import { createCourseAuthoring } from './course-authoring.mjs';
import { createCoursePublication } from './course-publication.mjs';
import { createTokenBudget,tokenBudget,changeTokenBudget } from './authoring-token-budget.mjs';
import { modelMaterialPages } from './authoring-material-input.mjs';
import { authoringModelState,currentAuthoringModels } from './authoring-model-state.mjs';
import { appendPlanProgress,planProgressEvent,planProgressTimeline,planProgressMilestones } from './plan-progress.mjs';
import { planFailureGuidance } from './plan-failure-guidance.mjs';
import { readCallDiagnostic } from './authoring-call-diagnostics.mjs';
import {curriculumArtSettings,artSettingsDTO,saveNewCurriculumArt,validateCurriculumArt,frozenArtStates} from './curriculum-art-settings.mjs';
import {courseArtManifest} from './course-art-manifest.mjs';
import {materialPublicationReadiness} from './material-publication-readiness.mjs';
const within=tx=>({query:(...a)=>tx.query(...a),transaction:fn=>fn(tx)});
const hash=v=>createHash('sha256').update(stableJson(v)).digest('hex');
const pending=['queued','running'],resumable=['waiting_service','interrupted','unknown','failed'];
const maximumPlanRepairs=2;
function repairContext(failed,source,scans=[]){
  const context=planRepairContext(failed,source,scans),lessons=Array.isArray(failed.data?.lessons)?failed.data.lessons:[];
  const sharedPageIssues=source.readyPages.flatMap(page=>{const related=lessons.filter(l=>Array.isArray(l?.pages)&&l.pages.includes(page));const missing=related.filter(l=>typeof l.reuseNote!=='string'||!l.reuseNote.trim());return related.length>1&&missing.length?[{page,missingReuseLessonIds:missing.map(l=>l.id)}]:[];});
  return{...context,sharedPageIssues};
}
function planRepairIssues(failed,source){
  const context=repairContext(failed,source),issues=[];
  if(context.sharedPageIssues.length)issues.push(`第 ${context.sharedPageIssues.map(x=>x.page).join('、')} 页被多个小节共用，需要补充各小节的复用用途。`);
  if(context.conflictingUnassignedPages.length)issues.push(`第 ${context.conflictingUnassignedPages.join('、')} 页同时被小节使用和列为未分配，需要消除冲突。`);
  if(context.missingPages.length)issues.push(`第 ${context.missingPages.join('、')} 页被遗漏，需要安排到小节或说明不采用的原因。`);
  if(context.invalidPages.length)issues.push('部分小节引用了本次材料范围之外的页码，需要核对来源。');
  return issues.length?issues:['候选尚未通过来源或结构检查，系统会根据检查结果修正方案。'];
}
export function createAuthoringBatches(database,{materials,models,authoring,autoRun=true,now=Date.now,courseFormat='complete-scene-v1'}={}){
  let closed=false,busy=false,timer,running;const controllers=new Map();
  const local=tx=>createContentMaterials(within(tx),{autoRun:false,now});
  const scope=(tx,actor,tenant)=>local(tx).access(actor,tenant);
  const configs=async tx=>Object.fromEntries((await tx.query('SELECT purpose,connection_id FROM speaking.authoring_bindings')).rows.map(r=>[r.purpose,r.connection_id]));
  async function audit(tx,ctx,action,id,details={}){await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[randomUUID(),ctx.actor,ctx.tenant,`batch.${action}`,id,JSON.stringify(details)]);}
  async function plan(tx,ctx,id,lock=false){const p=(await tx.query(`SELECT p.*,c.title AS curriculum_title FROM speaking.authoring_plans p JOIN speaking.authoring_curricula c ON c.id=p.curriculum_id WHERE p.id=$1 AND p.owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR p.created_by=$4) ${lock?'FOR UPDATE OF p':''}`,[uuid(id),ctx.tenant,ctx.canManage,ctx.actor])).rows[0];requireValue(p,'BATCH_NOT_FOUND','拆课方案不存在或无权查看。',404);return p;}
  async function batch(tx,ctx,id,lock=false){const b=(await tx.query(`SELECT * FROM speaking.authoring_batches WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR created_by=$4) ${lock?'FOR UPDATE':''}`,[uuid(id),ctx.tenant,ctx.canManage,ctx.actor])).rows[0];requireValue(b,'BATCH_NOT_FOUND','制作批次不存在或无权查看。',404);return b;}
  async function sourceFor(tx,ctx,p){const pages=[];let source;for(const c of p.source_snapshot.chunks){const s=await local(tx).getSelection(ctx.actor,ctx.tenant,c.selectionId);requireValue(s.allowAdapt,'MATERIAL_UNAVAILABLE','来源改编权限已停止。',409);source??=s;pages.push(...s.pages);}return{...source,pages};}
  async function sourceStatus(tx,ctx,p){
    try{
      const selected=await sourceFor(tx,ctx,p);
      // An existing selection remains readable after retirement. The material
      // library's get() intentionally excludes retired public sources.
      const current=(await tx.query('SELECT owner_tenant_id,latest_revision,public_revision FROM speaking.materials WHERE id=$1',[p.material_id])).rows[0];
      const revision=current.owner_tenant_id===ctx.tenant?current.latest_revision:current.public_revision;
      return{available:true,changed:revision!==p.source_snapshot.revision,state:selected.state};
    }catch(e){if(!['MATERIAL_UNAVAILABLE','MATERIAL_NOT_FOUND','MATERIAL_FORBIDDEN'].includes(e.code))throw e;return{available:false,changed:false,state:'unavailable'};}
  }
  async function operation(tx,ctx,input,action,target,work){uuid(input.requestId);await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`batch-operation:${ctx.actor}:${input.requestId}`]);const fingerprint=hash({tenant:ctx.tenant,action,target,input}),old=(await tx.query('SELECT * FROM speaking.authoring_batch_operations WHERE actor_id=$1 AND request_id=$2',[ctx.actor,input.requestId])).rows[0];if(old){requireValue(old.fingerprint===fingerprint,'REQUEST_CONFLICT','请求内容已改变，请重新核对后提交。',409);return old.response;}const result=await work();await tx.query('INSERT INTO speaking.authoring_batch_operations(actor_id,request_id,fingerprint,response) VALUES($1,$2,$3,$4::jsonb)',[ctx.actor,input.requestId,fingerprint,JSON.stringify(result)]);await audit(tx,ctx,action,target.split(':')[0]);return result;}
  function requirements(input){const r={ageNotes:text(input.ageNotes??'',300,true),abilityNotes:text(input.abilityNotes??'',500,true),goal:text(input.goal??'',500,true),minutes:input.minutes??10};requireValue(Number.isInteger(r.minutes)&&r.minutes>=3&&r.minutes<=30,'BATCH_INVALID','每课建议时长为3—30分钟。');return r;}
  function jobDTO(j,available=true,source){return{id:j.id,status:j.status,stage:j.stage,completedSegments:j.cursor,totalSegments:j.segment_count,baseRevision:j.base_revision,reason:j.status==='waiting_service'?(j.reason?.includes('token')?j.reason:'制作暂不可用，已完成片段保留。请核对服务状态后继续。'):j.reason,retryMayInvoke:!!j.active_call,candidate:available?j.outputs.candidate??null:null,diff:available?j.outputs.diff??null:null,...(available&&source&&j.stage==='synthesize'&&j.outputs.failedResponse&&['failed','queued','running','waiting_service'].includes(j.status)?{recovery:{attempts:j.outputs.repair?.attempts??0,maximum:maximumPlanRepairs,feedback:j.feedback??'',issues:planRepairIssues(j.outputs.failedResponse,source)}}:{})};}
  async function createPlan(actor,tenant,input){
    shape(input,['requestId','materialId','revision','pages','ageNotes','abilityNotes','goal','minutes','title','curriculumId','preparationId','artSettings','confirmedTokenBudget']);uuid(input.requestId);uuid(input.materialId);if(input.artSettings!==undefined)validateCurriculumArt(input.artSettings);const req=requirements(input),fingerprint=hash(input);
    if(input.confirmedTokenBudget!==undefined)requireValue(Array.isArray(input.pages)&&input.pages.length>0,'BATCH_INVALID','请明确本次已核对的分析页码。');
    const result=await database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant);requireValue(ctx.writable,'BATCH_UNAVAILABLE','机构服务暂不可用。',409);await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`batch-plan:${actor}:${input.requestId}`]);const old=(await tx.query('SELECT * FROM speaking.authoring_plans WHERE created_by=$1 AND request_id=$2',[actor,input.requestId])).rows[0];if(old){requireValue(old.owner_tenant_id===tenant&&old.fingerprint===fingerprint,'REQUEST_CONFLICT','本次材料或要求已改变。',409);return{id:old.id};}
      const m=await local(tx).get(actor,tenant,input.materialId);requireValue(m.revision===input.revision&&m.state==='active'&&m.allowAdapt,'BATCH_CHANGED','来源已变化或不可制作，请重新打开材料。',409);requireValue(m.pageCount>0&&m.pageCount<=batchLimits.pages,'BATCH_CAPACITY',`本次来源最多${batchLimits.pages}页，请确认解析已完成。`);
      let preparation;
      if(input.preparationId){
        preparation=(await tx.query('SELECT * FROM speaking.material_course_preparations WHERE id=$1 AND material_id=$2 AND owner_tenant_id IS NOT DISTINCT FROM $3::uuid FOR UPDATE',[uuid(input.preparationId),m.id,tenant])).rows[0];
        requireValue(preparation&&(ctx.canManage||preparation.actor_id===actor),'BATCH_NOT_FOUND','没有可管理的课程准备记录。',404);
        const parsed=preparation.parse_job_id?(await tx.query('SELECT revision FROM speaking.material_jobs WHERE id=$1',[preparation.parse_job_id])).rows[0]:null;
        requireValue(preparation.status==='awaiting_pages'&&!preparation.plan_id&&m.revision===(parsed?.revision??preparation.source_revision),'BATCH_CHANGED','材料范围或准备进度已变化，请返回材料重新核对。',409);
        text(input.title,160);
      }
      const allPages=Array.from({length:m.pageCount},(_,i)=>i+1),requested=pageNumbers(input.pages??allPages,allPages),ready=m.pages.filter(p=>requested.includes(p.number)&&p.state==='ready'&&!p.excluded&&!Object.hasOwn(p,'candidateText'));requireValue(ready.length,'BATCH_INVALID','请先准备至少一页可用材料。');
      if(preparation||input.confirmedTokenBudget!==undefined)requireValue(ready.length===requested.length,'MATERIAL_INCOMPLETE','所选页面尚未准备好或有待核对文字，请返回材料调整范围。',409);
      const sizes=new Map((await tx.query('SELECT id,octet_length(bytes)::int AS size FROM speaking.material_previews WHERE material_id=$1',[m.id])).rows.map(r=>[r.id,r.size]));const chunks=[];let chunk=[];
      for(const page of ready){const size=sizes.get(page.previewId)??0;requireValue((page.text?.length??0)<=30000&&size<=8*1024*1024,'BATCH_CAPACITY','单页超过模型容量，请先整理或分卷。');if(chunk.length&&(chunk.length===6||chunk.reduce((n,p)=>n+(p.text?.length??0),0)+(page.text?.length??0)>30000||chunk.reduce((n,p)=>n+(sizes.get(p.previewId)??0),0)+size>8*1024*1024)){chunks.push(chunk);chunk=[];}chunk.push(page);}if(chunk.length)chunks.push(chunk);
      const policy=(await tx.query('SELECT * FROM speaking.authoring_policy WHERE id=1 FOR SHARE')).rows[0];
      if(input.confirmedTokenBudget!==undefined)requireValue(Number.isSafeInteger(input.confirmedTokenBudget)&&input.confirmedTokenBudget===policy.default_token_budget,'BATCH_BUDGET_CHANGED','默认分析预算已变化，请重新核对本次分析。',409);
      const frozen=[];for(const c of chunks){const s=await local(tx).select(actor,tenant,m.id,{requestId:randomUUID(),revision:m.revision,pages:c.map(p=>p.number)});frozen.push({selectionId:s.id,pages:c.map(p=>p.number)});}
      const snapshot={materialId:m.id,title:m.title,bookTitle:m.bookTitle,revision:m.revision,visibility:m.visibility,requestedPages:requested,readyPages:ready.map(p=>p.number),pages:ready.map(p=>({number:p.number,characters:p.text?.length??0,imageBytes:sizes.get(p.previewId)??0,hasImage:!!p.previewId})),unready:requested.filter(n=>!ready.some(p=>p.number===n)).map(n=>{const p=m.pages.find(x=>x.number===n);return{page:n,reason:p?.excluded?'已排除':p&&Object.hasOwn(p,'candidateText')?'文字候选待核对':'尚未准备好'};}),chunks:frozen};
      const id=randomUUID(),jobId=randomUUID(),config=await configs(tx),budgetId=await createTokenBudget(tx,{actor,tenant,kind:'plan',limit:policy.default_token_budget});
      let curriculumId=input.curriculumId;
      if(curriculumId){const c=(await tx.query('SELECT * FROM speaking.authoring_curricula WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR created_by=$4)',[uuid(curriculumId),tenant,ctx.canManage,actor])).rows[0];requireValue(c&&c.material_id===m.id,'BATCH_NOT_FOUND','课程不存在或材料不匹配。',404);requireValue(input.artSettings===undefined,'ART_CHANGED','已有课程请在课程图片设置中调整，不随重新分析覆盖。',409);}
      else{curriculumId=randomUUID();await tx.query('INSERT INTO speaking.authoring_curricula(id,owner_tenant_id,created_by,material_id,title) VALUES($1,$2,$3,$4,$5)',[curriculumId,tenant,actor,m.id,text(input.title??m.title,160)]);await saveNewCurriculumArt(tx,curriculumId,actor,input.artSettings);}
      await tx.query('INSERT INTO speaking.authoring_plans(id,owner_tenant_id,created_by,request_id,fingerprint,material_id,source_snapshot,requirements,budget_id,curriculum_id) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)',[id,tenant,actor,input.requestId,fingerprint,m.id,JSON.stringify(snapshot),JSON.stringify(req),budgetId,curriculumId]);
      await tx.query('INSERT INTO speaking.authoring_plan_jobs(id,plan_id,actor_id,request_id,fingerprint,config_snapshot,limits) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)',[jobId,id,actor,input.requestId,fingerprint,JSON.stringify(config),JSON.stringify({})]);if(preparation)await tx.query("UPDATE speaking.material_course_preparations SET status='planned',plan_id=$2,excluded_pages=$3::jsonb,reason=NULL,updated_at=now() WHERE id=$1",[preparation.id,id,JSON.stringify(allPages.filter(n=>!requested.includes(n)))]);await audit(tx,ctx,'plan_created',id,{pages:requested.length,...(preparation?{preparationId:preparation.id}:{})});return{id,jobId,curriculumId};
    });kick();return result;
  }
  async function setup(actor,tenant){return database.transaction(async tx=>{
    const ctx=await scope(tx,actor,tenant),policy=(await tx.query('SELECT default_token_budget FROM speaking.authoring_policy WHERE id=1')).rows[0];
    return {analysisTokenBudget:policy.default_token_budget,writable:ctx.writable};
  });}
  async function list(actor,tenant){return database.transaction(async tx=>{
    const ctx=await scope(tx,actor,tenant);
    const rows=(await tx.query(`SELECT p.*,c.title AS curriculum_title,j.status,j.stage,j.cursor,COALESCE(jsonb_array_length(r.proposal->'lessons'),0) AS lesson_count FROM speaking.authoring_plans p JOIN speaking.authoring_curricula c ON c.id=p.curriculum_id
      LEFT JOIN speaking.authoring_plan_revisions r ON r.plan_id=p.id AND r.revision=p.revision
      LEFT JOIN LATERAL (SELECT status,stage,cursor FROM speaking.authoring_plan_jobs WHERE plan_id=p.id ORDER BY created_at DESC,id DESC LIMIT 1) j ON true
      WHERE p.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR p.created_by=$3) ORDER BY p.created_at DESC,p.id DESC LIMIT 100`,[tenant,ctx.canManage,actor])).rows;
    const plans=rows.map(p=>({id:p.id,curriculumId:p.curriculum_id,materialId:p.material_id,title:p.curriculum_title,lessonCount:p.lesson_count,revision:p.revision,sourceRevision:p.source_snapshot.revision,pages:p.source_snapshot.requestedPages,status:p.status??'saved',completedSegments:p.cursor??0,totalSegments:p.source_snapshot.chunks.length,updatedAt:p.updated_at}));
    const grouped=new Map();for(const p of plans){if(!grouped.has(p.curriculumId))grouped.set(p.curriculumId,[]);grouped.get(p.curriculumId).push(p);}
    const groups=[...grouped].map(([curriculumId,items])=>{const current=items.find(p=>p.status!=='canceled')??items[0];return{curriculumId,materialId:current.materialId,title:current.title,current,history:items.filter(p=>p.id!==current.id)};});
    const batches=(await tx.query('SELECT id,plan_id,plan_revision,state,created_at FROM speaking.authoring_batches WHERE owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR created_by=$3) ORDER BY created_at DESC LIMIT 100',[tenant,ctx.canManage,actor])).rows;
    return{plans,groups,batches,writable:ctx.writable};
  });}
  async function getPlan(actor,tenant,id){return database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id),{available,changed,state}=await sourceStatus(tx,ctx,p);
    const jobs=(await tx.query('SELECT * FROM speaking.authoring_plan_jobs WHERE plan_id=$1 ORDER BY created_at DESC,id DESC',[id])).rows;const r=(await tx.query('SELECT proposal FROM speaking.authoring_plan_revisions WHERE plan_id=$1 AND revision=$2',[id,p.revision])).rows[0];const max=(await tx.query('SELECT batch_max_courses FROM speaking.authoring_policy WHERE id=1')).rows[0].batch_max_courses;
    const related=(await tx.query(`SELECT q.id,q.source_snapshot->>'revision' AS revision FROM speaking.authoring_plans q
      WHERE q.curriculum_id=$1 AND q.owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR q.created_by=$4)
      ORDER BY CASE WHEN (SELECT status FROM speaking.authoring_plan_jobs WHERE plan_id=q.id ORDER BY created_at DESC,id DESC LIMIT 1)='canceled' THEN 1 ELSE 0 END,q.created_at DESC,q.id DESC LIMIT 1`,[p.curriculum_id,tenant,ctx.canManage,actor])).rows[0];
    const progressCalls=available?(await tx.query('SELECT c.id,c.plan_job_id,c.status,c.created_at,c.finished_at FROM speaking.authoring_calls c JOIN speaking.authoring_plan_jobs j ON j.id=c.plan_job_id WHERE j.plan_id=$1 ORDER BY c.created_at,c.id',[id])).rows:[];
    const courseRows=available?(await tx.query(`SELECT DISTINCT ON (c.lesson_id) c.lesson_id AS "lessonId",j.id AS "jobId",b.id AS "batchId",j.status,j.target_draft_id AS "draftId",d.approval
      FROM speaking.authoring_batch_courses c JOIN speaking.authoring_batches b ON b.id=c.batch_id
      JOIN speaking.authoring_jobs j ON j.id=c.job_id LEFT JOIN speaking.authoring_drafts d ON d.id=j.target_draft_id
      WHERE b.plan_id=$1 AND (j.status<>'canceled' OR j.target_draft_id IS NOT NULL)
      AND ($2::boolean OR j.created_by=$3 OR EXISTS(SELECT 1 FROM speaking.authoring_draft_editors e WHERE e.draft_id=j.target_draft_id AND e.tenant_id=$4 AND e.membership_id=$5))
      ORDER BY c.lesson_id,b.created_at DESC,b.id DESC`,[id,ctx.canManage,actor,tenant,ctx.membershipId??null])).rows:[];
    const jobViews=[];for(const j of jobs){const diagnostic=available&&j.status==='failed'&&j.active_call?await readCallDiagnostic(tx,j.active_call):null;jobViews.push({...jobDTO({...j,segment_count:p.source_snapshot.chunks.length},available,p.source_snapshot),guidance:available?planFailureGuidance(j,p.source_snapshot.chunks,diagnostic):null});}
    const summaries=await readCourseSummaries(tx,ctx),progress=attachCourseSummaries(courseRows,summaries);
    const otherLessons=available?summaries.filter(c=>c.curriculumId===p.curriculum_id&&!progress.some(row=>row.courseId===c.id)):[];
    const planHistory=(await tx.query(`SELECT id,revision,updated_at AS "updatedAt" FROM speaking.authoring_plans
      WHERE curriculum_id=$1 AND id<>$2 AND owner_tenant_id IS NOT DISTINCT FROM $3::uuid AND ($4::boolean OR created_by=$5)
      ORDER BY created_at DESC,id DESC`,[p.curriculum_id,id,tenant,ctx.canManage,actor])).rows;
    const productionHistory=(await tx.query(`SELECT b.id,b.state,b.created_at AS "createdAt" FROM speaking.authoring_batches b
      JOIN speaking.authoring_plans q ON q.id=b.plan_id WHERE q.curriculum_id=$1
      AND b.owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR b.created_by=$4)
      ORDER BY b.created_at DESC,b.id DESC`,[p.curriculum_id,tenant,ctx.canManage,actor])).rows;
    for(const item of productionHistory){
      const members=(await tx.query('SELECT job_id FROM speaking.authoring_batch_courses WHERE batch_id=$1 ORDER BY ordinal',[item.id])).rows;
      const states=members.map(m=>summaries.find(c=>c.id===m.job_id)).filter(Boolean);
      item.total=members.length;item.working=states.filter(c=>pending.includes(c.state)).length;
      item.needsAttention=states.filter(c=>c.needsAttention).length;
      item.ready=states.filter(c=>['unreviewed','reviewable','pending','approved','published'].includes(c.state)).length;
      item.status=item.state==='canceled'?'canceled':item.working?'working':item.needsAttention?'needs_attention':item.ready===item.total?'ready':'saved';
    }
    return{publicationReadiness:await materialPublicationReadiness(tx,{materialId:p.material_id,revision:p.source_snapshot.revision,tenant,actor,canManage:ctx.canManage,sourceValid:available}),artSettings:available?artSettingsDTO(await curriculumArtSettings(tx,p.curriculum_id)):null,courseProgress:progress,otherLessons,planHistory,productionHistory,milestones:available?planProgressMilestones(jobs,p.source_snapshot.chunks.length):[],timeline:available?planProgressTimeline(jobs,progressCalls):[],budget:await tokenBudget(tx,p.budget_id),canManageBudget:ctx.canManage,id:p.id,curriculumId:p.curriculum_id,title:p.curriculum_title,source:{materialId:p.material_id,revision:p.source_snapshot.revision,bookTitle:p.source_snapshot.bookTitle,requestedPages:p.source_snapshot.requestedPages,unready:p.source_snapshot.unready},sourceAvailable:available,sourceChanged:changed,canCreateBatch:ctx.writable&&available&&state==='active',revision:p.revision,requirements:p.requirements,proposal:available?r?.proposal??null:null,jobs:jobViews,models:(await authoringModelState(tx,jobs[0]?.config_snapshot??{},['understand'])).state,currentPlan:related?.id!==id?related:null,writable:ctx.writable&&available,maxCourses:max};});}
  async function updateArtSettings(actor,tenant,id,input){
    shape(input,['requestId','version','enabled','styleId','limits']);uuid(input.requestId);
    const value=validateCurriculumArt({enabled:input.enabled,styleId:input.styleId,limits:input.limits});
    return database.transaction(async tx=>{
      const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id);requireValue(ctx.writable,'BATCH_UNAVAILABLE','当前只能查看课程设置。',409);await sourceFor(tx,ctx,p);
      return operation(tx,ctx,input,'art_settings_updated',id,async()=>{
        await tx.query('SELECT id FROM speaking.authoring_curricula WHERE id=$1 FOR UPDATE',[p.curriculum_id]);
        await tx.query('SELECT curriculum_id FROM speaking.curriculum_art_settings WHERE curriculum_id=$1 FOR UPDATE',[p.curriculum_id]);
        const prior=await curriculumArtSettings(tx,p.curriculum_id);requireValue(prior.version===input.version,'ART_CHANGED','课程图片设置已变化，请刷新后再保存。',409);
        const changed=prior.styleId!==value.styleId||stableJson(prior.limits)!==stableJson(value.limits);
        if(changed){
          requireValue(!(await tx.query("SELECT 1 FROM speaking.course_art_jobs j JOIN speaking.authoring_drafts d ON d.id=j.draft_id WHERE d.curriculum_id=$1 AND j.status IN ('queued','running') LIMIT 1",[p.curriculum_id])).rows.length,'ART_BUSY','本课程仍有图片正在生成，请先等待或停止，再调整画风和大小。',409);
          const drafts=(await tx.query("SELECT d.*,r.proposal FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE d.curriculum_id=$1 AND d.approval NOT IN ('pending','approved','published')",[p.curriculum_id])).rows;
          for(const d of drafts){const manifest=await courseArtManifest(tx,d);requireValue(!Object.values(manifest.activities).some(a=>a.background?.bytes>value.limits.backgroundKB*1024||Object.values(a.avatars).some(x=>x.bytes>value.limits.avatarKB*1024)),'ART_LIMIT_CONFLICT','已有工作稿的图片超过新上限，请先替换或移除这些图片。',409);}
        }
        await tx.query('INSERT INTO speaking.curriculum_art_settings(curriculum_id,actor_id,enabled,style_id,avatar_kb,background_kb) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(curriculum_id) DO UPDATE SET actor_id=$2,enabled=$3,style_id=$4,avatar_kb=$5,background_kb=$6,version=speaking.curriculum_art_settings.version+1,updated_at=now()',[p.curriculum_id,actor,value.enabled,value.styleId,value.limits.avatarKB,value.limits.backgroundKB]);
        if(!value.enabled)await tx.query("UPDATE speaking.course_art_jobs SET status='failed',automatic_disabled=true,message='整课自动配图已关闭，未发送生成请求。',updated_at=now() WHERE automatic AND status='queued' AND draft_id IN (SELECT id FROM speaking.authoring_drafts WHERE curriculum_id=$1)",[p.curriculum_id]);
        return artSettingsDTO(await curriculumArtSettings(tx,p.curriculum_id));
      });
    });
  }
  async function updateBudget(actor,tenant,id,input){
    shape(input,['limit','version']);return database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id,true);requireValue(ctx.canManage&&ctx.writable,'BATCH_FORBIDDEN','需要本机构或平台的课程管理权限。',403);return changeTokenBudget(tx,{actor,tenant,id:p.budget_id,limit:input.limit,version:input.version});});
  }
  async function revisePlan(actor,tenant,id,input){shape(input,['requestId','revision','feedback']);text(input.feedback,2000);const result=await database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id,true);requireValue(ctx.writable&&p.revision===input.revision&&p.revision>0,'BATCH_CHANGED','方案已变化或暂不可修改。',409);await sourceFor(tx,ctx,p);return operation(tx,ctx,input,'plan_revise',id,async()=>{
      requireValue(!(await tx.query("SELECT 1 FROM speaking.authoring_plan_jobs WHERE plan_id=$1 AND status IN ('queued','running')",[id])).rows.length,'BATCH_CHANGED','当前拆课仍在进行，请稍后再提修改意见。',409);
      const prior=(await tx.query('SELECT j.* FROM speaking.authoring_plan_revisions r JOIN speaking.authoring_plan_jobs j ON j.id=r.job_id WHERE r.plan_id=$1 AND r.revision=$2',[id,p.revision])).rows[0],proposal=(await tx.query('SELECT proposal FROM speaking.authoring_plan_revisions WHERE plan_id=$1 AND revision=$2',[id,p.revision])).rows[0].proposal,policy=(await tx.query('SELECT * FROM speaking.authoring_policy WHERE id=1')).rows[0],jobId=randomUUID();
      await tx.query("INSERT INTO speaking.authoring_plan_jobs(id,plan_id,actor_id,request_id,fingerprint,base_revision,feedback,config_snapshot,limits,stage,cursor,outputs) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,'synthesize',$10,$11::jsonb)",[jobId,id,actor,input.requestId,hash(input),p.revision,input.feedback,JSON.stringify(await configs(tx)),JSON.stringify({}),p.source_snapshot.chunks.length,JSON.stringify({scans:prior.outputs.scans,existing:proposal})]);return{id,jobId};});});kick();return result;}
  async function adoptPlan(actor,tenant,id,input){shape(input,['requestId','revision','jobId','confirmed']);requireValue(input.confirmed===true,'BATCH_CONFIRM_REQUIRED','请确认采用这份拆课候选。');return database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id,true);requireValue(ctx.writable,'BATCH_UNAVAILABLE','机构服务暂不可用。');await sourceFor(tx,ctx,p);return operation(tx,ctx,input,'plan_adopt',id,async()=>{const j=(await tx.query('SELECT * FROM speaking.authoring_plan_jobs WHERE id=$1 AND plan_id=$2 FOR UPDATE',[uuid(input.jobId),id])).rows[0];requireValue(j?.status==='reviewable'&&j.base_revision===p.revision&&p.revision===input.revision&&j.base_revision>0,'BATCH_CHANGED','方案已变化，旧候选不能覆盖新方案。',409);const rev=p.revision+1;await tx.query('INSERT INTO speaking.authoring_plan_revisions(plan_id,revision,job_id,proposal) VALUES($1,$2,$3,$4::jsonb)',[id,rev,j.id,JSON.stringify(j.outputs.candidate)]);await tx.query('UPDATE speaking.authoring_plans SET revision=$2,updated_at=now() WHERE id=$1',[id,rev]);await tx.query("UPDATE speaking.authoring_plan_jobs SET status='adopted' WHERE id=$1",[j.id]);return{id,revision:rev};});});}
  async function jobAction(actor,tenant,id,jobId,input,action){shape(input,['requestId','retryConfirmed','useCurrentModels','feedback']);requireValue(input.useCurrentModels===undefined||typeof input.useCurrentModels==='boolean','BATCH_INVALID','模型更新选项无效。');if(input.feedback!==undefined)text(input.feedback,1600);const result=await database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id,true);return operation(tx,ctx,input,`plan_${action}`,jobId,async()=>{const j=(await tx.query('SELECT * FROM speaking.authoring_plan_jobs WHERE id=$1 AND plan_id=$2 FOR UPDATE',[uuid(jobId),id])).rows[0];requireValue(j,'BATCH_NOT_FOUND','拆课进度不存在。',404);
    if(input.feedback!==undefined)requireValue(action==='resume'&&j.status==='failed'&&j.stage==='synthesize'&&j.outputs.failedResponse&&p.revision===j.base_revision&&input.retryConfirmed===true,'BATCH_CHANGED','当前拆课不能提交调整意见，请核对进度与方案版本。',409);
    if(action==='cancel'){requireValue([...pending,...resumable].includes(j.status),'BATCH_CHANGED','拆课已结束。',409);await tx.query("UPDATE speaking.authoring_plan_jobs SET status='canceled',reason='已停止，已完成片段保留；未完成结果可能需要核对。',updated_at=now() WHERE id=$1",[jobId]);await appendPlanProgress(tx,j,'canceled');return{id,jobId,status:'canceled'};}
    requireValue(ctx.writable&&resumable.includes(j.status),'BATCH_CHANGED','当前拆课不能继续。',409);await sourceFor(tx,ctx,p);requireValue(!j.active_call||input.retryConfirmed===true,'BATCH_CONFIRM_REQUIRED','之前的调用可能已处理，核实后再次运行会新增调用。',409);const cfg=input.useCurrentModels?await currentAuthoringModels(tx,j.config_snapshot,['understand'],p.budget_id):!j.cursor&&!j.active_call?await configs(tx):j.config_snapshot;
    // A platform validation fix may make the already paid-for response usable.
    // Recheck the full contract; never mutate the response or reuse an unknown call.
    if(input.feedback===undefined&&j.status==='failed'&&j.stage==='synthesize'&&j.outputs.failedResponse?.callId===j.active_call&&(await tx.query("SELECT 1 FROM speaking.authoring_calls WHERE id=$1 AND plan_job_id=$2 AND status='invalid'",[j.active_call,j.id])).rows.length){
      let candidate;
      try{candidate=applyScanQuestions(j.outputs.failedResponse.data,j.outputs.scans??[],p.source_snapshot);}catch(e){if(!['BATCH_INVALID','BATCH_CAPACITY','AUTHORING_INVALID'].includes(e.code))throw e;}
      if(candidate){
        const locked=await plan(tx,ctx,id,true);requireValue(locked.revision===j.base_revision,'BATCH_CHANGED','拆课方案已变化，请重新核对。',409);
        const outputs={...j.outputs,candidate,...(j.base_revision?{diff:planDiff(j.outputs.existing,candidate)}:{}),progressEvents:[...(j.outputs.progressEvents??[]),planProgressEvent('revalidated',j,j.active_call)]};
        if(!j.base_revision){await tx.query('INSERT INTO speaking.authoring_plan_revisions(plan_id,revision,job_id,proposal) VALUES($1,1,$2,$3::jsonb)',[id,j.id,JSON.stringify(candidate)]);await tx.query('UPDATE speaking.authoring_plans SET revision=1,updated_at=now() WHERE id=$1',[id]);}
        await tx.query("UPDATE speaking.authoring_plan_jobs SET status='reviewable',outputs=$2::jsonb,reason=NULL,active_call=NULL,claim_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[j.id,JSON.stringify(outputs)]);
        await audit(tx,ctx,'plan_candidate_revalidated',id,{jobId,callId:j.active_call});return{id,jobId,status:'reviewable'};
      }
    }
    if(input.useCurrentModels)await audit(tx,ctx,'plan_models_updated',id,{jobId,previousModels:j.config_snapshot,nextModels:cfg});
    const outputs={...j.outputs,repair:{attempts:0,fingerprints:[]}};
    await tx.query("UPDATE speaking.authoring_plan_jobs SET status='queued',config_snapshot=$2::jsonb,active_call=NULL,claim_id=NULL,lease_until=NULL,reason=NULL,feedback=$3,outputs=$4::jsonb,updated_at=now() WHERE id=$1",[jobId,JSON.stringify(cfg),input.feedback?.trim()??j.feedback,JSON.stringify(outputs)]);await appendPlanProgress(tx,j,'resumed');return{id,jobId,status:'queued'};});});if(action==='cancel')controllers.get(jobId)?.abort();else kick();return result;}
  async function recover(){await database.transaction(async tx=>{for(const j of (await tx.query("SELECT id,active_call,stage,cursor FROM speaking.authoring_plan_jobs WHERE status='running' AND lease_until<now() FOR UPDATE SKIP LOCKED")).rows){await tx.query("UPDATE speaking.authoring_plan_jobs SET status=$2,reason='拆课中断，已完成片段保留；不会自动重试已发请求。',claim_id=NULL,lease_until=NULL WHERE id=$1",[j.id,j.active_call?'unknown':'interrupted']);await appendPlanProgress(tx,j,j.active_call?'unknown':'interrupted',j.active_call);if(j.active_call)await tx.query("UPDATE speaking.authoring_calls SET status='unknown',finished_at=now() WHERE id=$1 AND status='running'",[j.active_call]);}await tx.query("UPDATE speaking.authoring_calls SET status='unknown',finished_at=now() WHERE status='running' AND COALESCE(deadline_at,created_at+interval '3 minutes')<now()");});
    const unattempted=(await database.query(`SELECT j.id,j.active_call FROM speaking.authoring_plan_jobs j
      JOIN speaking.authoring_plans p ON p.id=j.plan_id AND p.revision=j.base_revision
      JOIN speaking.authoring_calls c ON c.id=j.active_call AND c.plan_job_id=j.id AND c.status='invalid'
      WHERE j.status='failed' AND j.stage='synthesize' AND j.outputs ? 'failedResponse' AND NOT (j.outputs ? 'repair')
      AND j.outputs->'failedResponse'->>'code' IN ('BATCH_INVALID','AUTHORING_INVALID','AUTHORING_OUTPUT_INVALID')
      ORDER BY j.updated_at LIMIT 20`)).rows;
    for(const j of unattempted)await schedulePlanRepair(j,j.active_call,true);
  }
  async function advancePreparation(){
    const candidates=(await database.query(`SELECT p.* FROM speaking.material_course_preparations p
      LEFT JOIN speaking.material_jobs j ON j.id=p.parse_job_id
      WHERE p.status='pending' OR (p.status='parsing' AND j.status NOT IN ('queued','running'))
      ORDER BY p.updated_at,p.id LIMIT 20`)).rows;
    let changed=false;
    for(const candidate of candidates){
      try{changed=await database.transaction(async tx=>{
        // Match the material APIs' tenant -> material -> preparation lock order.
        const lm=local(tx),m=await lm.get(candidate.actor_id,candidate.owner_tenant_id,candidate.material_id);
        const p=(await tx.query("SELECT * FROM speaking.material_course_preparations WHERE id=$1 AND status IN ('pending','parsing') FOR UPDATE SKIP LOCKED",[candidate.id])).rows[0];
        if(!p)return false;
        requireValue(m.canEdit&&m.writable&&m.state==='active'&&m.allowAdapt,'MATERIAL_UNAVAILABLE','材料、权限或机构服务已变化，请核对后继续。',409);
        const linked=p.parse_job_id?(await tx.query('SELECT * FROM speaking.material_jobs WHERE id=$1',[p.parse_job_id])).rows[0]:null;
        requireValue(m.revision===(linked?.revision??p.source_revision),'BATCH_CHANGED','材料已有新修订，请从当前材料重新准备课程建议。',409);
        if(m.files.some(f=>!f.uploaded)){
          await tx.query('UPDATE speaking.material_course_preparations SET updated_at=now() WHERE id=$1',[p.id]);return false;
        }
        if(linked&&['queued','running'].includes(linked.status))return false;
        const job=linked??m.job;
        if(job&&job.revision===m.revision&&job.status!=='succeeded'){
          if(['queued','running'].includes(job.status)){await tx.query("UPDATE speaking.material_course_preparations SET status='parsing',parse_job_id=$2,updated_at=now() WHERE id=$1",[p.id,job.id]);return true;}
          requireValue(m.pageCount&&m.pages.length,'MATERIAL_INCOMPLETE','材料整理尚未完成，请先继续整理；已完成页会保留。',409);
        }
        if(!m.pageCount||!m.pages.length){
          const result=await lm.start(p.actor_id,p.owner_tenant_id,m.id,{requestId:p.id,version:m.version,pages:[]});
          await tx.query("UPDATE speaking.material_course_preparations SET status='parsing',parse_job_id=$2,updated_at=now() WHERE id=$1",[p.id,result.id]);return true;
        }
        // Preparing a material never authorizes model analysis. Even old intents
        // stop here until the user submits course settings through createPlan.
        await tx.query("UPDATE speaking.material_course_preparations SET status='awaiting_pages',review_pages=true,reason=NULL,updated_at=now() WHERE id=$1",[p.id]);return true;
      })||changed;
      }catch(e){await database.query("UPDATE speaking.material_course_preparations SET status='blocked',reason=$2,updated_at=now() WHERE id=$1 AND status IN ('pending','parsing')",[candidate.id,['MATERIAL_INCOMPLETE','BATCH_CHANGED'].includes(e.code)?e.message:'材料、权限或服务暂不可用，请核对后继续；已保存进度保留。']);changed=true;}
    }return changed;
  }
  async function schedulePlanRepair(job,callId,unattempted=false){return database.transaction(async tx=>{
    const live=(await tx.query('SELECT j.*,p.source_snapshot,p.budget_id,p.owner_tenant_id,p.revision AS plan_revision FROM speaking.authoring_plan_jobs j JOIN speaking.authoring_plans p ON p.id=j.plan_id WHERE j.id=$1 FOR UPDATE OF j',[job.id])).rows[0];
    if(closed||!live||live.outputs.failedResponse?.callId!==callId)return false;
    if(unattempted){
      // Older failures predate automatic repair. Recover only a known-invalid
      // response, once, while its original plan revision is still current.
      if(live.status!=='failed'||live.outputs.repair||live.active_call!==callId||live.base_revision!==live.plan_revision||!['BATCH_INVALID','AUTHORING_INVALID','AUTHORING_OUTPUT_INVALID'].includes(live.outputs.failedResponse.code))return false;
      if(!(await tx.query("SELECT id FROM speaking.authoring_calls WHERE id=$1 AND plan_job_id=$2 AND status='invalid'",[callId,live.id])).rows.length)return false;
    }else if(live.status!=='running'||live.claim_id!==job.claim_id)return false;
    const budget=await tokenBudget(tx,live.budget_id),prior=live.outputs.repair??{attempts:0,fingerprints:[]};
    const {candidate,...diagnostics}=repairContext(live.outputs.failedResponse,live.source_snapshot,live.outputs.scans??[]),fingerprint=hash(diagnostics);
    const repeat=prior.fingerprints?.includes(fingerprint),eligible=prior.attempts<maximumPlanRepairs&&!repeat&&budget.remaining>0&&!budget.running;
    const repair={attempts:eligible?prior.attempts+1:prior.attempts,fingerprints:[...(prior.fingerprints??[]),fingerprint].slice(-3),...(!eligible?{stopReason:repeat?'repeated':prior.attempts>=maximumPlanRepairs?'limit':'budget'}:{})};
    await tx.query('UPDATE speaking.authoring_plan_jobs SET outputs=jsonb_set(outputs,\'{repair}\',$2::jsonb) WHERE id=$1',[job.id,JSON.stringify(repair)]);
    if(!eligible)return false;
    await tx.query("UPDATE speaking.authoring_plan_jobs SET status='queued',active_call=NULL,claim_id=NULL,lease_until=NULL,reason=NULL,updated_at=now() WHERE id=$1",[job.id]);
    await appendPlanProgress(tx,live,'resumed');
    await audit(tx,{actor:live.actor_id,tenant:live.owner_tenant_id},'plan_auto_repair',live.plan_id,{jobId:live.id,round:repair.attempts,callId});return true;
  });}
  async function runNext(){if(closed||busy)return false;busy=true;try{const advanced=await advancePreparation();await recover();const j=await database.transaction(async tx=>{const row=(await tx.query("SELECT * FROM speaking.authoring_plan_jobs WHERE status='queued' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];if(!row)return null;const claim=randomUUID();await tx.query("UPDATE speaking.authoring_plan_jobs SET status='running',claim_id=$2,lease_until=now()+interval '3 minutes' WHERE id=$1",[row.id,claim]);return{...row,claim_id:claim};});if(!j)return advanced;
    const controller=new AbortController();controllers.set(j.id,controller);let callId,started=false,tokens;
    try{const data=await database.transaction(async tx=>{const raw=(await tx.query('SELECT * FROM speaking.authoring_plans WHERE id=$1',[j.plan_id])).rows[0],ctx=await scope(tx,j.actor_id,raw.owner_tenant_id);requireValue(ctx.writable,'BATCH_UNAVAILABLE','机构服务暂不可用。');await sourceFor(tx,ctx,raw);return{p:raw,ctx};});const {p,ctx}=data;let input,images=[];
      requireValue(j.config_snapshot.understand,'AUTHORING_MODEL_UNAVAILABLE','拆课服务尚未配置。',409);const c=await models.connection(j.config_snapshot.understand);
      if(j.stage==='scan'){const chunk=p.source_snapshot.chunks[j.cursor],s=await materials.getSelection(ctx.actor,ctx.tenant,chunk.selectionId),selected=modelMaterialPages(s.pages,c.vision);input={workflow:'batch-scan',requirements:p.requirements,pages:selected.pages};for(const x of selected.imagePages){const b=await materials.binary(ctx.actor,ctx.tenant,s.id,x.previewId,'preview',s.revision,chunk.selectionId);images.push({sourceId:`page-${x.number}`,bytes:b.bytes});}}
      else input={workflow:'batch-plan',requirements:p.requirements,pageIndex:p.source_snapshot.pages,unready:p.source_snapshot.unready,scans:j.outputs.scans,scanQuestions:scanQuestions(j.outputs.scans??[]),...(j.outputs.failedResponse?.stage==='synthesize'?{planRepair:repairContext(j.outputs.failedResponse,p.source_snapshot,j.outputs.scans??[])}:{}),...(j.outputs.existing||j.feedback?{existing:j.outputs.existing??j.outputs.failedResponse?.data,feedback:j.feedback}:{})};
      requireValue(stableJson(input).length<=batchLimits.inputCharacters,'BATCH_CAPACITY','拆课摘要超过单次容量，请缩小范围；已完成片段保留。');callId=randomUUID();
      const connection=await database.transaction(async tx=>{const latest=(await tx.query('SELECT * FROM speaking.authoring_plan_jobs WHERE id=$1 FOR UPDATE',[j.id])).rows[0];requireValue(latest.status==='running'&&latest.claim_id===j.claim_id&&!closed,'AUTHORING_CANCELED','拆课已停止。');const c=await models.beginCall(tx,{id:callId,connectionId:j.config_snapshot.understand,purpose:'understand',planJobId:j.id,actor:ctx.actor,tenant:ctx.tenant});await tx.query('UPDATE speaking.authoring_plan_jobs SET active_call=$2 WHERE id=$1',[j.id,callId]);await appendPlanProgress(tx,j,'started',callId);return c;});started=true;
      const returned=await models.execute(connection,'understand',input,images,controller.signal);tokens=returned.tokens;let result;
      try{result=j.stage==='scan'?validateScan(returned.data,p.source_snapshot.chunks[j.cursor].pages):applyScanQuestions(returned.data,j.outputs.scans??[],p.source_snapshot);}
      catch(e){
        // Keep one bounded, untrusted failed candidate for backend diagnosis only.
        // It is never returned by jobDTO or reused as validated scan/plan input.
        if(stableJson(returned.data).length<=300000)await database.query("UPDATE speaking.authoring_plan_jobs SET outputs=jsonb_set(outputs,'{failedResponse}',$2::jsonb) WHERE id=$1 AND claim_id=$3",[j.id,JSON.stringify({callId,stage:j.stage,code:e.code,rule:e.message,data:returned.data}),j.claim_id]);
        throw e;
      }
      await models.finishCall(callId,'succeeded',tokens);
      await database.transaction(async tx=>{const currentCtx=await scope(tx,ctx.actor,ctx.tenant);requireValue(currentCtx.writable,'BATCH_UNAVAILABLE','机构服务暂不可用。');await sourceFor(tx,currentCtx,p);await tx.query('SELECT id FROM speaking.authoring_plans WHERE id=$1 FOR UPDATE',[p.id]);const latest=(await tx.query('SELECT * FROM speaking.authoring_plan_jobs WHERE id=$1 FOR UPDATE',[j.id])).rows[0];if(latest.status!=='running'||latest.claim_id!==j.claim_id||closed){await tx.query('UPDATE speaking.authoring_plan_jobs SET outputs=$2::jsonb WHERE id=$1',[j.id,JSON.stringify({...latest.outputs,lateReturn:{stage:j.stage,callId,result}})]);return;}
        const out={...latest.outputs,progressEvents:[...(latest.outputs.progressEvents??[]),planProgressEvent('completed',j,callId)]};let status='queued',cursor=j.cursor,stage=j.stage;
        if(j.stage==='scan'){out.scans=[...(out.scans??[]),result];cursor++;if(cursor===p.source_snapshot.chunks.length)stage='synthesize';}
        else{out.candidate=result;status='reviewable';if(j.base_revision)out.diff=planDiff(j.outputs.existing,result);else{await tx.query('SELECT id FROM speaking.authoring_plans WHERE id=$1 FOR UPDATE',[p.id]);await tx.query('INSERT INTO speaking.authoring_plan_revisions(plan_id,revision,job_id,proposal) VALUES($1,1,$2,$3::jsonb)',[p.id,j.id,JSON.stringify(result)]);await tx.query('UPDATE speaking.authoring_plans SET revision=1,updated_at=now() WHERE id=$1',[p.id]);}}
        await tx.query('UPDATE speaking.authoring_plan_jobs SET outputs=$2::jsonb,status=$3,cursor=$4,stage=$5,active_call=NULL,claim_id=NULL,lease_until=NULL,reason=NULL,updated_at=now() WHERE id=$1',[j.id,JSON.stringify(out),status,cursor,stage]);});
    }catch(e){if(e.code==='AUTHORING_BATCH_BUSY'){await database.query("UPDATE speaking.authoring_plan_jobs SET status='queued',active_call=NULL,claim_id=NULL,lease_until=NULL WHERE id=$1 AND claim_id=$2",[j.id,j.claim_id]);return false;}if(started)await models.finishCall(callId,['BATCH_INVALID','BATCH_CAPACITY','AUTHORING_INVALID','AUTHORING_OUTPUT_INVALID'].includes(e.code)?'invalid':'unknown',tokens??e.tokens,e);if(started&&j.stage==='synthesize'&&['BATCH_INVALID','AUTHORING_INVALID','AUTHORING_OUTPUT_INVALID'].includes(e.code)&&await schedulePlanRepair(j,callId))return true;const waiting=['AUTHORING_MODEL_UNAVAILABLE','AUTHORING_KEY_MISSING','AUTHORING_VISION_REQUIRED','AUTHORING_LIMIT','AUTHORING_TOKENS_UNKNOWN','MATERIAL_FORBIDDEN','MATERIAL_UNAVAILABLE','MATERIAL_NOT_FOUND','TENANT_FORBIDDEN','BATCH_UNAVAILABLE'].includes(e.code);const status=waiting?'waiting_service':started&&!['BATCH_INVALID','BATCH_CAPACITY','AUTHORING_INVALID','AUTHORING_OUTPUT_INVALID'].includes(e.code)?'unknown':'failed';await database.query("UPDATE speaking.authoring_plan_jobs SET status=$2,reason=$3,claim_id=NULL,lease_until=NULL,updated_at=now(),outputs=jsonb_set(outputs,'{progressEvents}',coalesce(outputs->'progressEvents','[]'::jsonb)||$5::jsonb) WHERE id=$1 AND status='running' AND claim_id=$4",[j.id,status,waiting?(['AUTHORING_LIMIT','AUTHORING_TOKENS_UNKNOWN'].includes(e.code)?e.message:'制作暂不可用，已完成片段保留。请核对服务状态后继续。'):status==='unknown'?'请求结果或保存状态未知；核实前不会再次调用。':e.code==='BATCH_CAPACITY'?'拆课范围或摘要超过容量，请缩小材料范围；已完成片段保留。':j.stage==='scan'?'当前段返回的内容未通过分析结果校验，已完成片段保留。':'拆课方案未通过来源、遗漏或依赖检查，可核对后明确重试。',j.claim_id,JSON.stringify([planProgressEvent(status,j,started?callId:undefined)])]);}finally{controllers.delete(j.id);}return true;
  }finally{busy=false;}}
  async function createBatch(actor,tenant,id,input){shape(input,['requestId','revision','lessonIds','goal','ageNotes','abilityNotes','minutes','regenerateConfirmed']);uuid(input.requestId);requireValue(input.regenerateConfirmed===undefined||typeof input.regenerateConfirmed==='boolean','BATCH_CONFIRM_REQUIRED','兼容选项格式无效。');const result=await database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),p=await plan(tx,ctx,id,true);requireValue(ctx.writable,'BATCH_UNAVAILABLE','机构服务暂不可用。',409);return operation(tx,ctx,input,'created',id,async()=>{
    requireValue(p.revision===input.revision&&p.revision>0,'BATCH_CHANGED','拆课方案已变化，请核对当前修订。',409);const s=await sourceFor(tx,ctx,p);requireValue(s.state==='active','MATERIAL_UNAVAILABLE','来源已停止新使用。',409);const proposal=(await tx.query('SELECT proposal FROM speaking.authoring_plan_revisions WHERE plan_id=$1 AND revision=$2',[id,p.revision])).rows[0].proposal,policy=(await tx.query('SELECT * FROM speaking.authoring_policy WHERE id=1')).rows[0];
    requireValue(Array.isArray(input.lessonIds)&&input.lessonIds.length>0&&input.lessonIds.length<=policy.batch_max_courses&&new Set(input.lessonIds).size===input.lessonIds.length&&input.lessonIds.every(key=>proposal.lessons.some(l=>l.id===key)),'BATCH_INVALID',`请选择1—${policy.batch_max_courses}节本方案中的课程。`);const chosen=proposal.lessons.filter(l=>input.lessonIds.includes(l.id));requireValue(chosen.every(l=>l.dialogueSuitable&&!l.questions.length),'BATCH_INPUT_REQUIRED','所选课仍有关键疑点或不适合对话，请先通过拆课意见澄清；其他课可单独制作。',409);
    const req=requirements({...p.requirements,...input}),cfg=await configs(tx);requireValue(authoringPurposes.every(use=>cfg[use]),'AUTHORING_MODEL_UNAVAILABLE','制作服务尚未准备好，拆课方案已保存，请核对服务状态后继续。',409);const batchId=randomUUID(),limits={concurrency:policy.batch_concurrency};await tx.query('INSERT INTO speaking.authoring_batches(id,plan_id,plan_revision,owner_tenant_id,created_by,request_id,fingerprint,plan_snapshot,requirements,config_snapshot,limits) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb)',[batchId,id,p.revision,tenant,actor,input.requestId,hash(input),JSON.stringify(proposal),JSON.stringify(req),JSON.stringify(cfg),JSON.stringify(limits)]);
    const lm=local(tx),worker=createCourseAuthoring(within(tx),{courseFormat,materials:lm,models:{snapshot:()=>configs(tx)},autoRun:false,now});
    try{for(let i=0;i<chosen.length;i++){const lesson=chosen[i],contextHash=hash({lesson,materialDecisions:(proposal.questionResolutions??[]).filter(r=>r.lessonIds.includes(lesson.id)),requirements:req,configs:cfg,source:{materialId:p.material_id,revision:p.source_snapshot.revision}});
      // The plan lock serializes independent batch submissions as well as
      // retries. Only reuse drafts the current author can actually open.
      const previous=(await tx.query(`SELECT c.context_hash,c.job_id,j.status,j.target_draft_id
        FROM speaking.authoring_batch_courses c JOIN speaking.authoring_batches b ON b.id=c.batch_id
        JOIN speaking.authoring_jobs j ON j.id=c.job_id
        WHERE b.plan_id=$1 AND c.lesson_id=$2 AND ($3::boolean OR j.created_by=$4 OR EXISTS(
          SELECT 1 FROM speaking.authoring_draft_editors e WHERE e.draft_id=j.target_draft_id AND e.tenant_id=$5 AND e.membership_id=$6))
        ORDER BY b.created_at DESC,b.id DESC`,[id,lesson.id,ctx.canManage,actor,tenant,ctx.membershipId??null])).rows;
      requireValue(!previous.some(j=>!j.target_draft_id&&j.status!=='canceled'),'BATCH_LESSON_IN_PROGRESS',`“${lesson.title}”已有未完成制作，请回原批次继续或停止该课，再创建新的制作。`,409);
      const prior=previous.find(j=>j.target_draft_id);let jobId,disposition='generated';
      // Legacy regenerateConfirmed cannot create a second working draft for the same plan lesson.
      if(prior){jobId=prior.job_id;disposition=prior.context_hash===contextHash?'reused':'kept';}
      else{const selectionId=randomUUID();await tx.query('INSERT INTO speaking.material_selections(id,owner_tenant_id,actor_id,material_id,revision,page_numbers,request_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',[selectionId,tenant,actor,p.material_id,p.source_snapshot.revision,JSON.stringify(lesson.pages),randomUUID()]);const j=await worker.create(actor,tenant,{requestId:randomUUID(),selectionId,...req},{batchId,lessonId:lesson.id});jobId=j.id;}
      await tx.query('INSERT INTO speaking.authoring_batch_courses(batch_id,lesson_id,ordinal,lesson,context_hash,job_id,disposition) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)',[batchId,lesson.id,i,JSON.stringify(lesson),disposition==='kept'?prior.context_hash:contextHash,jobId,disposition]);}
    }finally{await worker.close();await lm.close();}return{id:batchId,planId:id};});});return result;}
  async function getBatch(actor,tenant,id){return database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),b=await batch(tx,ctx,id),p=await plan(tx,ctx,b.plan_id),{available,changed}=await sourceStatus(tx,ctx,p);
    const rows=(await tx.query('SELECT c.*,j.config_snapshot,j.budget_id,j.status,j.stage,j.reason,j.active_call,j.target_draft_id,d.approval,d.revision AS draft_revision,r.proposal FROM speaking.authoring_batch_courses c JOIN speaking.authoring_jobs j ON j.id=c.job_id LEFT JOIN speaking.authoring_drafts d ON d.id=j.target_draft_id LEFT JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE c.batch_id=$1 ORDER BY c.ordinal',[id])).rows;
    let courses=await Promise.all(rows.map(async r=>({budget:await tokenBudget(tx,r.budget_id),models:(await authoringModelState(tx,r.config_snapshot,authoringPurposes)).state,canManageBudget:ctx.canManage,id:r.lesson_id,title:r.lesson.title,pages:r.lesson.pages,disposition:r.disposition,status:r.status,stage:r.stage,reason:r.status==='waiting_service'?(r.reason?.includes('token')?r.reason:'制作暂不可用，已完成步骤保留。请核对服务状态后继续。'):tenant!==null&&r.status==='canceled'?'本课制作已停止，已完成步骤保留。':tenant!==null&&r.status==='unknown'?'结果待核实，请核对处理结果后再继续。':r.reason,retryMayInvoke:!!r.active_call,jobId:r.job_id,draftId:r.target_draft_id,approval:r.approval,draftRevision:r.draft_revision,...(available?{goals:r.lesson.goals,prerequisites:r.lesson.prerequisites}:{} )})));
    courses=attachCourseSummaries(courses,await readCourseSummaries(tx,ctx));
    const warnings=[];if(available){for(const r of rows)for(const hint of r.lesson.prerequisites){const other=b.plan_snapshot.lessons.find(l=>l.id===hint.lessonId);warnings.push({lessonId:r.lesson_id,text:`${r.lesson.title}：${hint.basis==='explicit'?'模型标为材料依据，须人工核对':'教学建议'}，先学“${other?.title??hint.lessonId}”。${hint.reason}`,pages:hint.sourcePages});}const seen=new Map();for(const r of rows)if(r.proposal){const key=stableJson(r.proposal.objectives.map(x=>x.toLowerCase().trim()).sort());if(seen.has(key))warnings.push({lessonId:r.lesson_id,text:`“${r.lesson.title}”与“${seen.get(key)}”有相同目标，请核对是否是有意复习；不会据此设置通关锁。`,pages:r.lesson.pages});else seen.set(key,r.lesson.title);}}
    const completed=courses.filter(c=>!!c.draftId&&c.disposition!=='kept').length,active=courses.filter(c=>pending.includes(c.status)&&c.disposition==='generated').length;const result={id:b.id,planId:b.plan_id,planRevision:b.plan_revision,title:p.curriculum_title,curriculumId:p.curriculum_id,state:b.state,sourceAvailable:available,sourceChanged:changed,sourceRevision:p.source_snapshot.revision,writable:ctx.writable&&available,courses,completed,total:courses.length,status:b.state==='canceled'?'canceled':active?'working':completed===courses.length?'drafts_ready':'needs_attention',warnings,notice:'批次完成只表示草稿已准备。各课仍须分别预演、审核和发布；原发布版本与任务不变。'};
return result;});}
  async function cancelBatch(actor,tenant,id,input){shape(input,['requestId','confirmed']);requireValue(input.confirmed===true,'BATCH_CONFIRM_REQUIRED','请确认停止未完成制作，已经形成的草稿会保留。');const result=await database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant);await batch(tx,ctx,id);return operation(tx,ctx,input,'canceled',id,async()=>{await tx.query("UPDATE speaking.authoring_batches SET state='canceled',updated_at=now() WHERE id=$1",[id]);return{id,state:'canceled'};});});const jobs=(await database.query("SELECT j.id FROM speaking.authoring_batch_courses c JOIN speaking.authoring_jobs j ON j.id=c.job_id WHERE c.batch_id=$1 AND c.disposition='generated' AND j.status IN ('queued','running','waiting_service','needs_input','interrupted','unknown','failed')",[id])).rows;for(const j of jobs)await authoring.cancel(actor,tenant,j.id).catch(e=>{if(e.code!=='AUTHORING_CHANGED')throw e;});return result;}
  async function resumeCourse(actor,tenant,id,lessonId,input){shape(input,['requestId','answers','retryConfirmed','useCurrentModels']);return database.transaction(async tx=>{const ctx=await scope(tx,actor,tenant),b=await batch(tx,ctx,id);requireValue(ctx.writable&&b.state==='active','BATCH_CHANGED','本批已停止或暂不可继续。',409);return operation(tx,ctx,input,'course_resumed',`${id}:${lessonId}`,async()=>{const c=(await tx.query('SELECT * FROM speaking.authoring_batch_courses WHERE batch_id=$1 AND lesson_id=$2',[id,lessonId])).rows[0];requireValue(c?.disposition==='generated','BATCH_NOT_FOUND','请从原草稿进行修订，不重复制作已保留课程。',404);const lm=local(tx),worker=createCourseAuthoring(within(tx),{courseFormat,materials:lm,publication:createCoursePublication(within(tx),{now}),models:{snapshot:()=>configs(tx)},autoRun:false,now});try{const result=await worker.resume(actor,tenant,c.job_id,{answers:input.answers,retryConfirmed:input.retryConfirmed,useCurrentModels:input.useCurrentModels});return{id,lessonId,status:result.status};}finally{await worker.close();await lm.close();}});});}
  function kick(){if(!autoRun||closed||busy||timer)return;timer=setTimeout(()=>{timer=null;running=(async()=>{while(!closed&&await runNext()){} })().catch(()=>{});},30);timer.unref();}
  const poll=autoRun?setInterval(kick,5000):null;poll?.unref();if(autoRun)kick();
  async function close(){closed=true;clearInterval(poll);clearTimeout(timer);for(const c of controllers.values())c.abort();await running;}
  return{createPlan,setup,list,getPlan,updateBudget,updateArtSettings,revisePlan,adoptPlan,jobAction,createBatch,getBatch,cancelBatch,resumeCourse,runNext,recover,close};
}
