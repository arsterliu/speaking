import {describeRevisionScope,revisionChangeGroups} from '../public/course-revision.js';
import { readCourseSummaries } from './authoring-course-summary.mjs';
import {readAuthoringProgress} from './authoring-progress.mjs';
import { assessReview } from './authoring-review-evidence.mjs';
import {readDraftReadiness} from './course-readiness.mjs';
import {courseExampleReview} from './course-example-review.mjs';
import {courseWorkflow} from '../public/course-workflow.js';
import { createHash, randomUUID } from 'node:crypto';
import { createCoursePreview } from './course-preview.mjs';
import { requireValue } from './errors.mjs';
import { shape, text, uuid, authoringPurposes, proposalDiff, stableJson } from './authoring-contract.mjs';
import { assertDraftEditable, invalidateDraftReview } from './course-publication.mjs';
import { createTokenBudget, tokenBudget, changeTokenBudget } from './authoring-token-budget.mjs';
import { modelMaterialPages } from './authoring-material-input.mjs';
import { authoringModelState,currentAuthoringModels } from './authoring-model-state.mjs';
import { workflowInput, validateWorkflowStage, advanceWorkflow } from './authoring-workflow.mjs';
import { readCallDiagnostic } from './authoring-call-diagnostics.mjs';
import { courseFailureGuidance } from './course-failure-guidance.mjs';
import { reviewDecisions } from './authoring-review-decisions.mjs';
import {draftSpeech,saveRevisionSpeech} from './speech-profile.mjs';
import {loadConfig} from './providers.mjs';
import {assertTeachingScope} from './teaching-activity-edit.mjs';
import {assertPracticeOnly,practiceSummary,practiceTargets,sceneOnly} from './authoring-practice.mjs';

const active = ['queued','running'];
function checkRevision(draft,requirements){
  // Never reopen or change an immutable publication before explicit adoption.
  if(requirements.practiceMode==='fill'&&requirements.fromPublished&&draft.approval==='published')return;
  assertDraftEditable(draft);
}
export function createCourseAuthoring(database, { materials, models, publication, previewOptions = {}, autoRun = true, now = Date.now,courseFormat='complete-scene-v1',speechConfig=previewOptions.config??loadConfig() } = {}) {
  let closed = false, busy = false, timer, runningPromise; const controllers = new Map();
  const scope = (actor, tenant) => materials.access(actor, tenant);
  async function job(tx, ctx, id) {
    const r = (await tx.query('SELECT * FROM speaking.authoring_jobs WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR created_by=$4) FOR UPDATE', [uuid(id), ctx.tenant, ctx.canManage, ctx.actor])).rows[0];
    requireValue(r, 'AUTHORING_NOT_FOUND', '制作记录不存在或无权查看。', 404); return r;
  }
  async function draft(tx, ctx, id) {
    const d = (await tx.query('SELECT * FROM speaking.authoring_drafts d WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR created_by=$4 OR EXISTS(SELECT 1 FROM speaking.authoring_draft_editors e WHERE e.draft_id=d.id AND e.tenant_id=$2 AND e.membership_id=$5)) FOR UPDATE', [uuid(id), ctx.tenant, ctx.canManage, ctx.actor, ctx.membershipId ?? null])).rows[0];
    requireValue(d, 'AUTHORING_NOT_FOUND', '课程草稿不存在或无权查看。', 404);
    const r = (await tx.query('SELECT * FROM speaking.authoring_revisions WHERE draft_id=$1 AND revision=$2', [id, d.revision])).rows[0]; return { ...d, ...r };
  }
  async function returnFeedback(tx, d) {
    if (d.approval !== 'returned') return null;
    const r = (await tx.query("SELECT id,revision,decision_note FROM speaking.authoring_reviews WHERE draft_id=$1 AND revision=$2 AND state='returned' ORDER BY decided_at DESC,submitted_at DESC LIMIT 1", [d.id, d.revision])).rows[0];
    return r ? { reviewId: r.id, revision: r.revision, note: r.decision_note } : null;
  }
  async function assertRevisionCurrent(tx, ctx, r) {
    if(r.operation!=='revise')return;
    const base=await draft(tx,ctx,r.target_draft_id);checkRevision(base,r.requirements);
    requireValue(base.revision===r.base_revision,'AUTHORING_CHANGED','原工作稿已变化，请返回工作稿重新提出修改意见。',409);
  }
  function dto(r) {
    return { id: r.id, curriculumId:r.curriculum_id??null,batchId:r.batch_id??null,title: r.outputs.base?.title ?? r.requirements.coursePlan?.title ?? r.source_snapshot.title, sourceTitle:r.source_snapshot.title, selectionId: r.selection_id, operation: r.operation, draftId: r.target_draft_id,
      baseRevision: r.base_revision, targetActivity: r.target_activity, targetStage:r.requirements.targetStage??null, requirements: r.requirements, status: r.status, stage: r.stage,
      practiceSummary:practiceSummary(r.outputs.generate,r.outputs),
      ...(r.operation==='revise'?{revisionScope:describeRevisionScope(r.outputs.scopeBase??r.outputs.base,r.target_activity,r.requirements.targetStage)}:{}),
      reason: r.status==='waiting_service'?(r.reason?.includes('token')?r.reason:'制作暂不可用，材料和进度已保存。请核对服务状态后继续。'):r.owner_tenant_id!==null&&r.status==='canceled'?'制作已停止，已完成步骤保留。':r.owner_tenant_id!==null&&r.status==='unknown'?'本次制作中断，已完成内容保留，可继续尝试。':r.reason, understanding: r.outputs.understand ?? null, candidate: r.outputs.generate ?? null, review: r.outputs.review ? assessReview(r.outputs.review,r.outputs.generate) : null,
      retryMayInvoke: Boolean(r.active_call), diff: r.outputs.diff ?? null, updatedAt: r.updated_at, createdAt: r.created_at };
  }
  async function audit(tx, actor, tenant, action, id, details = {}) { await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [randomUUID(), actor, tenant, action, id, JSON.stringify(details)]); }
  async function create(actor, tenant, input, batchContext=null) {
    const reviewOnly=input?.reviewOnly===true;
    const filling=input?.practiceMode==='fill';
    shape(input, reviewOnly?['requestId','selectionId','draftId','revision','reviewOnly']:filling?['requestId','selectionId','draftId','revision','practiceMode']:['requestId','selectionId','ageNotes','abilityNotes','goal','minutes','draftId','revision','targetActivity','targetStage','feedback','reviewDecisions']);
    requireValue(!(reviewOnly||filling)||input.draftId,'AUTHORING_INVALID','请选择要完善的情境课。');
    requireValue(input.draftId||!input.targetActivity&&!input.targetStage,'AUTHORING_INVALID','修改范围只能用于已有课时。');
    requireValue(input.reviewDecisions===undefined||input.draftId,'AUTHORING_INVALID','复核处理需要关联当前工作稿。');
    uuid(input.requestId); uuid(input.selectionId); const ctx = await scope(actor, tenant); requireValue(ctx.writable, 'AUTHORING_UNAVAILABLE', '机构服务暂不可用。', 409);
    const source = publication && input.draftId ? await publication.sourceForEditor(actor, tenant, input.draftId) : await materials.getSelection(actor, tenant, input.selectionId); requireValue(source.allowAdapt, 'SOURCE_INVALID', '材料未开放课程制作与改编。', 409);
    requireValue(source.pages.length <= 6 && source.pages.every(p => p.state === 'ready' && !p.excluded && !Object.hasOwn(p, 'candidateText')), 'SOURCE_INVALID', '单课最多选用 6 页；请先处理未完成页或文字候选。', 409);
    requireValue(source.pages.reduce((n,p) => n + (p.text?.length ?? 0), 0) <= 30000, 'AUTHORING_CAPACITY', '单课文字最多 3 万字，请减少选页。');
    const requirements = { ageNotes: text(input.ageNotes ?? '', 300, true), abilityNotes: text(input.abilityNotes ?? '', 500, true), goal: text(input.goal ?? '', 500, true), minutes: input.minutes ?? 10,courseFormat };
    requireValue(Number.isInteger(requirements.minutes) && requirements.minutes >= 3 && requirements.minutes <= 30, 'AUTHORING_INVALID', '单课建议时长为 3—30 分钟。');
    const operation = input.draftId ? 'revise' : 'create';
    if (operation === 'revise') {
      uuid(input.draftId);
      requirements.feedback = reviewOnly?'仅复核导入原稿。':filling?'逐个核对尚未配置的目标，仅完善表达要点、中文提示和其他完整说法，保留原课稿和所有已有练习。':text(input.feedback, 2000);
    }else if(courseFormat==='complete-scene-v1')requirements.practiceMode='auto';
    const fingerprint = createHash('sha256').update(stableJson(input)).digest('hex'), configs = await models.snapshot();
    const result = await database.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`authoring-create:${actor}:${input.requestId}`]);
      const repeated = (await tx.query('SELECT * FROM speaking.authoring_jobs WHERE created_by=$1 AND request_id=$2', [actor, input.requestId])).rows[0];
      if (repeated) { requireValue(repeated.fingerprint === fingerprint && repeated.owner_tenant_id === tenant, 'REQUEST_CONFLICT', '请求内容已改变，请重新提交。', 409); return dto(repeated); }
      let batch;
      if(batchContext){batch=(await tx.query('SELECT * FROM speaking.authoring_batches WHERE id=$1 FOR UPDATE',[uuid(batchContext.batchId)])).rows[0];requireValue(batch&&batch.owner_tenant_id===tenant&&batch.created_by===actor&&batch.state==='active'&&operation==='create','AUTHORING_FORBIDDEN','批次制作范围已变化。',409);const lesson=batch.plan_snapshot.lessons.find(l=>l.id===batchContext.lessonId);requireValue(lesson,'AUTHORING_INVALID','本批不包含这节课。');requirements.coursePlan={id:lesson.id,title:lesson.title,goals:lesson.goals,prerequisiteNotes:lesson.prerequisites,context:batch.plan_snapshot.notes,materialDecisions:(batch.plan_snapshot.questionResolutions??[]).filter(r=>r.lessonIds.includes(lesson.id))};}
      let base;
      if (operation === 'revise') {
        base = await draft(tx, ctx, input.draftId);
        if(!filling||base.approval!=='published')assertDraftEditable(base);
        requireValue(base.revision === input.revision && base.selection_id === input.selectionId, 'AUTHORING_CHANGED', '草稿已变化，请重新打开后提出修改意见。', 409);
        assertTeachingScope(base.proposal,input.targetActivity,input.targetStage);
        if(reviewOnly){
          requireValue(base.review.importPending===true&&!base.review.ready,'AUTHORING_CHANGED','这份原稿已处理，请刷新。',409);
          const open=await tx.query("SELECT id FROM speaking.authoring_jobs WHERE target_draft_id=$1 AND base_revision=$2 AND operation='revise' AND status NOT IN ('adopted','canceled')",[base.id,base.revision]);
          requireValue(!open.rows.length,'AUTHORING_CHANGED','已有复核或修改任务，请先处理。',409);
        }
        if(filling)requireValue(sceneOnly(base.proposal)&&practiceTargets(base.proposal).length,'AUTHORING_INVALID','当前课时没有可补充的情境目标。');
        const pending=await tx.query(`SELECT id FROM speaking.authoring_jobs WHERE target_draft_id=$1 AND base_revision=$2
          AND operation='revise' AND requirements->>'practiceMode'='fill' AND status NOT IN ('adopted','canceled') LIMIT 1`,[base.id,base.revision]);
        requireValue(!pending.rows.length,'AUTHORING_CHANGED','已有完善方案，请先查看或放弃现有方案。',409);
      }
      const snapshot = { materialId: source.id, selectionId: input.selectionId, revision: source.revision, title: source.title, usageNote: source.usageNote,
        sources: source.pages.map(p => ({ id: `page-${p.number}`, kind: 'material-page', materialId: source.id, revision: source.revision, page: p.number })),
        pages: source.pages.map(p => ({ number: p.number, text: p.text ?? '', previewId: p.previewId ?? null, kind: p.kind })) };
      const feedback = base ? await returnFeedback(tx, base) : null;
      const previousJob = base ? (await tx.query('SELECT source_snapshot,requirements,outputs,curriculum_id FROM speaking.authoring_jobs WHERE id=$1', [base.job_id])).rows[0] : null;
      if (previousJob) {
        const overrides = Object.fromEntries(['ageNotes','abilityNotes','goal','minutes'].filter(k=>input[k]!==undefined).map(k=>[k,requirements[k]]));
        Object.assign(requirements, previousJob.requirements, overrides, { feedback: requirements.feedback });
        delete requirements.practiceMode;
        delete requirements.fromPublished;
        delete requirements.reviewOnly;
      }
      if(filling)Object.assign(requirements,{courseFormat:'complete-scene-v1',practiceMode:'fill',fromPublished:base.approval==='published'});
      // Never inherit an earlier revision's scope when starting a new edit.
      if(base)requirements.targetStage=input.targetStage??null;
      const sameSource = previousJob && stableJson(previousJob.source_snapshot) === stableJson(snapshot);
      if(base)requirements.reviewDecisions=reviewDecisions(input.reviewDecisions,base.review);
      const id = randomUUID(), outputs = base ? { base: base.proposal, humanReview: assessReview(base.review,base.proposal),
        ...(sameSource && previousJob.outputs.understand ? { understand: previousJob.outputs.understand } : {}),
        ...(feedback ? { reviewFeedback: feedback } : {}) } : {};
      if(reviewOnly){requirements.reviewOnly=true;outputs.generate=base.proposal;}
      const budgetId = base?.budget_id ?? await createTokenBudget(tx,{actor,tenant});
      let curriculumId=previousJob?.curriculum_id;
      if(batch)curriculumId=(await tx.query('SELECT curriculum_id FROM speaking.authoring_plans WHERE id=$1',[batch.plan_id])).rows[0].curriculum_id;
      if(!curriculumId){curriculumId=randomUUID();const selection=(await tx.query('SELECT material_id FROM speaking.material_selections WHERE id=$1',[input.selectionId])).rows[0];await tx.query('INSERT INTO speaking.authoring_curricula(id,owner_tenant_id,created_by,material_id,title) VALUES($1,$2,$3,$4,$5)',[curriculumId,tenant,actor,selection.material_id,source.title]);}
      await tx.query('INSERT INTO speaking.authoring_jobs(id,owner_tenant_id,created_by,request_id,fingerprint,selection_id,source_snapshot,requirements,config_snapshot,operation,target_draft_id,base_revision,target_activity,stage,outputs,batch_id,budget_id,curriculum_id) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18)', [id, tenant, actor, input.requestId, fingerprint, input.selectionId, JSON.stringify(snapshot), JSON.stringify(requirements), JSON.stringify(batch?.config_snapshot??configs), operation, base?.id ?? null, base?.revision ?? null, input.targetActivity || null, reviewOnly?'review':base && outputs.understand ? 'generate' : 'understand', JSON.stringify(outputs),batch?.id??null,budgetId,curriculumId]);
      await audit(tx, actor, tenant, 'authoring.created', id, { operation, sourceRevision: source.revision }); return dto(await job(tx, ctx, id));
    }); kick(); return result;
  }
  async function list(actor, tenant) { const ctx = await scope(actor, tenant);
    // Listing progress must not bypass the per-source checks on get/getDraft.
    // In particular, a revoked source must not remain readable in cached output.
    const jobs = (await database.query('SELECT id,COALESCE(outputs->\'base\'->>\'title\',requirements->\'coursePlan\'->>\'title\',source_snapshot->>\'title\') AS title,source_snapshot->>\'title\' AS \"sourceTitle\",target_draft_id AS \"draftId\",base_revision AS \"baseRevision\",batch_id AS \"batchId\",operation,status,stage,updated_at AS "updatedAt",created_at AS "createdAt" FROM speaking.authoring_jobs WHERE operation<>\'import\' AND owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR created_by=$3) ORDER BY created_at DESC LIMIT 100', [tenant, ctx.canManage, actor])).rows;
    const drafts = (await database.query('SELECT d.*,r.proposal,r.review FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE d.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR d.created_by=$3 OR EXISTS(SELECT 1 FROM speaking.authoring_draft_editors e WHERE e.draft_id=d.id AND e.tenant_id=$1 AND e.membership_id=$4)) ORDER BY d.updated_at DESC LIMIT 100', [tenant, ctx.canManage, actor, ctx.membershipId ?? null])).rows;
    const policy=(await database.query('SELECT default_token_budget FROM speaking.authoring_policy WHERE id=1')).rows[0];
    return { courses:await readCourseSummaries(database,ctx),defaultTokenBudget:policy.default_token_budget,canManageBudget:ctx.canManage,jobs, drafts: drafts.map(d => ({ id: d.id, title: d.proposal.title, revision: d.revision, approval: d.approval, machineReady:d.review.ready, updatedAt: d.updated_at })), writable: ctx.writable };
  }
  async function get(actor, tenant, id) { const ctx = await scope(actor, tenant), r = await database.transaction(tx => job(tx, ctx, id)); if (publication && r.operation === 'revise') await publication.sourceForEditor(actor, tenant, r.target_draft_id); else await materials.getSelection(actor, tenant, r.selection_id); const diagnostic=['failed','unknown'].includes(r.status)&&r.active_call?await readCallDiagnostic(database,r.active_call):null;return {...dto(r),progress:await readAuthoringProgress(database,r),diagnostic:diagnostic?{kind:diagnostic.kind,reason:diagnostic.reason}:null,guidance:courseFailureGuidance(r,diagnostic),budget:await tokenBudget(database,r.budget_id),writable:ctx.writable,canManageBudget:ctx.canManage&&ctx.writable,models:(await authoringModelState(database,r.config_snapshot,authoringPurposes)).state}; }
  async function getDraft(actor, tenant, id) { const ctx = await scope(actor, tenant);
    const { d, feedback } = await database.transaction(async tx => { const d = await draft(tx, ctx, id); return { d, feedback: await returnFeedback(tx, d) }; });
    if (publication) await publication.sourceForEditor(actor, tenant, id); else await materials.getSelection(actor, tenant, d.selection_id);
    const previews = (await database.query('SELECT id,revision,activity_id,state->>\'learnerRoleId\' AS "roleId",state->>\'previewMode\' AS "previewMode",state->>\'previewArtSignature\' AS "artSignature",created_at,updated_at FROM speaking.authoring_previews WHERE draft_id=$1 AND actor_id=$2 ORDER BY created_at DESC LIMIT 30', [id, actor])).rows;
    const origin=(await database.query(`SELECT j.batch_id,j.reason,j.operation,j.target_activity,j.requirements,j.outputs,j.curriculum_id,c.title AS curriculum_title,
      (SELECT job_id FROM speaking.authoring_revisions WHERE draft_id=$2 AND revision=1) AS course_id
      FROM speaking.authoring_jobs j LEFT JOIN speaking.authoring_curricula c ON c.id=j.curriculum_id WHERE j.id=$1`,[d.job_id,id])).rows[0];
    const speech=await draftSpeech(database,d,speechConfig);
    const lastModification=speech.change_kind!=='voice'&&origin?.operation==='revise'?{jobId:d.job_id,revision:d.revision,scope:describeRevisionScope(origin.outputs.scopeBase??origin.outputs.base,origin.target_activity,origin.requirements.targetStage),
      groups:revisionChangeGroups(origin.outputs.diff??[]).map(({key,title,activityId,stageId,items,supporting})=>({key,title,activityId,stageId,count:items.length,supporting:!!supporting}))}:null;
    const {art,artPreparation,previewProgress}=(await readDraftReadiness(database,[d],{actor})).get(id);
    const latestRevision=(await database.query(`SELECT id,status,base_revision,requirements->>'practiceMode' AS mode FROM speaking.authoring_jobs WHERE target_draft_id=$1 AND operation='revise'
      AND ($2::boolean OR created_by=$3) ORDER BY created_at DESC,id DESC LIMIT 1`,[id,ctx.canManage,actor])).rows[0];
    const revisionTask=latestRevision?.base_revision===d.revision&&!['adopted','canceled'].includes(latestRevision.status)&&d.approval!=='pending'&&(d.approval!=='published'||latestRevision.mode==='fill')
      ?{id:latestRevision.id,status:latestRevision.status,baseRevision:latestRevision.base_revision}:null;
    const workflow=courseWorkflow({...d,importPending:d.review.importPending,artPreparation,previewProgress,review:d.review,revisionStatus:latestRevision?.status,baseRevision:latestRevision?.base_revision,revisionMode:latestRevision?.mode});

    return { importPending:d.review.importPending===true,exampleReview:courseExampleReview(d.proposal),workflow,revisionTask,practiceSummary:practiceSummary(d.proposal,origin?.outputs),context:{curriculumId:origin?.curriculum_id??null,curriculumTitle:origin?.curriculum_title??null,courseId:origin?.course_id??null},lastModification,voiceChange:speech.change_kind==='voice',art,artPreparation,previewProgress,budget:await tokenBudget(database,d.budget_id),canManageBudget:ctx.canManage,budgetJobId:d.job_id,id: d.id, batchId:origin?.batch_id??null,productionPause:!d.review.ready&&!d.review.importPending?'自动修订尚未解决全部问题，已暂停以避免重复消耗。当前课程已保存。':null,revision: d.revision, selectionId: d.selection_id, proposal: d.proposal, review: assessReview(d.review,d.proposal), approval: d.approval, returnFeedback: feedback, previews, writable: ctx.writable, editable: ctx.writable && !['pending','published'].includes(d.approval) };
  }
  async function updateBudget(actor,tenant,id,input) {
    shape(input,['limit','version']); const ctx=await scope(actor,tenant);
    requireValue(ctx.canManage&&ctx.writable,'AUTHORING_FORBIDDEN','需要本机构或平台的课程管理权限。',403);
    return database.transaction(async tx=>{const r=await job(tx,ctx,id);return changeTokenBudget(tx,{actor,tenant,id:r.budget_id,limit:input.limit,version:input.version});});
  }
  async function cancel(actor, tenant, id) {
    const ctx = await scope(actor, tenant); await database.transaction(async tx => {
      const r = await job(tx, ctx, id),unchanged=r.operation==='revise'&&r.status==='reviewable'&&r.outputs.base&&r.outputs.generate&&proposalDiff(r.outputs.base,r.outputs.generate).length===0;
      const discard=r.requirements.practiceMode==='fill'&&['reviewable','needs_revision'].includes(r.status);
      requireValue(discard||unchanged||active.includes(r.status) || ['waiting_service','needs_input','interrupted','unknown','failed'].includes(r.status), 'AUTHORING_CHANGED', '当前制作已结束。', 409);
      await tx.query("UPDATE speaking.authoring_jobs SET status='canceled',reason=$2,updated_at=now() WHERE id=$1", [id,discard?'已放弃完善方案，原稿保持不变。':unchanged?'本次没有内容变化，已结束修改，原工作稿保留。':'已停止；已发出的调用结果及费用可能未知。']); await audit(tx, actor, tenant, 'authoring.canceled', id);
    }); controllers.get(id)?.abort(); return { canceled: true };
  }
  async function resume(actor, tenant, id, input) {
    shape(input, ['answers','retryConfirmed','useCurrentModels','feedback','targetActivity','targetStage']);requireValue(input.useCurrentModels===undefined||typeof input.useCurrentModels==='boolean','AUTHORING_INVALID','模型更新选项无效。'); const ctx = await scope(actor, tenant); requireValue(ctx.writable, 'AUTHORING_UNAVAILABLE', '机构服务暂不可用。', 409);
    const r = await database.transaction(tx => job(tx, ctx, id)); if (publication && r.operation === 'revise') await publication.sourceForEditor(actor, tenant, r.target_draft_id); else await materials.getSelection(actor, tenant, r.selection_id);
    requireValue(['waiting_service','needs_input','interrupted','unknown','failed'].includes(r.status)||r.status==='needs_revision'&&r.operation==='revise', 'AUTHORING_CHANGED', '当前制作不能继续。', 409);
    requireValue(r.requirements.practiceMode!=='fill'||(!input.targetActivity&&!input.targetStage),'AUTHORING_INVALID','完善表达要点只能继续处理原定目标。');
    const configs = !r.batch_id&&!authoringPurposes.every(p=>r.config_snapshot[p])&&Object.keys(r.outputs).filter(k => ['understand','generate','review'].includes(k)).length === 0 && !r.active_call ? await models.snapshot() : r.config_snapshot;
    const result = await database.transaction(async tx => { const latest = await job(tx, ctx, id); requireValue(latest.status === r.status && latest.updated_at.toISOString() === r.updated_at.toISOString(), 'AUTHORING_CHANGED', '进度已变化，请刷新。', 409);
      await assertRevisionCurrent(tx,ctx,latest);
      if(['unknown','interrupted'].includes(r.status)&&r.active_call&&input.feedback===undefined&&input.targetActivity===undefined){
        const saved=(await tx.query("SELECT o.output FROM speaking.authoring_calls c JOIN speaking.authoring_call_outputs o ON o.call_id=c.id WHERE c.id=$1 AND c.job_id=$2 AND c.purpose=$3 AND c.status IN ('succeeded','unknown')",[r.active_call,id,r.stage])).rows[0]?.output;
        const late=r.outputs.lateReturn;
        const result=saved??(late?.callId===r.active_call&&late.stage===r.stage?late.result:null);
        if(result){
          const checked=validateWorkflowStage(r.stage,result,r.source_snapshot.sources,r.outputs,r.target_activity,r.requirements);
          if(input.useCurrentModels){
            latest.config_snapshot=await currentAuthoringModels(tx,r.config_snapshot,authoringPurposes,r.budget_id);
            await tx.query('UPDATE speaking.authoring_jobs SET config_snapshot=$2::jsonb WHERE id=$1',[id,JSON.stringify(latest.config_snapshot)]);
          }
          await saveStageResult(tx,latest,checked);
          await audit(tx,actor,tenant,'authoring.result_restored',id,{callId:r.active_call,stage:r.stage});
          return dto(await job(tx,ctx,id));
        }
      }
      if (['unknown','failed','needs_revision'].includes(r.status) || r.active_call) requireValue(input.retryConfirmed === true, 'AUTHORING_CONFIRM_REQUIRED', '远端可能已处理并计费，继续会新增调用，请明确确认。', 409);
      const requirements = { ...r.requirements }; let stage = r.stage,outputs=r.outputs,targetActivity=r.target_activity;
      if(input.targetActivity!==undefined||input.targetStage!==undefined){
        requireValue(r.operation==='revise'&&r.status==='needs_revision'&&input.feedback!==undefined,'AUTHORING_CHANGED','只能在处理最新修改方案时调整修改范围。',409);
        targetActivity=input.targetActivity===undefined?r.target_activity:input.targetActivity;
        requirements.targetStage=input.targetStage??null;
        assertTeachingScope(r.outputs.generate,targetActivity,requirements.targetStage);
      }
      if(input.feedback!==undefined){
        const failedGeneration=r.status==='failed'&&r.stage==='generate';
        requireValue(failedGeneration||r.operation==='revise'&&r.status==='needs_revision','AUTHORING_CHANGED','仅生成失败或等待人工处理的修改方案可补充意见。',409);
        requirements.feedback=text(input.feedback,2000);delete requirements.reviewDecisions;
        if(r.status==='needs_revision'){
          outputs={...r.outputs,humanReview:assessReview(r.outputs.review,r.outputs.generate)};
          // Freeze the latest candidate as the preservation baseline for this
          // human-directed revision. Keep base for the full adoption diff.
          if(input.targetActivity!==undefined||input.targetStage!==undefined)outputs.scopeBase=r.outputs.generate;
          for(const key of ['repairReview','machineReview','reviewVerification','automaticRepairCount','candidateHashes'])delete outputs[key];
        }
      }
      if(r.status==='needs_revision')stage=input.feedback!==undefined||assessReview(r.outputs.review,r.outputs.generate).confirmed?.length?'generate':'review';
      const selectedModels=input.useCurrentModels?await currentAuthoringModels(tx,r.config_snapshot,authoringPurposes,r.budget_id):configs;
      if (r.status === 'needs_input') { requirements.answers = text(input.answers, 3000); stage = 'generate'; }
      await tx.query("UPDATE speaking.authoring_jobs SET status='queued',stage=$2,reason=NULL,requirements=$3::jsonb,config_snapshot=$4::jsonb,outputs=$5::jsonb,target_activity=$6,lease_until=NULL,claim_id=NULL,active_call=NULL,updated_at=now() WHERE id=$1", [id, stage, JSON.stringify(requirements), JSON.stringify(selectedModels),JSON.stringify(outputs),targetActivity]);
      await audit(tx, actor, tenant, 'authoring.resumed', id, { retryConfirmed: input.retryConfirmed === true,useCurrentModels:input.useCurrentModels===true,...(input.useCurrentModels?{previousModels:r.config_snapshot,nextModels:selectedModels}:{}) }); return dto(await job(tx, ctx, id)); }); kick(); return result;
  }
  async function adopt(actor, tenant, id, { revision }) {
    const ctx = await scope(actor, tenant); requireValue(ctx.writable, 'AUTHORING_UNAVAILABLE', '机构服务暂不可用。', 409);
    const r = await database.transaction(tx => job(tx, ctx, id)); if (publication && r.operation === 'revise') await publication.sourceForEditor(actor, tenant, r.target_draft_id); else await materials.getSelection(actor, tenant, r.selection_id);
    return database.transaction(async tx => {
      const candidate = await job(tx, ctx, id);
      if (candidate.status === 'adopted') return { draftId: candidate.target_draft_id, adopted: true };
      requireValue(candidate.operation === 'revise' && candidate.status==='reviewable' && candidate.outputs.review?.ready===true, 'AUTHORING_CHANGED', '修改方案尚未通过自动检查，暂不能确认采用。', 409);
      const d = await draft(tx, ctx, candidate.target_draft_id); requireValue(d.revision === revision && d.revision === candidate.base_revision, 'AUTHORING_CHANGED', '草稿已变化，旧候选不能覆盖新稿。', 409);
      checkRevision(d,candidate.requirements);
      if(candidate.requirements.practiceMode==='fill'){
        assertPracticeOnly(d.proposal,candidate.outputs.generate);
        requireValue(proposalDiff(d.proposal,candidate.outputs.generate).length,'AUTHORING_CHANGED','没有新增要点，无需创建修订。',409);
      }
      if (d.approval === 'approved') await invalidateDraftReview(tx, d.id);
      await tx.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)', [d.id, d.revision + 1, id, JSON.stringify(candidate.outputs.generate), JSON.stringify(candidate.outputs.review)]);
      await saveRevisionSpeech(tx,{...d,revision:d.revision+1,proposal:candidate.outputs.generate},speechConfig,{previous:await draftSpeech(tx,d,speechConfig),kind:'content'});
      await tx.query("UPDATE speaking.authoring_drafts SET revision=revision+1,approval='unreviewed',updated_at=now() WHERE id=$1", [d.id]);
      await tx.query("UPDATE speaking.authoring_jobs SET status='adopted',updated_at=now() WHERE id=$1", [id]);
      await audit(tx, actor, tenant, 'authoring.adopted', d.id, { revision: d.revision + 1, jobId: id }); return { draftId: d.id, revision: d.revision + 1, adopted: true };
    });
  }
  async function recover() { await database.transaction(async tx => {
    // Repair only the old severity/evidence classification bug. This recomputes
    // machine readiness, never content, a paid call, human approval or adoption.
    const paused = (await tx.query(`SELECT * FROM speaking.authoring_jobs
      WHERE status='needs_revision' AND stage='review' AND active_call IS NULL
        AND outputs->'review'->'findings' @> '[{"severity":"suggestion"}]'::jsonb
      FOR UPDATE SKIP LOCKED`)).rows;
    for(const r of paused){
      const old=r.outputs.review;
      if(old.ready!==false || !old.findings?.length || old.findings.some(f=>f.severity!=='suggestion')
        || old.confirmed?.length || !old.unverified?.length || old.unverified.some(f=>f.severity!=='suggestion') || !r.outputs.generate)continue;
      const review=assessReview(old,r.outputs.generate);if(!review.ready)continue;
      if(r.operation==='create'){
        const d=(await tx.query('SELECT d.approval,d.revision,r.job_id,r.proposal FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE d.id=$1 FOR UPDATE OF d',[r.target_draft_id])).rows[0];
        if(!d || !['unreviewed','returned'].includes(d.approval) || d.job_id!==r.id || stableJson(d.proposal)!==stableJson(r.outputs.generate))continue;
        await tx.query('UPDATE speaking.authoring_revisions SET review=$3::jsonb WHERE draft_id=$1 AND revision=$2',[r.target_draft_id,d.revision,JSON.stringify(review)]);
      }
      const outputs={...r.outputs,review};delete outputs.repairReview;delete outputs.machineReview;delete outputs.reviewVerification;
      await tx.query("UPDATE speaking.authoring_jobs SET status='reviewable',outputs=$2::jsonb,reason=NULL,updated_at=now() WHERE id=$1",[r.id,JSON.stringify(outputs)]);
      await audit(tx,r.created_by,r.owner_tenant_id,'authoring.review_reclassified',r.id,{reason:'optional-suggestions-do-not-block',previousIssues:old.issues,suggestionCount:review.suggestions.length});
    }
    const rows = (await tx.query("SELECT id,active_call FROM speaking.authoring_jobs WHERE status='running' AND lease_until<now() FOR UPDATE SKIP LOCKED")).rows;
    for (const r of rows) { await tx.query("UPDATE speaking.authoring_jobs SET status=$2,reason=$3,lease_until=NULL,claim_id=NULL,updated_at=now() WHERE id=$1", [r.id, r.active_call ? 'unknown' : 'interrupted', r.active_call ? '制作调用中断，结果及费用未知；不会自动重试。' : '制作已中断，已完成阶段保留。']); if (r.active_call) await tx.query("UPDATE speaking.authoring_calls SET status='unknown',finished_at=now() WHERE id=$1 AND status='running'", [r.active_call]); }
    // Canceled jobs and validation calls may have no live lease after a crash.
    // Expired requests must become unresolved, rather than hold a course forever.
    await tx.query("UPDATE speaking.authoring_calls SET status='unknown',finished_at=now() WHERE status='running' AND COALESCE(deadline_at,created_at+interval '3 minutes')<now()");
  }); }
  async function inputFor(r,connection) {
    const ctx = await scope(r.created_by, r.owner_tenant_id); requireValue(ctx.writable, 'AUTHORING_MODEL_UNAVAILABLE', '机构服务暂不可用，制作进度已保存。', 409);
    await database.transaction(tx=>assertRevisionCurrent(tx,ctx,r));
    const source = publication && r.operation === 'revise' ? await publication.sourceForEditor(r.created_by, r.owner_tenant_id, r.target_draft_id) : await materials.getSelection(r.created_by, r.owner_tenant_id, r.selection_id); requireValue(source.allowAdapt, 'SOURCE_INVALID', '材料改编权限已停止。', 409);
    const pages = r.source_snapshot.pages, selected=modelMaterialPages(pages,connection.vision),images = [];
    if (selected.imagePages.length) {
      requireValue(selected.imagePages.length <= 6, 'AUTHORING_CAPACITY', '图像超过单课容量。');
      for (const p of selected.imagePages) { const image = publication && r.operation === 'revise' ? await publication.previewAsset(r.created_by, r.owner_tenant_id, r.target_draft_id, p.previewId) : await materials.binary(r.created_by, r.owner_tenant_id, source.id, p.previewId, 'preview', source.revision, r.selection_id); images.push({ sourceId: `page-${p.number}`, bytes: image.bytes }); }
    }
    const input = workflowInput({ sources: r.source_snapshot.sources, pages: selected.pages.map(p => ({ sourceId: `page-${p.number}`, text: p.text, hasImage:p.hasImage,visualContentOmitted:p.visualContentOmitted })) }, r.requirements, r.outputs, r.stage, r.target_activity);
    requireValue(JSON.stringify(input).length <= 120000 && images.reduce((n,x) => n + x.bytes.length, 0) <= 8 * 1024 * 1024, 'AUTHORING_CAPACITY', '材料和课程超过本次制作容量，请减少选页。'); return { input, images, ctx };
  }
  async function saveStageResult(tx,r,result){
    const latest=r;
    await tx.query('INSERT INTO speaking.authoring_call_outputs(call_id,output) VALUES($1,$2::jsonb) ON CONFLICT(call_id) DO NOTHING', [r.active_call,JSON.stringify(result)]);
    if(r.requirements.reviewOnly&&r.stage==='review'){
      // The reviewer annotates the exact local revision. No generation or automatic rewrite.
      const d=(await tx.query('SELECT * FROM speaking.authoring_drafts WHERE id=$1 FOR UPDATE',[r.target_draft_id])).rows[0];
      const current=d.revision===r.base_revision&&d.selection_id===r.selection_id&&d.approval==='unreviewed';
      if(current)await tx.query('UPDATE speaking.authoring_revisions SET review=$3::jsonb WHERE draft_id=$1 AND revision=$2',[d.id,d.revision,JSON.stringify(result)]);
      await tx.query('UPDATE speaking.authoring_jobs SET outputs=$2::jsonb,status=$3,active_call=NULL,lease_until=NULL,claim_id=NULL,updated_at=now() WHERE id=$1',
        [r.id,JSON.stringify({...r.outputs,review:result}),current?'adopted':'canceled']);
      return;
    }
    const transition = advanceWorkflow(r.stage, result, latest.outputs);
    const { outputs, status, stage, reason } = transition; let target = latest.target_draft_id;
    if (r.stage === 'generate' && r.outputs.base) outputs.diff = proposalDiff(r.outputs.base, outputs.generate);
    if (['reviewable','needs_revision'].includes(status)) {
      if (r.operation === 'create') {
        target = randomUUID(); await tx.query('INSERT INTO speaking.authoring_drafts(id,owner_tenant_id,created_by,selection_id,budget_id,curriculum_id) VALUES($1,$2,$3,$4,$5,$6)', [target, r.owner_tenant_id, r.created_by, r.selection_id,r.budget_id,r.curriculum_id]);
        await tx.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) VALUES($1,1,$2,$3::jsonb,$4::jsonb)', [target, r.id, JSON.stringify(outputs.generate), JSON.stringify(outputs.review)]);
        await saveRevisionSpeech(tx,{id:target,revision:1,proposal:outputs.generate,created_by:r.created_by},speechConfig);
      }
    }
    await tx.query('UPDATE speaking.authoring_jobs SET outputs=$2::jsonb,status=$3,stage=$4,reason=$5,target_draft_id=$6,active_call=NULL,lease_until=NULL,claim_id=NULL,updated_at=now() WHERE id=$1', [r.id, JSON.stringify(outputs), status, stage, reason, target]);
  }
  async function runNext() {
    if (closed || busy) return false; busy = true;
    try { await recover();
      const r = await database.transaction(async tx => {
        const row = (await tx.query("SELECT * FROM speaking.authoring_jobs WHERE status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0]; if (!row) return null;
        const claim = randomUUID(); await tx.query("UPDATE speaking.authoring_jobs SET status='running',claim_id=$2,lease_until=now()+interval '3 minutes',updated_at=now() WHERE id=$1", [row.id, claim]); return { ...row, claim_id: claim };
      }); if (!r) return false;
      const controller = new AbortController(); controllers.set(r.id, controller); let callId, result, tokens, returnedData, deferred=false;
      try {
        if(r.batch_id){const b=(await database.query('SELECT state FROM speaking.authoring_batches WHERE id=$1',[r.batch_id])).rows[0];if(b?.state!=='active'){await database.query("UPDATE speaking.authoring_jobs SET status='canceled',reason='本批已停止，未继续制作。',claim_id=NULL,lease_until=NULL WHERE id=$1 AND claim_id=$2",[r.id,r.claim_id]);return true;}}
        requireValue((r.requirements.reviewOnly?['review']:authoringPurposes).every(p => r.config_snapshot[p]), 'AUTHORING_MODEL_UNAVAILABLE', '制作服务尚未准备好；要求已保存，请核对服务状态后继续。', 409);
        const c = await models.connection(r.config_snapshot[r.stage]),{input,images,ctx}=await inputFor(r,c);
        callId = randomUUID();
        const connection = await database.transaction(async tx => {
          const latest = (await tx.query('SELECT * FROM speaking.authoring_jobs WHERE id=$1 FOR UPDATE', [r.id])).rows[0]; requireValue(latest.status === 'running' && latest.claim_id === r.claim_id && !closed, 'AUTHORING_CANCELED', '制作已停止。');
          await assertRevisionCurrent(tx,ctx,latest);
          // Token use is accumulated across all revisions; there is no call-count cap.
          const value = await models.beginCall(tx, { id: callId, connectionId: c.id, purpose: r.stage, jobId: r.id, tenant: r.owner_tenant_id, actor: r.created_by,batchId:r.batch_id??null });
          await tx.query('UPDATE speaking.authoring_jobs SET active_call=$2 WHERE id=$1', [r.id, callId]); return value;
        });
        controller.signal.throwIfAborted();
        const returned = await models.execute(connection, r.stage, input, images, controller.signal); tokens = returned.tokens; returnedData=returned.data;
        result = validateWorkflowStage(r.stage, returned.data, r.source_snapshot.sources, r.outputs, r.target_activity,r.requirements);
        // A recovered fill must cross the exact same narrow validation boundary.
        const recoverable=r.stage==='generate'&&r.requirements.practiceMode==='fill'?returnedData:result;
        await database.query('INSERT INTO speaking.authoring_call_outputs(call_id,output) VALUES($1,$2::jsonb) ON CONFLICT(call_id) DO NOTHING',[callId,JSON.stringify(recoverable)]);
        await models.finishCall(callId, 'succeeded', tokens);
        // Recheck source permission before committing a draft, including revocation during the remote call.
        await inputFor(r,c); await models.connection(c.id);
        await database.transaction(async tx => {
          const latest = (await tx.query('SELECT * FROM speaking.authoring_jobs WHERE id=$1 FOR UPDATE', [r.id])).rows[0];
          const b=r.batch_id?(await tx.query('SELECT state FROM speaking.authoring_batches WHERE id=$1 FOR UPDATE',[r.batch_id])).rows[0]:null;
          if (latest.status !== 'running' || latest.claim_id !== r.claim_id || closed||r.batch_id&&b?.state!=='active'){await tx.query('UPDATE speaking.authoring_jobs SET outputs=$2::jsonb WHERE id=$1',[r.id,JSON.stringify({...latest.outputs,lateReturn:{stage:r.stage,callId,result:recoverable}})]);return;}
          await saveStageResult(tx,{...latest,active_call:callId},result);
        });
      } catch (e) {
        if(e.code==='AUTHORING_BATCH_BUSY'){deferred=true;await database.query("UPDATE speaking.authoring_jobs SET status='queued',active_call=NULL,claim_id=NULL,lease_until=NULL,reason='等待本批其他课程完成当前步骤。' WHERE id=$1 AND claim_id=$2",[r.id,r.claim_id]);return false;}
        if (callId) await models.finishCall(callId, e.code === 'AUTHORING_OUTPUT_INVALID' || e.code === 'AUTHORING_INVALID' || e.code === 'INVALID_COURSE' || e.code === 'SOURCE_INVALID' ? 'invalid' : 'unknown', tokens ?? e.tokens,e);
        // Keep rejected output private, never as a runnable draft. One bounded repair
        // carries the failed candidate and rule forward; transport failures never retry.
        if(r.stage==='generate' && returnedData && !result && ['AUTHORING_INVALID','INVALID_COURSE','SOURCE_INVALID'].includes(e.code)) {
          const repair = !r.outputs.failedResponse;
          const failedResponse={stage:r.stage,callId,data:returnedData,field:e.validationPath??'proposal',rule:e.message,...(e.validationIssues?{validationIssues:e.validationIssues}:{} )};
          await database.query("UPDATE speaking.authoring_jobs SET outputs=$2::jsonb,status=$3,reason=$4,lease_until=NULL,claim_id=NULL,updated_at=now() WHERE id=$1 AND status='running' AND claim_id=$5",[r.id,JSON.stringify({...r.outputs,failedResponse}),repair?'queued':'failed',repair?'正在自动修正课程内容，已完成的材料理解会继续沿用。':'自动修正后仍未形成可用课程，问题和候选已保存。',r.claim_id]);
          return true;
        }
        const waiting = ['AUTHORING_MODEL_UNAVAILABLE','AUTHORING_KEY_MISSING','AUTHORING_VISION_REQUIRED','AUTHORING_LIMIT','AUTHORING_TOKENS_UNKNOWN','MATERIAL_FORBIDDEN','MATERIAL_NOT_FOUND','MATERIAL_UNAVAILABLE','TENANT_FORBIDDEN','CONTENT_FORBIDDEN','CONTENT_NOT_FOUND','CONTENT_SOURCE_INVALID','CONTENT_UNAVAILABLE'].includes(e.code);
        const status = waiting ? 'waiting_service' : callId && !['AUTHORING_OUTPUT_INVALID','AUTHORING_INVALID','INVALID_COURSE','SOURCE_INVALID'].includes(e.code) ? 'unknown' : 'failed';
        const revisionReason=['AUTHORING_CHANGED','COURSE_UNDER_REVIEW','COURSE_PUBLISHED'].includes(e.code)?e.message:null;
        await database.query("UPDATE speaking.authoring_jobs SET status=$2,reason=$3,lease_until=NULL,claim_id=NULL,updated_at=now() WHERE id=$1 AND status='running' AND claim_id=$4", [r.id, status, revisionReason??(waiting ? (['AUTHORING_LIMIT','AUTHORING_TOKENS_UNKNOWN'].includes(e.code)?e.message:'制作暂不可用，材料和进度已保存。请核对服务状态后继续。') : status === 'unknown' ? '调用结果或保存状态未知；不会自动重试。' : '生成内容未通过结构与来源检查，已完成阶段保留。'), r.claim_id]);
      } finally { controllers.delete(r.id); }
      return !deferred;
    } finally { busy = false; }
  }
  function kick() { if (!autoRun || closed || timer || busy) return; timer = setTimeout(() => { timer = null; runningPromise = (async () => { while (!closed && await runNext()) {} })().catch(() => {}); }, 30); timer.unref(); }
  if (autoRun) { timer = setTimeout(() => { timer = null; kick(); }, 100); timer.unref(); }
  const poll = autoRun ? setInterval(kick, 5000) : null; poll?.unref();
  const previews=createCoursePreview(database,{...previewOptions,now,access:async(actor,tenant,draftId,write=false)=>{
    const ctx=await scope(actor,tenant);
    if(write)requireValue(ctx.writable,'AUTHORING_UNAVAILABLE','机构服务暂不可用。',409);
    const d=await database.transaction(tx=>draft(tx,ctx,draftId));
    if(publication)await publication.sourceForEditor(actor,tenant,draftId);else await materials.getSelection(actor,tenant,d.selection_id);
    return d;
  }});
  const preview=(...args)=>previews.run(...args);
  async function close() { closed = true; clearTimeout(timer); clearInterval(poll); for (const controller of controllers.values()) controller.abort(); await runningPromise; await previews.close(); }
  return { create, list, get, getDraft, updateBudget, cancel, resume, adopt, runNext, recover, preview, previewStatus:previews.readiness, previewMedia:previews.media, previewDrain:previews.drain, close };
}
