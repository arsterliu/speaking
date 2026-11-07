import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { requireValue, fault } from './errors.mjs';
import { authoringPurposes, shape, text, uuid,validateReview } from './authoring-contract.mjs';
import { callAuthoringModel } from './authoring-provider.mjs';
import { loadConfig } from './providers.mjs';
import { createTokenBudget, tokenBudget, tokenTotal, validTokenLimit } from './authoring-token-budget.mjs';
import {recordCallDiagnostic,readCallDiagnostic} from './authoring-call-diagnostics.mjs';
import {createWorkflowValidation} from './authoring-workflow-validation.mjs';
import {generateCodexArt} from './course-art-codex.mjs';
import {compressCourseArt} from './course-art-files.mjs';
import {authoringTimeoutMs,authoringTimeoutSeconds,unknownUsageReservation} from './authoring-request-policy.mjs';

const safe = r => ({ id: r.id, name: r.name, protocol: r.protocol, capability:r.capability??'text', baseURL: r.base_url, model: r.model, vision: r.vision,timeoutSeconds:r.timeout_seconds, revoked: r.revoked, previousId:r.previous_id??null, credentialSource: r.credential.kind, credentialConfigured: true, createdAt: r.created_at });
const safePolicy = r => ({image_model_required:r.image_model_required,enabled:r.enabled,version:r.version,default_token_budget:r.default_token_budget,batch_max_courses:r.batch_max_courses,batch_concurrency:r.batch_concurrency});
export function createAuthoringModels(database, { secret, env = process.env, invoke = callAuthoringModel, generateImage=generateCodexArt, now = Date.now } = {}) {
  const imageRuns=new Map(),imageControls=new Map();
  const cipherKey = secret ? createHash('sha256').update(`authoring-credential-v1:${secret}`).digest() : null;
  const access = async actor => requireValue(await createTenantService(database).isPlatformAdmin(actor), 'AUTHORING_FORBIDDEN', '需要平台模型管理权限。', 403);
  const workflow = createWorkflowValidation(database,{beginCall,execute,finishCall,connection,snapshot},access);
  const purpose = value => { requireValue(authoringPurposes.includes(value), 'AUTHORING_INVALID', '请选择有效的课程制作环节。'); return value; };
  function credential(key, envRef) {
    if (envRef) { requireValue(['SPEAKING_TEXT_API_KEY','DASHSCOPE_API_KEY','SPEAKING_AUTHORING_API_KEY'].includes(envRef) && env[envRef], 'AUTHORING_KEY_MISSING', '服务器没有这个可用密钥引用。'); return { kind: 'environment', ref: envRef, digest: createHash('sha256').update(env[envRef]).digest('hex') }; }
    requireValue(cipherKey && typeof key === 'string' && key.length >= 8 && key.length <= 2048 && !/[\r\n]/u.test(key), 'AUTHORING_KEY_MISSING', '请填写有效密钥，并配置账号服务加密密钥。');
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', cipherKey, iv), encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
    return { kind: 'encrypted', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') };
  }
  function resolveKey(c) {
    if(c.kind==='codex')return null;
    if (c.kind === 'environment') { const key = env[c.ref]; requireValue(key && createHash('sha256').update(key).digest('hex') === c.digest, 'AUTHORING_KEY_MISSING', '引用的密钥已变化，须重新添加模型服务并完成测试。', 409); return key; }
    try { const decipher = createDecipheriv('aes-256-gcm', cipherKey, Buffer.from(c.iv, 'base64')); decipher.setAuthTag(Buffer.from(c.tag, 'base64')); return Buffer.concat([decipher.update(Buffer.from(c.data, 'base64')), decipher.final()]).toString(); }
    catch { throw fault('AUTHORING_KEY_MISSING', '课程制作模型服务暂不可用，请核对模型服务设置。', 409); }
  }
  async function connection(id,tx=database) { const r = (await tx.query('SELECT * FROM speaking.authoring_connections WHERE id=$1', [uuid(id)])).rows[0]; requireValue(r && !r.revoked, 'AUTHORING_MODEL_UNAVAILABLE', '制作服务配置已停用，草稿仍已保存。', 409); resolveKey(r.credential); return r; }
  async function list(actor) {
    await access(actor); const rows = (await database.query('SELECT * FROM speaking.authoring_connections ORDER BY created_at DESC')).rows;
    const validations = (await database.query('SELECT connection_id,purpose,passed,created_at FROM speaking.authoring_validations')).rows;
    const bindings = (await database.query('SELECT purpose,connection_id,activated_at FROM speaking.authoring_bindings')).rows;
    const policy = (await database.query('SELECT * FROM speaking.authoring_policy WHERE id=1')).rows[0];
    const workflows=(await database.query('SELECT DISTINCT ON (connection_id) id,connection_id,status FROM speaking.authoring_workflow_tests WHERE created_by=$1 ORDER BY connection_id,created_at DESC',[actor])).rows;
    await database.query("UPDATE speaking.authoring_image_tests SET status='unknown',finished_at=now() WHERE status='running' AND lease_until<now()");
    const imageTests=(await database.query('SELECT DISTINCT ON (connection_id) id,connection_id,status FROM speaking.authoring_image_tests WHERE created_by=$1 ORDER BY connection_id,created_at DESC,id DESC',[actor])).rows;
    const current = loadConfig(env);
    return { connections: rows.map(r => ({ ...safe(r), imageTest:imageTests.find(w=>w.connection_id===r.id)??null, replacedBy:rows.find(next=>next.previous_id===r.id)?.id??null, workflowTest:workflows.find(w=>w.connection_id===r.id)??null, validations: validations.filter(v => v.connection_id === r.id) })), bindings, policy:safePolicy(policy),
      environment: { configured: Boolean(current.textKey), keyRefs: ['SPEAKING_TEXT_API_KEY','DASHSCOPE_API_KEY','SPEAKING_AUTHORING_API_KEY'].filter(ref => Boolean(env[ref])), protocol: current.textProtocol === 'anthropic' ? 'anthropic' : 'openai-compatible', baseURL: current.textBaseUrl, model: current.textModel },
      studentDialogue: { model: current.textModel, source: 'environment', editable: false } };
  }
  function settings(input){
    requireValue(['text','image'].includes(input.capability??'text'),'AUTHORING_INVALID','请选择服务用途。');
    if(input.protocol==='codex'){
      text(input.name,80);text(input.model,120);
      requireValue(!input.apiKey&&!input.envRef&&!input.keepCredential&&typeof input.vision==='boolean'&&(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u).test(input.model),'AUTHORING_INVALID','Codex 使用本机登录，无需接口地址或密钥；请填写有效模型名。');
      requireValue((input.capability??'text')!=='image'||input.model==='image_gen'&&!input.vision,'AUTHORING_INVALID','图片服务使用内置 image_gen。');
      return new URL('http://localhost');
    }
    requireValue((input.capability??'text')==='text','AUTHORING_INVALID','当前图片生成支持 Codex 客户端。');
    text(input.name, 80); text(input.model, 120); text(input.baseURL, 500);
    const url = new URL(input.baseURL); requireValue(!url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)), 'AUTHORING_INVALID', '接口地址须为 HTTPS 或本机 HTTP，且不能包含凭据或查询参数。');
    requireValue(authoringPurposes.length && ['openai-compatible','anthropic'].includes(input.protocol) && typeof input.vision === 'boolean' && !(input.apiKey && input.envRef), 'AUTHORING_INVALID', '模型服务配置无效。');
    return url;
  }
  async function save(actor, input) {
    await access(actor); shape(input, ['name','protocol','baseURL','model','vision','apiKey','envRef','capability']);const url=settings(input);
    const id = randomUUID(); await database.query('INSERT INTO speaking.authoring_connections(id,name,protocol,base_url,model,vision,credential,created_by,capability) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)', [id, input.name.trim(), input.protocol, url.href.replace(/\/$/u, ''), input.model.trim(), input.vision, JSON.stringify(input.protocol==='codex'?{kind:'codex'}:credential(input.apiKey, input.envRef)), actor,input.capability??'text']);
    return safe(await connection(id));
  }
  async function edit(actor,id,input){
    await access(actor);uuid(id);shape(input,['name','protocol','baseURL','model','vision','apiKey','envRef','keepCredential','capability']);const url=settings(input);
    requireValue(input.keepCredential===undefined||typeof input.keepCredential==='boolean','AUTHORING_INVALID','请选择密钥处理方式。');
    requireValue(!input.keepCredential||(!input.apiKey&&!input.envRef),'AUTHORING_INVALID','保留密钥与更换密钥不能同时选择。');
    return database.transaction(async tx=>{
      const old=(await tx.query('SELECT * FROM speaking.authoring_connections WHERE id=$1 FOR UPDATE',[id])).rows[0];
      requireValue(old,'AUTHORING_MODEL_UNAVAILABLE','模型服务不存在。',404);
      requireValue(!input.keepCredential||old.protocol!=='codex','AUTHORING_KEY_REQUIRED','切换到网关服务需要指定密钥。',409);
      requireValue(!(await tx.query('SELECT 1 FROM speaking.authoring_connections WHERE previous_id=$1',[id])).rows.length,'AUTHORING_CHANGED','配置已被修改，请重新打开最新配置。',409);
      requireValue(!input.keepCredential||url.origin===new URL(old.base_url).origin,'AUTHORING_KEY_REQUIRED','接口地址所属服务已改变，请重新填写密钥或明确选择服务器密钥引用。',409);
      const secret=input.protocol==='codex'?{kind:'codex'}:input.keepCredential?old.credential:credential(input.apiKey,input.envRef);resolveKey(secret);
      const next=randomUUID();await tx.query('INSERT INTO speaking.authoring_connections(id,name,protocol,base_url,model,vision,credential,created_by,previous_id,capability,timeout_seconds) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11)',[next,input.name.trim(),input.protocol,url.href.replace(/\/$/u,''),input.model.trim(),input.vision,JSON.stringify(secret),actor,id,input.capability??'text',old.timeout_seconds]);
      await tx.query('INSERT INTO speaking.audit_events(id,actor_id,action,target_id,details) VALUES($1,$2,$3,$4,$5::jsonb)',[randomUUID(),actor,'authoring.model_edited',next,JSON.stringify({previousId:id})]);
      return safe((await tx.query('SELECT * FROM speaking.authoring_connections WHERE id=$1',[next])).rows[0]);
    });
  }
  async function updatePolicy(actor, input) {
    await access(actor); shape(input, ['version','enabled','defaultTokenBudget','batchMaxCourses','batchConcurrency']);
    requireValue(typeof input.enabled === 'boolean', 'AUTHORING_INVALID', '请选择是否开放课程制作。');
    validTokenLimit(input.defaultTokenBudget);
    for(const [key,max] of [['batchMaxCourses',20],['batchConcurrency',4]]) if(input[key]!==undefined) requireValue(Number.isInteger(input[key])&&input[key]>=1&&input[key]<=max,'AUTHORING_INVALID','批次运行设置无效。');
    const r = await database.query('UPDATE speaking.authoring_policy SET enabled=$2,default_token_budget=$3,batch_max_courses=coalesce($4,batch_max_courses),batch_concurrency=coalesce($5,batch_concurrency),version=version+1 WHERE id=1 AND version=$1 RETURNING *', [input.version,input.enabled,input.defaultTokenBudget,input.batchMaxCourses??null,input.batchConcurrency??null]);
    requireValue(r.rows.length, 'AUTHORING_CHANGED', '预算设置已变化，请刷新后保存。', 409); return safePolicy(r.rows[0]);
  }
  async function snapshot() { const result = {}; for (const r of (await database.query("SELECT purpose,connection_id FROM speaking.authoring_bindings WHERE purpose<>'image'")).rows) result[r.purpose] = r.connection_id; return result; }
  async function beginCall(tx, { id, connectionId, purpose: use, jobId = null, tenant = null, actor, validation = false, validationBudgetId=null, planJobId=null,batchId=null }) {
    // Lock order: job/group, policy, connection, budget. One in-flight request
    // per stable course budget prevents revisions racing past a token boundary.
    let group;
    if(planJobId){group=(await tx.query('SELECT limits,status FROM speaking.authoring_plan_jobs WHERE id=$1 FOR UPDATE',[planJobId])).rows[0];requireValue(group?.status==='running','AUTHORING_CANCELED','拆课已停止。',409);}
    if(batchId){group=(await tx.query('SELECT limits,state,owner_tenant_id FROM speaking.authoring_batches WHERE id=$1 FOR UPDATE',[batchId])).rows[0];requireValue(group?.state==='active'&&group.owner_tenant_id===tenant,'AUTHORING_CANCELED','本批制作已停止。',409);}
    // The same lock protects quotas and revocation versus call reservation.
    const p = (await tx.query('SELECT * FROM speaking.authoring_policy WHERE id=1 FOR UPDATE')).rows[0];
    const c = (await tx.query('SELECT * FROM speaking.authoring_connections WHERE id=$1 FOR UPDATE', [uuid(connectionId)])).rows[0];
    requireValue(c && !c.revoked, 'AUTHORING_MODEL_UNAVAILABLE', '制作服务已停用。', 409); resolveKey(c.credential);
    requireValue(c.capability==='text'&&authoringPurposes.includes(use),'AUTHORING_CAPABILITY','该服务不支持文字制作。');
    requireValue(validation || p.enabled, 'AUTHORING_MODEL_UNAVAILABLE', '课程制作暂未开放，要求已保存。', 409);
    if (!validation) requireValue((await tx.query('SELECT 1 FROM speaking.authoring_validations WHERE connection_id=$1 AND purpose=$2 AND passed=true', [c.id, use])).rows.length, 'AUTHORING_MODEL_UNAVAILABLE', '该模型尚未通过此环节的样本测试。', 409);
    const budgetId = validation ? validationBudgetId??await createTokenBudget(tx,{actor,tenant,kind:'test'}) : jobId
      ? (await tx.query('SELECT budget_id FROM speaking.authoring_jobs WHERE id=$1',[jobId])).rows[0]?.budget_id
      : (await tx.query('SELECT p.budget_id FROM speaking.authoring_plan_jobs j JOIN speaking.authoring_plans p ON p.id=j.plan_id WHERE j.id=$1',[planJobId])).rows[0]?.budget_id;
    requireValue(budgetId, 'AUTHORING_INVALID', '未找到本次制作的 token 预算。');
    await tx.query('SELECT id FROM speaking.authoring_token_budgets WHERE id=$1 FOR UPDATE',[budgetId]);
    const budget = await tokenBudget(tx,budgetId);
    requireValue(!budget.running, 'AUTHORING_BATCH_BUSY', '本课已有请求正在处理，稍后自动排队。', 409);
    requireValue(budget.charged < budget.limit, 'AUTHORING_LIMIT', '本课制作预算已用完（含未返回用量的预留），进度已保存。调整预算后可继续。', 409);
    if(batchId){const totals=(await tx.query("SELECT count(*)::int AS running FROM speaking.authoring_calls WHERE batch_id=$1 AND status='running'",[batchId])).rows[0];requireValue(totals.running<group.limits.concurrency,'AUTHORING_BATCH_BUSY','本批其他课程正在处理，稍后自动排队。',409);}
    await tx.query('INSERT INTO speaking.authoring_calls(id,connection_id,purpose,job_id,tenant_id,actor_id,status,plan_job_id,batch_id,budget_id,deadline_at,reserved_tokens) VALUES($1,$2,$3,$4,$5,$6,\'running\',$7,$8,$9,now()+$10*interval \'1 millisecond\',$11)', [id,c.id,use,jobId,tenant,actor,planJobId,batchId,budgetId,authoringTimeoutMs(c)+60000,unknownUsageReservation(use,budget.remaining)]);
    if(jobId)await tx.query('UPDATE speaking.authoring_jobs SET lease_until=(SELECT deadline_at FROM speaking.authoring_calls WHERE id=$2) WHERE id=$1',[jobId,id]);
    if(planJobId)await tx.query('UPDATE speaking.authoring_plan_jobs SET lease_until=(SELECT deadline_at FROM speaking.authoring_calls WHERE id=$2) WHERE id=$1',[planJobId,id]);
    return c;
  }
  async function execute(c, use, input, images, signal,{validation=false,visionProbe=false}={}) { requireValue(c.capability==='text','AUTHORING_CAPABILITY','请选择文字制作服务。');const deadline=AbortSignal.timeout(authoringTimeoutMs(c));return invoke({ connection: c, key: resolveKey(c.credential), purpose: use, input, images, signal:signal?AbortSignal.any([signal,deadline]):deadline,validation,visionProbe,executable:env.SPEAKING_CODEX_EXECUTABLE }); }
  async function setTimeoutSeconds(actor,id,input){
    await access(actor);shape(input,['timeoutSeconds']);requireValue(Number.isInteger(input.timeoutSeconds),'AUTHORING_INVALID','请填写等待上限秒数。');const value=authoringTimeoutSeconds(input.timeoutSeconds);
    return database.transaction(async tx=>{const c=await connection(id,tx);requireValue(c.capability==='text','AUTHORING_INVALID','图片生成使用独立的等待设置。');
      await tx.query('UPDATE speaking.authoring_connections SET timeout_seconds=$2 WHERE id=$1',[id,value]);
      await tx.query('INSERT INTO speaking.audit_events(id,actor_id,action,target_id,details) VALUES($1,$2,$3,$4,$5::jsonb)',[randomUUID(),actor,'authoring.timeout_updated',id,JSON.stringify({previous:c.timeout_seconds,timeoutSeconds:value})]);return{timeoutSeconds:value};});
  }
  async function finishCall(id,status,tokens,error){return database.transaction(async tx=>{
    await tx.query('UPDATE speaking.authoring_calls SET status=$2,tokens=$3::jsonb,token_total=$4,token_source=CASE WHEN $4::bigint IS NULL THEN NULL ELSE \'provider\' END,finished_at=now() WHERE id=$1 AND status IN (\'running\',\'unknown\') AND token_source IS NULL',[id,status,JSON.stringify(tokens??null),tokenTotal(tokens)]);
    if(error)await recordCallDiagnostic(tx,id,error);
  });}
  async function reconcile(actor,id,input) {
    await access(actor); shape(input,['input','output','note']); text(input.note,1000);
    const total=tokenTotal(input); requireValue(total!==null,'AUTHORING_INVALID','请填写核实后的输入和输出 token 整数。');
    return database.transaction(async tx=>{
      const c=(await tx.query('SELECT * FROM speaking.authoring_calls WHERE id=$1 FOR UPDATE',[uuid(id)])).rows[0];
      requireValue(c&&c.status!=='running'&&c.token_total===null,'AUTHORING_CHANGED','该调用正在处理或用量已确认，请刷新。',409);
      await tx.query("UPDATE speaking.authoring_calls SET tokens=$2::jsonb,token_total=$3,token_source='reconciled' WHERE id=$1",[id,JSON.stringify({input:input.input,output:input.output}),total]);
      await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[randomUUID(),actor,c.tenant_id,'authoring.tokens_reconciled',id,JSON.stringify({...input,total})]);
      return {reconciled:true};
    });
  }
  async function validate(actor, id, use, { confirmed, requestId }, sample, validator) {
    await access(actor); purpose(use); requireValue(confirmed === true, 'AUTHORING_CONFIRM_REQUIRED', '验证可能产生供应商费用，请确认本次调用。');
    const callId = uuid(requestId), reserved = await database.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`authoring-validation:${callId}`]);
      const old = (await tx.query('SELECT * FROM speaking.authoring_calls WHERE id=$1', [callId])).rows[0];
      if (old) {
        requireValue(old.job_id === null && old.connection_id === id && old.purpose === use && old.actor_id === actor, 'REQUEST_CONFLICT', '验证请求内容已改变。', 409);
        const warning=(await tx.query("SELECT details FROM speaking.audit_events WHERE action='authoring.call_warning' AND target_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[callId])).rows[0]?.details;
        return { repeated: { passed: old.status === 'running' ? null : old.status === 'succeeded', status: old.status, callId, actualCny: null,diagnostic:await readCallDiagnostic(tx,callId),warnings:warning?.warnings??[] } };
      }
      return { connection: await beginCall(tx, { id: callId, connectionId: id, purpose: use, actor, validation: true }) };
    });
    if (reserved.repeated) return reserved.repeated;
    const c = reserved.connection;
    let passed = false, tokens, status = 'unknown',failure,diagnostic=null,warnings=[],reviewIssues=null;
    try { const r = await execute(c, use, sample.input, sample.images ?? [], undefined,{validation:true,visionProbe:sample.visionProbe===true}); tokens = r.tokens; const checked=validator(r.data);if(checked?.hasQuestions===true)warnings=['模型对样本提出了澄清问题。接入测试已通过；实际课程制作仍会等待补充，不自动忽略问题。'];passed = true; status = 'succeeded'; }
    catch (e) { tokens ??= e.tokens; status = e.code === 'AUTHORING_OUTCOME_UNKNOWN' ? 'unknown' : 'invalid';failure=e;
      // Only bounded, schema-checked feedback about our own fixed sample is
      // retained. Never store provider bodies, summaries or institution content.
      if(use==='review'&&sample.kind==='platform-self-authored-v2'&&e.code==='AUTHORING_VALIDATION_REVIEW'){
        try{const issues=validateReview({ready:false,issues:e.validationReviewIssues,summary:'平台自编样本复核意见'}).issues,key=resolveKey(c.credential);
          reviewIssues=issues.map(issue=>(key?issue.replaceAll(key,'[已隐藏]'):issue).replace(/\bBearer\s+\S+/giu,'Bearer [已隐藏]').replace(/\bsk-[A-Za-z0-9_-]{8,}/gu,'[已隐藏]').slice(0,500));
        }catch{/* Invalid feedback or a changed credential is not persisted. */}
      }
    }
    await database.transaction(async tx => {
      await tx.query('UPDATE speaking.authoring_calls SET status=$2,tokens=$3::jsonb,token_total=$4,token_source=CASE WHEN $4::bigint IS NULL THEN NULL ELSE \'provider\' END,finished_at=now() WHERE id=$1', [callId,status,JSON.stringify(tokens??null),tokenTotal(tokens)]);
      await tx.query('INSERT INTO speaking.authoring_validations(connection_id,purpose,call_id,passed) VALUES($1,$2,$3,$4) ON CONFLICT(connection_id,purpose) DO UPDATE SET call_id=$3,passed=$4,created_at=now()', [id, use, callId, passed]);
      if(failure)diagnostic=await recordCallDiagnostic(tx,callId,failure);
      if(reviewIssues!==null)await tx.query('INSERT INTO speaking.audit_events(id,actor_id,action,target_id,details) VALUES($1,$2,$3,$4,$5::jsonb)',[randomUUID(),actor,'authoring.sample_review_failed',callId,JSON.stringify({sampleVersion:sample.kind,issues:reviewIssues})]);
      if(warnings.length)await tx.query('INSERT INTO speaking.audit_events(id,actor_id,action,target_id,details) VALUES($1,$2,$3,$4,$5::jsonb)',[randomUUID(),actor,'authoring.call_warning',callId,JSON.stringify({warnings})]);
    }); return { passed, status, callId, actualCny: null,diagnostic,warnings };
  }
  async function activate(actor, id, use) {
    await access(actor); if(use!=='image')purpose(use);
    await database.transaction(async tx => { if(use==='image')await tx.query('SELECT id FROM speaking.authoring_policy WHERE id=1 FOR UPDATE');const c = (await tx.query('SELECT * FROM speaking.authoring_connections WHERE id=$1 FOR UPDATE', [uuid(id)])).rows[0]; requireValue(c && !c.revoked, 'AUTHORING_MODEL_UNAVAILABLE', '模型服务已停用。'); resolveKey(c.credential);
      requireValue(c.capability===(use==='image'?'image':'text'),'AUTHORING_CAPABILITY','服务用途与环节不匹配。');
      const passed=use==='image'?(await tx.query("SELECT status FROM speaking.authoring_image_tests WHERE connection_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[id])).rows[0]?.status==='passed':(await tx.query('SELECT 1 FROM speaking.authoring_validations WHERE connection_id=$1 AND purpose=$2 AND passed=true', [id, use])).rows.length;
      requireValue(passed, 'AUTHORING_VALIDATION_REQUIRED', '先通过此环节的模型测试，再启用。', 409);
      if(use==='image')await tx.query('UPDATE speaking.authoring_policy SET image_model_required=true WHERE id=1');
      await tx.query('INSERT INTO speaking.authoring_bindings(purpose,connection_id,activated_by) VALUES($1,$2,$3) ON CONFLICT(purpose) DO UPDATE SET connection_id=$2,activated_by=$3,activated_at=now()', [use, id, actor]); }); return { activated: true };
  }
  async function revoke(actor, id) { await access(actor); await database.transaction(async tx => {
    await tx.query('SELECT id FROM speaking.authoring_policy WHERE id=1 FOR UPDATE');
    const versions=(await tx.query(`WITH RECURSIVE versions AS (
      SELECT id,previous_id FROM speaking.authoring_connections WHERE id=$1
      UNION ALL SELECT c.id,c.previous_id FROM speaking.authoring_connections c JOIN versions v ON c.id=v.previous_id
    ) UPDATE speaking.authoring_connections SET revoked=true WHERE id IN (SELECT id FROM versions) RETURNING id`,[uuid(id)])).rows.map(c=>c.id);
    await tx.query('DELETE FROM speaking.authoring_bindings WHERE connection_id=ANY($1::uuid[])',[versions]);
  }); return { revoked: true }; }
  async function imageConnection(tx=database) {
    const binding=(await tx.query("SELECT connection_id FROM speaking.authoring_bindings WHERE purpose='image'")).rows[0];
    if(!binding){const policy=(await tx.query('SELECT image_model_required FROM speaking.authoring_policy WHERE id=1')).rows[0];requireValue(!policy.image_model_required,'AUTHORING_MODEL_UNAVAILABLE','请先在模型服务中启用图片生成服务。',409);return null;}
    const c=await connection(binding.connection_id,tx);requireValue(c.capability==='image','AUTHORING_CAPABILITY','请选择图片生成服务。');return c;
  }
  async function imageBytes(id,slot,{signal}={}) {
    const c=await connection(id);requireValue(c.protocol==='codex'&&c.capability==='image','AUTHORING_CAPABILITY','该服务不支持图片生成。');
    return generateImage(slot,{signal,executable:env.SPEAKING_CODEX_EXECUTABLE});
  }
  async function imageTestStatus(actor,id){
    await access(actor);uuid(id);
    await database.query("UPDATE speaking.authoring_image_tests SET status='unknown',finished_at=now() WHERE id=$1 AND status='running' AND lease_until<now()",[id]);
    const r=(await database.query('SELECT id,status FROM speaking.authoring_image_tests WHERE id=$1 AND created_by=$2',[id,actor])).rows[0];requireValue(r,'AUTHORING_NOT_FOUND','没有这次图片测试。',404);return {...r,passed:r.status==='running'?null:r.status==='passed'};
  }
  async function validateImage(actor,id,input){
    await access(actor);shape(input,['confirmed','requestId']);uuid(id);uuid(input.requestId);requireValue(input.confirmed===true,'AUTHORING_CONFIRM_REQUIRED','图片测试将使用 Codex 额度，请确认。');
    const created=await database.transaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`image-test:${input.requestId}`]);
      const old=(await tx.query('SELECT * FROM speaking.authoring_image_tests WHERE id=$1',[input.requestId])).rows[0];
      if(old){requireValue(old.created_by===actor&&old.connection_id===id,'REQUEST_CONFLICT','测试请求内容已改变。',409);return false;}
      await tx.query('SELECT id FROM speaking.authoring_connections WHERE id=$1 FOR UPDATE',[id]);
      const c=await connection(id,tx);requireValue(c.capability==='image','AUTHORING_CAPABILITY','请选择图片服务。');
      requireValue(!(await tx.query("SELECT 1 FROM speaking.authoring_image_tests WHERE connection_id=$1 AND status='running' AND lease_until>now()",[id])).rows.length,'AUTHORING_BATCH_BUSY','该图片服务已有测试进行中。',409);
      await tx.query("INSERT INTO speaking.authoring_image_tests(id,connection_id,created_by,status) VALUES($1,$2,$3,'running')",[input.requestId,id,actor]);return true;
    });
    if(created){const control=new AbortController();imageControls.set(input.requestId,control);const run=(async()=>{
      try{await access(actor);const bytes=await imageBytes(id,{kind:'avatar',description:{name:'小熊玩偶',scene:'平台自编测试，一只戴蓝色围巾的玩具熊，不含教材或学生信息。'}},{signal:AbortSignal.any([control.signal,AbortSignal.timeout(480000)])});await compressCourseArt(bytes,'avatar');await access(actor);await connection(id);requireValue(!control.signal.aborted,'AUTHORING_CANCELED','测试已停止。');await database.query("UPDATE speaking.authoring_image_tests SET status='passed',finished_at=now() WHERE id=$1 AND status='running' AND lease_until>now()",[input.requestId]);}
      catch{await database.query("UPDATE speaking.authoring_image_tests SET status='unknown',finished_at=now() WHERE id=$1 AND status='running'",[input.requestId]);}
    })().catch(()=>{}).finally(()=>{imageRuns.delete(input.requestId);imageControls.delete(input.requestId);});imageRuns.set(input.requestId,run);}
    return imageTestStatus(actor,input.requestId);
  }
  async function usage(actor) { await access(actor); return (await database.query(`SELECT c.id,c.connection_id,c.purpose,c.job_id,c.plan_job_id,c.batch_id,c.tenant_id,c.status,c.tokens,c.token_total,c.token_source,c.created_at,c.finished_at,b.kind AS budget_kind,m.name AS connection_name,m.model AS model_name,d.details AS diagnostic,w.details->'warnings' AS warnings
    FROM speaking.authoring_calls c JOIN speaking.authoring_token_budgets b ON b.id=c.budget_id JOIN speaking.authoring_connections m ON m.id=c.connection_id
    LEFT JOIN LATERAL (SELECT details FROM speaking.audit_events WHERE action='authoring.call_failed' AND target_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) d ON true
    LEFT JOIN LATERAL (SELECT details FROM speaking.audit_events WHERE action='authoring.call_warning' AND target_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) w ON true
    ORDER BY (c.token_total IS NULL AND c.status<>'running') DESC,c.created_at DESC LIMIT 200`)).rows; }
  return { list, save, edit,setTimeoutSeconds, updatePolicy, snapshot, connection, beginCall, execute, finishCall, validate, activate, revoke, usage, reconcile, now,
    imageConnection,imageBytes,validateImage,imageTestStatus,
    validateWorkflow:workflow.start,workflowStatus:workflow.get,async close(){for(const control of imageControls.values())control.abort();await workflow.close();await Promise.allSettled([...imageRuns.values()]);} };
}
