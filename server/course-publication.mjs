import {materialBytes} from './course-resources.mjs';
import {courseRuntimeHash,isCourseRuntimeCompatible} from './course-runtime.mjs';
import { previewVerified } from './course-preview.mjs';
import { createHash, randomUUID } from 'node:crypto';
import {materialPublicationReadiness} from './material-publication-readiness.mjs';
import { createTenantService } from './tenant-service.mjs';
import { createOralCourse } from './oral-course.mjs';
import { requireValue } from './errors.mjs';
import {within, learningAudit} from './learning-context.mjs';
import { shape, text, uuid, stableJson, validateProposal } from './authoring-contract.mjs';
import {courseDialogueIssues} from './course-dialogue-checks.mjs';
import {courseArtManifest} from './course-art-manifest.mjs';
import {courseArtPreparation} from './course-art-preparation.mjs';
import {draftSpeech,saveRevisionSpeech} from './speech-profile.mjs';
import {loadConfig} from './providers.mjs';
import {freezeDraftArtSettings} from './curriculum-art-settings.mjs';
import {readDraftReadiness} from './course-readiness.mjs';
import {courseWorkflow} from '../public/course-workflow.js';
import {createFixedSpeechCache} from './fixed-speech-cache.mjs';
import {inspectPublishedSpeech} from './published-lines.mjs';
import {courseExampleReview} from './course-example-review.mjs';

const hash = value => createHash('sha256').update(stableJson(value)).digest('hex');
export function restorePublishedActivities(snapshot) {
  requireValue(snapshot?.schemaVersion === 'published-dialogue-course-v1' && Array.isArray(snapshot.runtime?.activities), 'CONTENT_RUNTIME_CHANGED', '运行能力已变化，请先验证兼容性。', 409);
  const packages = snapshot.runtime.activities.map(a => JSON.parse(a.packageSource));
  requireValue(!courseDialogueIssues({activities:packages.map(pkg=>({package:pkg}))}).length,'CONTENT_DIALOGUE_INVALID','这份课程存在台词归属冲突，请由教师修订后再练习；历史记录保留。',409);
  requireValue(isCourseRuntimeCompatible(snapshot.runtime.hash), 'CONTENT_RUNTIME_CHANGED', '运行能力已变化，请先验证兼容性。', 409);
  return snapshot.runtime.activities.map(a => { const adapter = createOralCourse(JSON.parse(a.packageSource)); requireValue(adapter.course.version === a.engineVersion && adapter.course.id === a.courseKey, 'CONTENT_RUNTIME_CHANGED', '发布活动运行快照不完整。', 409); return { id: a.id, adapter }; });
}
// I8a4 must invoke this guard after its learner/task authorization, for both new
// assignments and continued sessions. It does not authorize a user by itself.
export async function assertPublicationUsable(tx, id, tenant, { continuation = false } = {}) {
  const p = (await tx.query('SELECT * FROM speaking.course_publications WHERE id=$1 AND (owner_tenant_id=$2 OR visibility=\'platform_shared\')', [uuid(id), uuid(tenant)])).rows[0];
  requireValue(p, 'CONTENT_NOT_FOUND', '课程版本不属于该机构。', 404);
  const m = (await tx.query('SELECT m.state,m.allow_adapt FROM speaking.materials m JOIN speaking.material_selections s ON s.material_id=m.id WHERE s.id=$1 FOR SHARE OF m', [p.selection_id])).rows[0];
  const state = (await tx.query('SELECT state FROM speaking.course_publication_state WHERE publication_id=$1 FOR SHARE', [id])).rows[0]?.state;
  requireValue(m?.allow_adapt && !['revoked','deleted'].includes(m.state) && ['active','stopped'].includes(state) && (continuation || state === 'active' && m.state === 'active'), 'CONTENT_UNAVAILABLE', '课程已停止新使用或被撤销，历史成果保留。', 409);
  restorePublishedActivities(p.snapshot);
  return p;
}
export function assertDraftEditable(draft) {
  requireValue(draft.approval !== 'pending', 'COURSE_UNDER_REVIEW', '课程正在审核，请先撤回，再提出修改。', 409);
  requireValue(draft.approval !== 'published', 'COURSE_PUBLISHED', '发布版只读，请先创建修订。', 409);
}
export async function invalidateDraftReview(tx, id) {
  await tx.query("UPDATE speaking.authoring_reviews SET state='invalidated' WHERE draft_id=$1 AND state='approved'", [id]);
}

export function createCoursePublication(database, { now = Date.now,config=loadConfig(),onPublished,speechCache,speechWorker } = {}) {
  async function access(tx, actor, tenant, write = false) {
    const service = createTenantService(within(tx), { now });
    let manager, membershipId, writable = true, canAuthor = false;
    if (tenant === null) { requireValue(await service.isPlatformAdmin(actor), 'CONTENT_FORBIDDEN', '需要平台内容权限。', 403); manager = true; canAuthor = true; }
    else {
      await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE', [uuid(tenant)]);
      const ctx = await service.getAccess(actor, tenant), roles = ctx.membership.roles; membershipId = ctx.membership.id; writable = ctx.serviceAvailable;
      manager = roles.some(r => ['org_owner','org_admin'].includes(r));
      requireValue(manager || roles.includes('teacher'), 'CONTENT_FORBIDDEN', '当前身份不能管理教学内容。', 403);
      canAuthor = manager || (await tx.query('SELECT 1 FROM speaking.content_authors WHERE tenant_id=$1 AND membership_id=$2', [tenant, membershipId])).rows.length > 0;
    }
    const permission = (await tx.query('SELECT * FROM speaking.content_workflow_permissions WHERE tenant_id IS NOT DISTINCT FROM $1::uuid AND actor_id=$2 FOR SHARE', [tenant, actor])).rows[0];
    requireValue(!write || writable, 'CONTENT_UNAVAILABLE', '机构服务暂不可用，审核记录仍已保存。', 409);
    return { actor, tenant, membershipId, manager, writable, canAuthor, canReview: permission?.can_review ?? manager, canPublish: permission?.can_publish ?? manager };
  }
  async function draft(tx, ctx, id, capability = 'read') {
    const d = (await tx.query('SELECT d.*,r.proposal,r.review,r.job_id FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE d.id=$1 AND d.owner_tenant_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE OF d', [uuid(id), ctx.tenant])).rows[0];
    requireValue(d, 'CONTENT_NOT_FOUND', '课程不存在或无权查看。', 404);
    const assigned = ctx.membershipId && (await tx.query('SELECT 1 FROM speaking.authoring_draft_editors WHERE draft_id=$1 AND membership_id=$2', [id, ctx.membershipId])).rows.length > 0;
    const canEdit = ctx.canAuthor && (ctx.manager || d.created_by === ctx.actor || assigned);
    const submitted = (await tx.query("SELECT 1 FROM speaking.authoring_reviews WHERE draft_id=$1 AND revision=$2 AND state IN ('pending','approved','returned','published') LIMIT 1", [id, d.revision])).rows.length > 0;
    requireValue(capability === 'edit' ? canEdit : canEdit || (ctx.canReview || ctx.canPublish) && submitted, 'CONTENT_NOT_FOUND', '课程不存在或无权查看。', 404);
    return { ...d, canEdit: Boolean(canEdit) };
  }
  async function source(tx, d, { publish = false, publicUse = false, allowUnavailable = false } = {}) {
    const s = (await tx.query('SELECT * FROM speaking.material_selections WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid', [d.selection_id, d.owner_tenant_id])).rows[0];
    requireValue(s, 'CONTENT_SOURCE_INVALID', '选用来源不存在或机构不一致。', 409);
    const m = (await tx.query('SELECT * FROM speaking.materials WHERE id=$1 FOR UPDATE', [s.material_id])).rows[0];
    requireValue(m && (m.owner_tenant_id === d.owner_tenant_id || m.owner_tenant_id === null && m.public_revision !== null), 'CONTENT_SOURCE_INVALID', '来源使用范围已变化。', 409);
    const r = (await tx.query('SELECT * FROM speaking.material_revisions WHERE material_id=$1 AND revision=$2', [s.material_id, s.revision])).rows[0];
    const pages = r?.pages.filter(p => s.page_numbers.includes(p.number)) ?? [];
    const previewIds = pages.filter(p=>p.previewId).map(p=>p.previewId);
    const previews = previewIds.length ? (await tx.query('SELECT id FROM speaking.material_previews WHERE material_id=$1 AND id=ANY($2::uuid[])', [m.id, previewIds])).rows : [];
    const valid = m.allow_adapt && !['revoked','deleted'].includes(m.state) && (!publish || m.state === 'active') && pages.length === s.page_numbers.length && pages.every(p => p.state === 'ready' && !p.excluded && !Object.hasOwn(p, 'candidateText')) && previews.length === previewIds.length;
    if (!allowUnavailable) requireValue(valid, 'CONTENT_SOURCE_INVALID', '引用材料已撤销、停止新使用或不完整，请先处理来源。', 409);
    if (publicUse) {
      const permission=await materialPublicationReadiness(tx,{materialId:m.id,revision:s.revision,tenant:d.owner_tenant_id,sourceValid:valid,draftId:d.id,selectionId:s.id});
      requireValue(permission.ready,'CONTENT_SCOPE_INVALID','请先确认本课引用内容可用于公共课程；无需开放整份材料。',409);
    }
    const sources = pages.map(p => ({ id: `page-${p.number}`, kind: 'material-page', materialId: m.id, revision: r.revision, page: p.number }));
    return { valid, materialId: m.id, selectionId: s.id, revision: s.revision, title: m.title, state: m.state, usageNote: m.usage_note, sources,
      pages: pages.map(p => ({ number: p.number, text: p.text ?? '', previewId: p.previewId ?? null, kind: p.kind })) };
  }
  async function check(tx, d, { publish = false, publicUse = false } = {}) {
    const selected = await source(tx, d, { publish, publicUse });
    const speech=await draftSpeech(tx,d,config);
    validateProposal(d.proposal, selected.sources);
    requireValue(d.review.ready === true && d.review.issues.length === 0, 'CONTENT_REVIEW_REQUIRED', '机器复核仍有问题，请先修订。', 409);
    const art=await courseArtManifest(tx,d),preparation=await courseArtPreparation(tx,d,{manifest:art});
    requireValue(preparation.ready,'ART_CONFIRM_REQUIRED','请先确认课程配图，或明确选择本课暂不配图，再完成正式预演。',409);
    const completed = (await tx.query("SELECT * FROM speaking.authoring_previews WHERE draft_id=$1 AND revision=$2 AND state->>'status'='completed' ORDER BY updated_at DESC", [d.id, d.revision])).rows;
    const previews = d.proposal.activities.flatMap(a => {
      const adapter = createOralCourse(a.package);
      return (adapter.availableRoles??[{id:null,nameZh:''}]).map(role=>{
        const p = completed.find(p => p.activity_id === a.id && (!role.id||p.state.learnerRoleId===role.id) && previewVerified(p,adapter,preparation.signature,speech.explicit?speech.signature:undefined));
        requireValue(p, 'CONTENT_PREVIEW_REQUIRED', `请先完成“${a.title}${role.nameZh?' · '+role.nameZh:''}”当前修订的学生体验仿真，包括全部目标和语音验证。`, 409);
        return { id: p.id, actorId: p.actor_id, activityId: p.activity_id, learnerRoleId:p.state.learnerRoleId, revision: p.revision, kind: 'student-runtime', verification:p.state.previewVerification, status: p.state.status, completedGoals: p.state.completedGoals, conversation: p.state.conversation, updatedAt: p.updated_at };
      });
    });
    return { selected, previews, art,speech, contentHash: hash({ proposal: d.proposal, selected,...(speech.explicit?{speechSignature:speech.signature}:{}), ...(Object.keys(art.activities).length?{art}:{}) }) };
  }
  async function event(tx, ctx, action, input, dId, pId, work) {
    uuid(input.requestId); const fingerprint = hash({ tenant: ctx.tenant, action, input, draftId: dId, publicationId: pId });
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`content-event:${ctx.actor}:${input.requestId}`]);
    const previous = (await tx.query('SELECT * FROM speaking.content_workflow_events WHERE actor_id=$1 AND request_id=$2', [ctx.actor, input.requestId])).rows[0];
    if (previous) { requireValue(previous.fingerprint === fingerprint, 'REQUEST_CONFLICT', '请求内容已改变，请刷新后重新提交。', 409); return previous.response; }
    const result = await work();
    await tx.query('INSERT INTO speaking.content_workflow_events(id,tenant_id,actor_id,request_id,action,fingerprint,draft_id,publication_id,details,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)', [randomUUID(), ctx.tenant, ctx.actor, input.requestId, action, fingerprint, dId, pId, JSON.stringify({ note: input.note ?? input.reason ?? null, revision: input.revision ?? null }), JSON.stringify(result)]);
    await learningAudit(tx, ctx.actor, ctx.tenant, action, dId ?? pId ?? input.membershipId ?? ctx.actor, { requestId: input.requestId, revision: input.revision ?? null }); return result;
  }
  async function confirmUse(actor,tenant,id,input){
    shape(input,['requestId','revision','selectionId','scope','confirmed']);
    requireValue(input.confirmed===true&&input.scope==='platform_shared','CONTENT_CONFIRM_REQUIRED','请明确确认本课引用内容可用于公共课程。');
    return database.transaction(async tx=>{
      const ctx=await access(tx,actor,tenant,true);
      requireValue(tenant===null&&ctx.manager,'CONTENT_FORBIDDEN','需要材料所属平台的管理权限。',403);
      const d=await draft(tx,ctx,id,'edit');
      return event(tx,ctx,'content.material_use_confirmed',input,id,null,async()=>{
        requireValue(d.revision===input.revision&&d.selection_id===input.selectionId,'CONTENT_CHANGED','课程或引用版本已变化，请重新核对。',409);
        const selected=await source(tx,d,{publish:true});
        const readiness=await materialPublicationReadiness(tx,{materialId:selected.materialId,revision:selected.revision,tenant,canManage:ctx.manager,sourceValid:selected.valid,draftId:id,selectionId:d.selection_id});
        requireValue(readiness.canConfirmCourseUse,'CONTENT_FORBIDDEN','当前材料不能由此账号确认发布用途。',403);
        await tx.query(`INSERT INTO speaking.course_material_uses(draft_id,selection_id,scope,confirmed_by) VALUES($1,$2,'platform_shared',$3) ON CONFLICT DO NOTHING`,[id,d.selection_id,actor]);
        return {confirmed:true,scope:'platform_shared',selectionId:d.selection_id};
      });
    });
  }
  async function submit(actor, tenant, id, input) {
    shape(input, ['requestId','revision','note','sourceConfirmed','teachingConfirmed']);
    requireValue(input.sourceConfirmed === true && input.teachingConfirmed === true, 'CONTENT_CONFIRM_REQUIRED', '请核对引用材料、教学适用性和仿真验证记录。'); text(input.note ?? '', 1000, true);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true), d = await draft(tx, ctx, id, 'edit');
      return event(tx, ctx, 'content.submitted', input, id, null, async () => {
        requireValue(d.revision === input.revision && ['unreviewed','returned'].includes(d.approval), 'CONTENT_CHANGED', '课程修订或审核状态已变化，请刷新。', 409);
        await freezeDraftArtSettings(tx,d);
        const checked = await check(tx, d, {publish:true,publicUse:tenant===null}), reviewId = randomUUID();
        await tx.query('INSERT INTO speaking.authoring_reviews(id,draft_id,revision,owner_tenant_id,submitted_by,content_hash,source_snapshot,previews_snapshot,state,submission_note) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,\'pending\',$9)', [reviewId, id, d.revision, tenant, actor, checked.contentHash, JSON.stringify(checked.selected), JSON.stringify(checked.previews), input.note?.trim() || '已核对引用材料与教学适用性，已查看学生体验仿真记录。']);
        await tx.query("UPDATE speaking.authoring_drafts SET approval='pending',updated_at=now() WHERE id=$1", [id]); return { reviewId, revision: d.revision, state: 'pending' };
      });
    });
  }
  async function withdraw(actor, tenant, id, input) {
    shape(input, ['requestId','revision','note']);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true), d = await draft(tx, ctx, id, 'edit');
      return event(tx, ctx, 'content.withdrawn', input, id, null, async () => {
        requireValue(d.approval === 'pending' && d.revision === input.revision, 'CONTENT_CHANGED', '审核状态已变化。', 409);
        await tx.query("UPDATE speaking.authoring_reviews SET state='withdrawn',decision_note=$2,decided_by=$3,decided_at=now() WHERE draft_id=$1 AND state='pending'", [id, text(input.note ?? '编写者撤回修改', 1000), actor]);
        await tx.query("UPDATE speaking.authoring_drafts SET approval='unreviewed',updated_at=now() WHERE id=$1", [id]); return { state: 'unreviewed' };
      });
    });
  }
  async function decide(actor, tenant, id, input) {
    shape(input, ['requestId','revision','reviewId','decision','note','confirmed']);
    requireValue(['approve','return'].includes(input.decision), 'CONTENT_INVALID', '请选择通过或退回。'); text(input.note, 1000);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true); requireValue(ctx.canReview, 'CONTENT_FORBIDDEN', '需要课程审核权限。', 403); const d = await draft(tx, ctx, id);
      return event(tx, ctx, 'content.review_decided', input, id, null, async () => {
        const r = (await tx.query('SELECT * FROM speaking.authoring_reviews WHERE id=$1 AND draft_id=$2 FOR UPDATE', [uuid(input.reviewId), id])).rows[0];
        requireValue(r?.state === 'pending' && d.approval === 'pending' && d.revision === input.revision && r.revision === d.revision, 'CONTENT_CHANGED', '待审核修订已变化。', 409);
        if (input.decision === 'approve') { requireValue(input.confirmed === true, 'CONTENT_CONFIRM_REQUIRED', '请确认材料、适用学生、帮助与反馈。'); const checked = await check(tx, d); requireValue(checked.contentHash === r.content_hash, 'CONTENT_CHANGED', '提交后的来源状态或内容已变化，请退回重新核对。', 409); }
        const state = input.decision === 'approve' ? 'approved' : 'returned';
        await tx.query('UPDATE speaking.authoring_reviews SET state=$2,decision_note=$3,decided_by=$4,decided_at=now() WHERE id=$1', [r.id, state, input.note.trim(), actor]);
        await tx.query('UPDATE speaking.authoring_drafts SET approval=$2,updated_at=now() WHERE id=$1', [id, state]); return { reviewId: r.id, state };
      });
    });
  }
  async function publish(actor, tenant, id, input) {
    shape(input, ['requestId','revision','reviewId','confirmed','visibility']);
    requireValue(input.confirmed === true && input.visibility === (tenant ? 'tenant_private' : 'platform_shared'), 'CONTENT_SCOPE_INVALID', '请确认当前允许的发布范围，机构课程不能直接转为公共课。');
    let created=false;
    const result=await database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true); requireValue(ctx.canPublish, 'CONTENT_FORBIDDEN', '需要课程发布权限。', 403); const d = await draft(tx, ctx, id);
      return event(tx, ctx, 'content.published', input, id, null, async () => {
        const old = (await tx.query('SELECT id FROM speaking.course_publications WHERE draft_id=$1 AND revision=$2', [id, input.revision])).rows[0]; if (old) return { publicationId: old.id, revision: input.revision, published: true };
        const r = (await tx.query('SELECT * FROM speaking.authoring_reviews WHERE id=$1 AND draft_id=$2 FOR UPDATE', [uuid(input.reviewId), id])).rows[0];
        requireValue(d.approval === 'approved' && d.revision === input.revision && r?.state === 'approved' && r.revision === d.revision, 'CONTENT_REVIEW_REQUIRED', '请先审核当前修订，审核与发布分别确认。', 409);
        const checked = await check(tx, d, { publish: true, publicUse: tenant === null }); requireValue(checked.contentHash === r.content_hash, 'CONTENT_CHANGED', '来源状态或内容已变化，请重新提交审核。', 409);
        const publicationId = randomUUID(), snapshot = { schemaVersion: 'published-dialogue-course-v1', proposal: d.proposal, source: checked.selected, review: { id: r.id, revision: r.revision, note: r.decision_note, decidedBy: r.decided_by, decidedAt: r.decided_at },
          art:checked.art,speech:{profile:checked.speech.profile,signature:checked.speech.signature}, previews: r.previews_snapshot, runtime: { hash: courseRuntimeHash, integration: 'activity-learning-v1', activities: d.proposal.activities.map(a => {
            const pkg = structuredClone(a.package); pkg.id = `c-${id.replaceAll('-','')}-${hash(a.id).slice(0,12)}`; pkg.sceneId = pkg.id;
            const adapter = createOralCourse(pkg); return { id: a.id, courseKey: adapter.course.id, engineVersion: adapter.course.version, packageSource: JSON.stringify(pkg) };
          }) } };
        restorePublishedActivities(snapshot);
        await tx.query('INSERT INTO speaking.course_publications(id,draft_id,revision,review_id,owner_tenant_id,selection_id,visibility,snapshot,content_hash,published_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)', [publicationId, id, d.revision, r.id, tenant, d.selection_id, input.visibility, JSON.stringify(snapshot), hash(snapshot), actor]);
        const prior = (await tx.query("UPDATE speaking.course_publication_state SET state='stopped',version=version+1,reason=$2,changed_by=$3,updated_at=now() WHERE course_id=$1 AND state='active' RETURNING publication_id", [id, `已由正式版修订 ${d.revision} 替代，转为历史下线版本。`, actor])).rows;
        await tx.query('INSERT INTO speaking.course_publication_state(publication_id,course_id) VALUES($1,$2)', [publicationId,id]);
        for (const old of prior) await learningAudit(tx, actor, tenant, 'course.publication_superseded', old.publication_id, { courseId: id, replacementPublicationId: publicationId, revision: d.revision });
        await tx.query("UPDATE speaking.authoring_drafts SET approval='published',updated_at=now() WHERE id=$1", [id]); await tx.query("UPDATE speaking.authoring_reviews SET state='published' WHERE id=$1", [r.id]);
        created=true;
        return { publicationId, revision: d.revision, published: true };
      });
    });
    // Replays must not incur more TTS charges. Start only after commit.
    if(created&&onPublished)void Promise.resolve().then(()=>onPublished(result.publicationId))
      .catch(()=>process.stderr.write('课时语音未能提前准备，练习时将按需合成。\n'));
    return result;
  }
  async function createRevision(actor, tenant, id, input) {
    shape(input, ['requestId','revision']);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true), d = await draft(tx, ctx, id, 'edit');
      return event(tx, ctx, 'content.revision_created', input, id, null, async () => {
        requireValue(d.approval === 'published' && d.revision === input.revision, 'CONTENT_CHANGED', '课程已有新草稿或尚未发布。', 409);
        await source(tx, d);
        await tx.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)', [id, d.revision + 1, d.job_id, JSON.stringify(d.proposal), JSON.stringify(d.review)]);
        await saveRevisionSpeech(tx,{...d,revision:d.revision+1},config,{previous:await draftSpeech(tx,d,config),kind:'reopen'});
        await tx.query("UPDATE speaking.authoring_drafts SET revision=revision+1,approval='unreviewed',updated_at=now() WHERE id=$1", [id]); return { draftId: id, revision: d.revision + 1, state: 'unreviewed' };
      });
    });
  }
  async function detail(actor, tenant, id) {
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant), d = await draft(tx, ctx, id), selected = await source(tx, d, { allowUnavailable: true });
      const reviews = (await tx.query('SELECT * FROM speaking.authoring_reviews WHERE draft_id=$1 ORDER BY submitted_at DESC', [id])).rows;
      const publications = (await tx.query('SELECT p.id,p.revision,p.visibility,p.published_at,s.state,s.version,s.reason FROM speaking.course_publications p JOIN speaking.course_publication_state s ON s.publication_id=p.id WHERE p.draft_id=$1 ORDER BY p.revision DESC', [id])).rows;
      const safeReviews = selected.valid ? reviews : reviews.map(({ source_snapshot,previews_snapshot,...r }) => r);
      const latestReview = safeReviews.find(r => r.revision === d.revision && ['pending','approved','published'].includes(r.state)) ?? null;
      const history = (await tx.query('SELECT action,details,created_at FROM speaking.content_workflow_events WHERE draft_id=$1 ORDER BY created_at DESC LIMIT 50', [id])).rows;
      const editorIds = ctx.manager ? (await tx.query('SELECT membership_id FROM speaking.authoring_draft_editors WHERE draft_id=$1', [id])).rows.map(r=>r.membership_id) : undefined;
      const readiness=selected.valid?(await readDraftReadiness(tx,[d],{actor})).get(id):null;
      const revisionTask=d.canEdit?(await tx.query(`SELECT status,base_revision FROM speaking.authoring_jobs WHERE target_draft_id=$1 AND operation='revise'
        AND ($2::boolean OR created_by=$3) ORDER BY created_at DESC,id DESC LIMIT 1`,[id,ctx.manager,actor])).rows[0]:null;
      return { publicationReadiness:await materialPublicationReadiness(tx,{materialId:selected.materialId,revision:selected.revision,tenant,actor,canManage:ctx.manager,sourceValid:selected.valid,draftId:id,selectionId:d.selection_id}),id: d.id, revision: d.revision, state: d.approval, proposal: selected.valid ? d.proposal : null, source: selected.valid ? selected : { title: selected.title, state: selected.state, revision: selected.revision, valid: false },
        ...(readiness?{...readiness,workflow:courseWorkflow({...d,...readiness,revisionStatus:revisionTask?.status,baseRevision:revisionTask?.base_revision})}:{}),art:readiness?.art??null,machineReview: selected.valid ? d.review : null, latestReview, reviews: safeReviews, publications, history, editorIds, capabilities: { edit: d.canEdit && ctx.writable, review: ctx.canReview && ctx.writable, publish: ctx.canPublish && ctx.writable, manage: ctx.manager }, writable: ctx.writable };
    });
  }
  async function queue(actor, tenant, {status='all',search='',offset=0}={}) {
    const states={todo:['pending','approved'],pending:['pending'],approved:['approved'],returned:['returned'],published:['published'],all:['pending','approved','returned','published']};
    requireValue(Object.hasOwn(states,status)&&typeof search==='string'&&search.length<=100&&Number.isSafeInteger(offset)&&offset>=0&&offset<=100000,'CONTENT_FILTER_INVALID','审核筛选条件无效。',400);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant); requireValue(ctx.canReview || ctx.canPublish || ctx.manager, 'CONTENT_FORBIDDEN', '需要审核或发布权限。', 403);
      const rows=(await tx.query("SELECT d.id,d.revision,d.approval,r.proposal->>'title' AS title,d.updated_at FROM speaking.authoring_drafts d JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision WHERE d.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND d.approval=ANY($2::text[]) AND strpos(lower(r.proposal->>'title'),lower($3))>0 ORDER BY d.updated_at DESC,d.id LIMIT 101 OFFSET $4", [tenant,states[status],search.trim(),offset])).rows;
      return {capabilities:ctx,items:rows.slice(0,100),hasMore:rows.length>100,offset};
    });
  }
  async function permissions(actor, tenant) {
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant); requireValue(ctx.manager && tenant, 'CONTENT_FORBIDDEN', '请由机构负责人管理内容权限。', 403);
      return (await tx.query("SELECT m.id,m.display_name AS \"displayName\",p.can_review AS \"canReview\",p.can_publish AS \"canPublish\" FROM speaking.memberships m JOIN speaking.membership_roles r ON r.tenant_id=m.tenant_id AND r.membership_id=m.id AND r.role='teacher' LEFT JOIN speaking.content_workflow_permissions p ON p.tenant_id=m.tenant_id AND p.actor_id=m.user_id WHERE m.tenant_id=$1 AND m.status='active' ORDER BY m.display_name", [tenant])).rows.map(r => ({ ...r, canReview: r.canReview ?? false, canPublish: r.canPublish ?? false }));
    });
  }
  async function setPermissions(actor, tenant, input) {
    shape(input, ['requestId','membershipId','canReview','canPublish']); requireValue(typeof input.canReview === 'boolean' && typeof input.canPublish === 'boolean', 'CONTENT_INVALID', '请确认审核与发布权限。');
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true); requireValue(ctx.manager && tenant, 'CONTENT_FORBIDDEN', '请由机构负责人管理权限。', 403);
      return event(tx, ctx, 'content.permissions_changed', input, null, null, async () => { const m = (await tx.query("SELECT m.* FROM speaking.memberships m JOIN speaking.membership_roles r ON r.tenant_id=m.tenant_id AND r.membership_id=m.id AND r.role='teacher' WHERE m.tenant_id=$1 AND m.id=$2 AND m.status='active'", [tenant, uuid(input.membershipId)])).rows[0]; requireValue(m, 'CONTENT_NOT_FOUND', '没有这个在职教师。', 404);
        await tx.query('INSERT INTO speaking.content_workflow_permissions(id,tenant_id,actor_id,membership_id,can_review,can_publish) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,actor_id) DO UPDATE SET can_review=$5,can_publish=$6', [randomUUID(), tenant, m.user_id, m.id, input.canReview, input.canPublish]); return { updated: true }; });
    });
  }
  async function editors(actor, tenant, id, input) {
    shape(input, ['requestId','revision','membershipIds']); requireValue(Array.isArray(input.membershipIds) && input.membershipIds.length <= 30 && new Set(input.membershipIds).size === input.membershipIds.length, 'CONTENT_INVALID', '协作范围无效。'); input.membershipIds.forEach(uuid);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true); requireValue(ctx.manager && tenant, 'CONTENT_FORBIDDEN', '协作范围由机构负责人分配。', 403); const d = await draft(tx, ctx, id, 'edit');
      return event(tx, ctx, 'content.editors_changed', input, id, null, async () => { requireValue(d.revision === input.revision, 'CONTENT_CHANGED', '课程修订已变化。', 409);
        for (const member of input.membershipIds) requireValue((await tx.query("SELECT 1 FROM speaking.content_authors a JOIN speaking.memberships m ON m.id=a.membership_id AND m.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND a.membership_id=$2 AND m.status='active'", [tenant, member])).rows.length, 'CONTENT_FORBIDDEN', '只能分配本机构获编课授权的在职教师。', 403);
        await tx.query('DELETE FROM speaking.authoring_draft_editors WHERE draft_id=$1', [id]); for (const member of input.membershipIds) await tx.query('INSERT INTO speaking.authoring_draft_editors(draft_id,tenant_id,membership_id) VALUES($1,$2,$3)', [id, tenant, member]); return { updated: true }; });
    });
  }
  async function publication(tx, ctx, id, manage = false) {
    const row = (await tx.query('SELECT p.*,s.state,s.version,s.reason FROM speaking.course_publications p JOIN speaking.course_publication_state s ON s.publication_id=p.id WHERE p.id=$1 AND (p.owner_tenant_id IS NOT DISTINCT FROM $2::uuid OR ($2::uuid IS NOT NULL AND p.visibility=\'platform_shared\'))', [uuid(id), ctx.tenant])).rows[0];
    requireValue(row && (!manage || row.owner_tenant_id === ctx.tenant && ctx.canPublish), 'CONTENT_NOT_FOUND', '发布版本不存在或无权管理。', 404); return row;
  }
  async function speechOffer(actor,tenant,id) {
    const {row,enabled}=await database.transaction(async tx=>{
      const ctx=await access(tx,actor,tenant),row=await publication(tx,ctx,id,true);
      requireValue(row.state!=='revoked','CONTENT_UNAVAILABLE','该课程已撤销。',409);
      const selected=await source(tx,row);
      return {row,enabled:row.state==='active'&&ctx.writable&&selected.state==='active'};
    });
    const {snapshot}=row;
    if(speechWorker)return {row,offer:await speechWorker.inspect(actor,row,enabled)};
    const cache=await inspectPublishedSpeech(id,restorePublishedActivities(snapshot),snapshot.speech,config,speechCache??createFixedSpeechCache());
    return {row,offer:{result:{cache}}};
  }
  async function inspectSpeech(actor,tenant,id) {
    const {row,offer}=await speechOffer(actor,tenant,id);
    return {...offer.result,examples:courseExampleReview(row.snapshot.proposal)};
  }
  async function refillSpeech(actor,tenant,id,input) {
    shape(input,['requestId','token','confirmed']);
    requireValue(input.confirmed===true&&typeof input.token==='string'&&/^[a-f0-9]{64}$/u.test(input.token),
      'CONTENT_CONFIRM_REQUIRED','请先检查缺少的语音并确认本次用量。');
    const {row,offer}=await speechOffer(actor,tenant,id);
    const authorize=async(tx,ctx)=>{
      const permitted=ctx.canPublish&&ctx.writable&&(await tx.query(`SELECT 1 FROM speaking.course_publications p
        JOIN speaking.course_publication_state s ON s.publication_id=p.id
        JOIN speaking.material_selections sel ON sel.id=p.selection_id
        JOIN speaking.materials m ON m.id=sel.material_id
        WHERE p.id=$1 AND p.owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND s.version=$3
          AND s.state='active' AND m.state='active' AND m.allow_adapt`,[id,tenant,row.version])).rows.length;
      requireValue(permitted,'CONTENT_UNAVAILABLE','发布状态或权限已变化，无法继续补齐语音。',409);
    };
    const guard=()=>database.transaction(async tx=>authorize(tx,await access(tx,actor,tenant,true)));
    let task;
    try{
      const response=await database.transaction(async tx=>{
        const ctx=await access(tx,actor,tenant,true);
        return event(tx,ctx,'content.speech_refill_requested',input,null,id,async()=>{
          await authorize(tx,ctx);
          requireValue(offer.reserve,'SPEECH_PLAN_CHANGED','请重新检查语音缺口和服务配置。',409);
          task=offer.reserve(input.token,guard);
          const {calls,characters,reusable}=offer.result.refill;
          return {jobId:task.jobId,calls,characters,reusable};
        });
      });
      task?.start();
      return response;
    }catch(error){task?.cancel();throw error;}
  }
  async function speechProgress(actor,tenant,id) {
    return database.transaction(async tx=>{
      // Polling must never load the publication's script or preview history.
      const ctx=await access(tx,actor,tenant);
      const row=(await tx.query(`SELECT s.state FROM speaking.course_publications p
        JOIN speaking.course_publication_state s ON s.publication_id=p.id
        WHERE p.id=$1 AND p.owner_tenant_id IS NOT DISTINCT FROM $2::uuid`,[uuid(id),tenant])).rows[0];
      requireValue(row&&ctx.canPublish,'CONTENT_NOT_FOUND','发布版本不存在或无权管理。',404);
      requireValue(row.state!=='revoked','CONTENT_UNAVAILABLE','该课程已撤销。',409);
      return {progress:speechWorker?.progress(id)??null};
    });
  }
  async function publishedList(actor, tenant) {
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant);
      const rows = (await tx.query('SELECT p.id,p.draft_id AS "draftId",p.revision,p.visibility,p.snapshot->\'proposal\'->>\'title\' AS title,p.published_at AS "publishedAt",s.state,s.version,s.reason,m.state AS "sourceState",p.revision=(SELECT max(v.revision) FROM speaking.course_publications v WHERE v.draft_id=p.draft_id) AS "isLatest" FROM speaking.course_publications p JOIN speaking.course_publication_state s ON s.publication_id=p.id JOIN speaking.material_selections ms ON ms.id=p.selection_id JOIN speaking.materials m ON m.id=ms.material_id WHERE p.owner_tenant_id IS NOT DISTINCT FROM $1::uuid OR ($1::uuid IS NOT NULL AND p.visibility=\'platform_shared\') ORDER BY p.published_at DESC LIMIT 100', [tenant])).rows;
      return { items: rows, capabilities: { publish: ctx.canPublish, manager: ctx.manager, canAuthor: ctx.canAuthor }, runtimeIntegration: 'activity-learning-v1' };
    });
  }
  async function published(actor, tenant, id) {
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant), row = await publication(tx, ctx, id);
      const d = { selection_id: row.selection_id, owner_tenant_id: row.owner_tenant_id }, selected = await source(tx, d, { allowUnavailable: true });
      const revoked = row.state === 'revoked' || !selected.valid;
      const versions = (await tx.query('SELECT p.id,p.revision,p.published_at AS "publishedAt",s.state FROM speaking.course_publications p JOIN speaking.course_publication_state s ON s.publication_id=p.id WHERE p.draft_id=$1 ORDER BY p.revision DESC', [row.draft_id])).rows;
      const isHistorical = versions[0].id !== row.id, currentPublicationId = versions.find(p => p.state === 'active')?.id ?? null;
      const editable = row.owner_tenant_id === tenant && ctx.canAuthor && (ctx.manager || (await tx.query('SELECT 1 FROM speaking.authoring_drafts d WHERE d.id=$1 AND (d.created_by=$2 OR EXISTS(SELECT 1 FROM speaking.authoring_draft_editors e WHERE e.draft_id=d.id AND e.membership_id=$3))', [row.draft_id, actor, ctx.membershipId ?? null])).rows.length > 0);
      return { id: row.id, draftId: row.draft_id, revision: row.revision, visibility: row.visibility, title: row.snapshot.proposal.title, publishedAt: row.published_at, state: revoked ? 'revoked' : row.state, version: row.version,
        art:revoked?null:row.snapshot.art??null,reason: row.reason, sourceState: selected.state, proposal: revoked ? null : row.snapshot.proposal, source: revoked ? null : row.snapshot.source, assignable: !revoked && row.state === 'active' && selected.state === 'active', runtimeIntegration: 'activity-learning-v1',
        isHistorical, currentPublicationId, latestPublicationId: versions[0].id, history: versions.slice(1),
        canRestore: !isHistorical && row.state === 'stopped' && selected.valid && selected.state === 'active' && ctx.canPublish && ctx.writable && row.owner_tenant_id === tenant,
        canManage: ctx.canPublish && ctx.writable && row.owner_tenant_id === tenant, canCreateRevision: editable && ctx.writable && selected.valid };
    });
  }
  async function changeState(actor, tenant, id, input) {
    shape(input, ['requestId','version','action','reason','confirmed']); requireValue(input.confirmed === true && ['stop','revoke','restore'].includes(input.action), 'CONTENT_CONFIRM_REQUIRED', '请确认发布版操作及其影响。'); text(input.reason, 1000);
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant, true), row = await publication(tx, ctx, id, true);
      // Use the same course lock as publish/createRevision, including platform courses.
      await tx.query('SELECT id FROM speaking.authoring_drafts WHERE id=$1 FOR UPDATE', [row.draft_id]);
      await source(tx, { selection_id: row.selection_id, owner_tenant_id: row.owner_tenant_id }, { publish: input.action === 'restore', allowUnavailable: input.action !== 'restore' });
      return event(tx, ctx, 'content.publication_state_changed', input, null, id, async () => {
        const current = (await tx.query('SELECT * FROM speaking.course_publication_state WHERE publication_id=$1 FOR UPDATE', [id])).rows[0];
        requireValue(current.version === input.version, 'CONTENT_CHANGED', '发布版状态已变化，请刷新。', 409);
        requireValue(current.state !== 'revoked', 'CONTENT_REVOKED', '强制撤销版本保留为历史，请创建经审核的新修订。', 409);
        const latest = (await tx.query('SELECT id FROM speaking.course_publications WHERE draft_id=$1 ORDER BY revision DESC LIMIT 1', [row.draft_id])).rows[0];
        requireValue(input.action === 'revoke' || latest.id === id, 'CONTENT_HISTORICAL_VERSION', '这是已下线的历史正式版，不能直接重新上线；请从当前工作稿修改并重新审核发布。', 409);
        requireValue(input.action !== 'restore' || current.state === 'stopped', 'CONTENT_CHANGED', '只有停止新使用的版本可以恢复。', 409);
        const state = { stop:'stopped',revoke:'revoked',restore:'active' }[input.action];
        await tx.query('UPDATE speaking.course_publication_state SET state=$2,version=version+1,reason=$3,changed_by=$4,updated_at=now() WHERE publication_id=$1', [id, state, input.reason.trim(), actor]); return { state, version: current.version + 1 };
      });
    });
  }
  async function previewAsset(actor, tenant, id, previewId, isPublished = false) {
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant); let d;
      if (isPublished) { const p = await publication(tx, ctx, id); requireValue(p.state !== 'revoked', 'CONTENT_SOURCE_INVALID', '发布版已撤销。', 409); d = { selection_id: p.selection_id, owner_tenant_id: p.owner_tenant_id }; }
      else d = await draft(tx, ctx, id);
      const selected = await source(tx, d); requireValue(selected.pages.some(p => p.previewId === previewId), 'CONTENT_NOT_FOUND', '没有这个引用预览。', 404);
      const item = (await tx.query('SELECT * FROM speaking.material_previews WHERE id=$1 AND material_id=$2', [uuid(previewId), selected.materialId])).rows[0]; requireValue(item, 'CONTENT_NOT_FOUND', '引用预览不存在。', 404); return { bytes: await materialBytes(tx,item), mimeType: 'image/png' };
    });
  }
  async function sourceForEditor(actor, tenant, id) {
    return database.transaction(async tx => { const ctx = await access(tx, actor, tenant), d = await draft(tx, ctx, id, 'edit'), selected = await source(tx, d);
      return { ...selected, pages: selected.pages.map(p=>({...p,state:'ready',excluded:false})), id: selected.materialId, selectionId: d.selection_id, allowAdapt: true, selectedPages: selected.pages.map(p=>p.number) };
    });
  }
  async function artAccess(tx,actor,tenant,id,write=false){
    const ctx=await access(tx,actor,tenant,write),d=await draft(tx,ctx,id,write?'edit':'read');
    await source(tx,d);if(write)assertDraftEditable(d);return{...d,canEdit:d.canEdit&&ctx.writable,artManager:ctx.manager};
  }
  return { artAccess,access: (actor,tenant) => database.transaction(tx => access(tx,actor,tenant)), confirmUse, submit, withdraw, decide, publish, createRevision, detail, queue, permissions, setPermissions, editors, publishedList, published, inspectSpeech, refillSpeech, speechProgress, changeState, previewAsset, sourceForEditor };
}
