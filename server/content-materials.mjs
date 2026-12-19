import { materialBytes, claimResource, insertPreview } from './course-resources.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { requireValue } from './errors.mjs';
import { parseMaterialFile } from './material-parser.mjs';

import { materialLimits } from './material-limits.mjs';
export { materialLimits };
const uuid = value => { requireValue(typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value), 'INVALID_ID', '标识无效。'); return value; };
const text = (value, max = 120, optional = false) => {
  requireValue(typeof value === 'string' && value.length <= max && (optional || value.trim()) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value), 'INVALID_INPUT', '请填写长度合适的有效文本。');
  return value.trim();
};
const shape = (input, allowed) => requireValue(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => allowed.includes(key)), 'INVALID_INPUT', '包含不允许的字段。');
const within = tx => ({ query: (...args) => tx.query(...args), transaction: work => work(tx) });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const activeJobs = ['queued', 'running'];
function numbers(value, count = materialLimits.pdfPages, allowEmpty = false, maximum = 20) {
  requireValue(Array.isArray(value) && (allowEmpty || value.length) && value.length <= maximum && new Set(value).size === value.length && value.every(n => Number.isInteger(n) && n >= 1 && n <= count), 'INVALID_PAGE_RANGE', `请选择范围内的 1—${maximum} 个有效页码。`);
  return [...value].sort((a, b) => a - b);
}
async function audit(tx, actor, tenant, action, id, details = {}) {
  await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [randomUUID(), actor, tenant, action, id, JSON.stringify(details)]);
}

export function createContentMaterials(database, { parser = parseMaterialFile, now = Date.now, autoRun = true } = {}) {
  let closed = false, busy = false, timer;
  const controllers = new Map();
  async function access(tx, actor, tenant, write = false) {
    const service = createTenantService(within(tx), { now });
    if (tenant === null) {
      requireValue(await service.isPlatformAdmin(actor), 'MATERIAL_FORBIDDEN', '需要平台内容管理权限。', 403);
      return { tenant, actor, canManage: true, canAuthor: true, writable: true };
    }
    uuid(tenant);
    // Same lock order as membership/role revocation.
    await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE', [tenant]);
    const ctx = await service.getAccess(actor, tenant), roles = ctx.membership.roles;
    const canManage = roles.some(r => ['org_owner', 'org_admin'].includes(r));
    const canAuthor = canManage || roles.includes('teacher') && (await tx.query('SELECT 1 FROM speaking.content_authors WHERE tenant_id=$1 AND membership_id=$2', [tenant, ctx.membership.id])).rows.length > 0;
    requireValue(canAuthor, 'MATERIAL_FORBIDDEN', '请联系机构负责人开放编课权限。', 403);
    requireValue(!write || ctx.serviceAvailable, 'MATERIAL_UNAVAILABLE', '机构服务暂不可用，材料仍已保存。', 403);
    return { tenant, actor, membershipId: ctx.membership.id, canManage, canAuthor, writable: ctx.serviceAvailable };
  }
  async function permissions(tx, ctx, row) {
    const own = row.owner_tenant_id === ctx.tenant;
    const edit = own && (ctx.canManage || row.created_by === ctx.actor || (await tx.query('SELECT 1 FROM speaking.material_editors WHERE tenant_id=$1 AND material_id=$2 AND membership_id=$3', [ctx.tenant, row.id, ctx.membershipId])).rows.length > 0);
    const shared = row.visibility === 'platform_shared' && row.public_revision && row.state === 'active';
    return { edit: Boolean(edit), read: Boolean(edit || shared), shared: Boolean(shared) };
  }
  async function material(tx, ctx, id, edit = false) {
    const row = (await tx.query('SELECT * FROM speaking.materials WHERE id=$1 FOR UPDATE', [uuid(id)])).rows[0];
    requireValue(row && row.state !== 'deleted', 'MATERIAL_NOT_FOUND', '材料不存在或无权查看。', 404);
    const permit = await permissions(tx, ctx, row);
    requireValue(edit ? permit.edit : permit.read, 'MATERIAL_NOT_FOUND', '材料不存在或无权查看。', 404);
    return { ...row, permit };
  }
  async function revision(tx, row, requested) {
    const number = requested ?? (row.permit.edit ? row.latest_revision : row.public_revision);
    requireValue(Number.isInteger(number) && number > 0 && (row.permit.edit || number === row.public_revision), 'MATERIAL_NOT_FOUND', '该材料版本暂不可用。', 404);
    const r = (await tx.query('SELECT * FROM speaking.material_revisions WHERE material_id=$1 AND revision=$2', [row.id, number])).rows[0];
    requireValue(r, 'MATERIAL_NOT_FOUND', '没有这个材料版本。', 404); return r;
  }
  async function assertIdle(tx, row) {
    requireValue(!(await tx.query("SELECT 1 FROM speaking.material_jobs WHERE material_id=$1 AND status IN ('queued','running')", [row.id])).rows.length, 'MATERIAL_BUSY', '材料正在处理，请等待完成或先停止处理。', 409);
  }
  function version(row, expected) { requireValue(expected === row.version, 'MATERIAL_CHANGED', '材料已被更新，请重新打开后再保存；当前输入尚未覆盖。', 409); }
  function summary(row, permit) {
    return { id: row.id, title: row.title, kind: row.kind, visibility: row.visibility, state: row.state, usageNote: row.usage_note,
      allowAdapt: row.allow_adapt, allowDownload: row.allow_download, bookTitle: row.book_title, version: row.version,
      revision: permit.edit ? row.latest_revision : row.public_revision, publicRevision: row.public_revision,
      canEdit: permit.edit, updatedAt: row.updated_at };
  }
  async function detail(tx, ctx, row) {
    const r = await revision(tx, row);
    const files = (await tx.query('SELECT id,name,mime_type,expected_size,sha256 IS NOT NULL AS uploaded FROM speaking.material_files WHERE material_id=$1 AND id=ANY($2::uuid[]) ORDER BY ordinal', [row.id, r.file_ids])).rows;
    const job = row.permit.edit ? (await tx.query('SELECT id,revision,status,reason,selected_pages,target_pages,completed_pages,failed_pages,updated_at FROM speaking.material_jobs WHERE material_id=$1 ORDER BY created_at DESC LIMIT 1', [row.id])).rows[0] : null;
    const editors = row.permit.edit && ctx.canManage && ctx.tenant ? (await tx.query('SELECT membership_id FROM speaking.material_editors WHERE tenant_id=$1 AND material_id=$2', [ctx.tenant, row.id])).rows.map(x => x.membership_id) : undefined;
    const preparation = row.permit.edit ? (await tx.query(`SELECT p.id,p.status,p.reason,p.plan_id AS "planId",p.source_revision AS "sourceRevision",p.excluded_pages AS "excludedPages",p.review_pages AS "reviewPages"
      FROM speaking.material_course_preparations p LEFT JOIN speaking.material_jobs j ON j.id=p.parse_job_id
      WHERE p.material_id=$1 AND (p.source_revision=$2 OR j.revision=$2)
      AND (p.actor_id=$3 OR $4::boolean) ORDER BY p.created_at DESC LIMIT 1`,[row.id,r.revision,ctx.actor,ctx.canManage])).rows[0]??null : null;
    return { ...summary(row, row.permit), canManage: ctx.canManage && row.owner_tenant_id === ctx.tenant, writable: ctx.writable,
      pageCount:r.page_count,pages:r.pages,files,limits:materialLimits,preparation,
      job:job?{...job,progress:{completed:job.completed_pages.length,total:job.target_pages?.length??(job.selected_pages.length||r.page_count||null),failed:job.failed_pages.length},canResume:job.revision===r.revision&&['failed','interrupted','canceled','partial'].includes(job.status)&&(job.target_pages===null||job.completed_pages.length<job.target_pages.length||job.failed_pages.length>0)}:null,editors };
  }
  async function selectedSource(tx, ctx, selectionId) {
    const saved = (await tx.query('SELECT * FROM speaking.material_selections WHERE id=$1 AND owner_tenant_id IS NOT DISTINCT FROM $2::uuid AND ($3::boolean OR actor_id=$4)', [uuid(selectionId), ctx.tenant, ctx.canManage, ctx.actor])).rows[0];
    requireValue(saved, 'MATERIAL_NOT_FOUND', '选用记录不存在或无权查看。', 404);
    const row = (await tx.query('SELECT * FROM speaking.materials WHERE id=$1 FOR UPDATE', [saved.material_id])).rows[0];
    requireValue(row && !['deleted', 'revoked'].includes(row.state), 'MATERIAL_UNAVAILABLE', '材料已撤销使用，选用记录仍已保留。', 409);
    const permit = await permissions(tx, ctx, row);
    // Retirement stops new uses. Existing authorized selections retain their
    // exact source revision; revocation blocks the content behind old URLs too.
    requireValue(permit.edit || row.owner_tenant_id === null && row.public_revision !== null, 'MATERIAL_NOT_FOUND', '选用材料的访问权限已变化。', 404);
    const r = (await tx.query('SELECT * FROM speaking.material_revisions WHERE material_id=$1 AND revision=$2', [row.id, saved.revision])).rows[0];
    return { saved, row: { ...row, permit }, r };
  }
  const transaction = work => database.transaction(work);

  async function create(actor, tenant, input, existingId) {
    shape(input, ['requestId', 'title', 'kind', 'files', 'text', 'usageNote', 'allowAdapt', 'allowDownload', 'bookTitle', 'version', 'prepareCourses','reviewPages']);
    requireValue(input.reviewPages===undefined||typeof input.reviewPages==='boolean','INVALID_INPUT','材料范围选项无效。');
    requireValue(input.prepareCourses===undefined||typeof input.prepareCourses==='boolean','INVALID_INPUT','课程准备选项无效。');
    requireValue(!input.prepareCourses||input.allowAdapt===true,'INVALID_INPUT','请先允许课程制作与改编。');
    const request = uuid(input.requestId), kind = input.kind;
    requireValue(['text', 'images', 'pdf'].includes(kind), 'INVALID_FORMAT', '请选择图片、PDF 或文字。');
    const title = text(input.title), usage = text(input.usageNote, 500), bookTitle = text(input.bookTitle ?? '', 160, true) || null;
    const sourceText = kind === 'text' ? text(input.text, materialLimits.textCharacters) : null;
    requireValue(typeof input.allowAdapt === 'boolean' && typeof input.allowDownload === 'boolean', 'INVALID_INPUT', '请确认材料的使用范围。');
    const files = input.files ?? [];
    requireValue(Array.isArray(files) && (kind === 'text' ? files.length === 0 : kind === 'pdf' ? files.length === 1 : files.length >= 1 && files.length <= 20), 'INVALID_FILES', '请选择一个 PDF 或 1—20 张图片。');
    for (const f of files) {
      shape(f, ['name', 'size', 'mimeType']); text(f.name, 180);
      requireValue(!/[\\/]/u.test(f.name) && (kind === 'pdf' ? f.mimeType === 'application/pdf' && /\.pdf$/iu.test(f.name) : ['image/png', 'image/jpeg'].includes(f.mimeType) && /\.(?:png|jpe?g)$/iu.test(f.name)), 'INVALID_FORMAT', '仅支持 JPG、PNG 和 PDF 文件。');
      requireValue(Number.isInteger(f.size) && f.size > 0 && f.size <= (kind === 'pdf' ? materialLimits.pdfBytes : materialLimits.imageBytes), 'FILE_TOO_LARGE', 'PDF 最大 50 MB；每张图片最大 10 MB。', 413);
    }
    const fingerprint = hash(JSON.stringify({ tenant, existingId, title, kind, files, sourceText, usage, bookTitle, adapt: input.allowAdapt, download: input.allowDownload, ...(input.prepareCourses?{prepareCourses:true}:{}),...(input.reviewPages?{reviewPages:true}:{}) }));
    return transaction(async tx => {
      const ctx = await access(tx, actor, tenant, true);
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`material-create:${actor}:${request}`]);
      // Replacing files has a separate revision request, never overwrites blobs.
      if (existingId) {
        const repeated = (await tx.query("SELECT details FROM speaking.audit_events WHERE actor_id=$1 AND action='material.replaced' AND details->>'requestId'=$2", [actor, request])).rows[0];
        if (repeated) {
          requireValue(repeated.details.fingerprint === fingerprint, 'REQUEST_CONFLICT', '这次请求内容已改变，请重新提交。', 409);
          return detail(tx, ctx, await material(tx, ctx, existingId, true));
        }
      } else {
        const repeated = (await tx.query('SELECT * FROM speaking.materials WHERE created_by=$1 AND request_id=$2', [actor, request])).rows[0];
        if (repeated) {
          requireValue(repeated.fingerprint === fingerprint && repeated.state !== 'deleted', 'REQUEST_CONFLICT', '这次请求内容已改变或材料已删除。', 409);
          return detail(tx, ctx, await material(tx, ctx, repeated.id, true));
        }
      }
      let id = randomUUID(), next = 1;
      if (existingId) {
        const row = await material(tx, ctx, existingId, true); version(row, input.version); await assertIdle(tx, row);
        requireValue(row.kind === kind && row.state === 'active', 'INVALID_FORMAT', '新修订须与原材料类型一致且仍可使用。');
        id = row.id; next = row.latest_revision + 1;
        // Title and usage are kept stable when replacing the source. Public
        // revisions remain pinned; editing rights is a separate platform action.
        await tx.query('UPDATE speaking.materials SET latest_revision=$2,version=version+1,updated_at=now() WHERE id=$1', [id, next]);
      } else {
        await tx.query(`INSERT INTO speaking.materials(id,owner_tenant_id,created_by,request_id,fingerprint,title,kind,visibility,usage_note,allow_adapt,allow_download,book_title)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id, tenant, actor, request, fingerprint, title, kind, tenant ? 'tenant_private' : 'platform_internal', usage, input.allowAdapt, input.allowDownload, bookTitle]);
      }
      const fileIds = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i], fileId = randomUUID(); fileIds.push(fileId);
        await tx.query('INSERT INTO speaking.material_files(id,material_id,upload_revision,ordinal,name,mime_type,expected_size) VALUES($1,$2,$3,$4,$5,$6,$7)', [fileId, id, next, i + 1, f.name, f.mimeType, f.size]);
      }
      const pages = sourceText ? [{ number: 1, state: 'ready', kind: 'text', text: sourceText, reviewed: false, excluded: false }] : [];
      await tx.query('INSERT INTO speaking.material_revisions(material_id,revision,page_count,file_ids,pages,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)', [id, next, sourceText ? 1 : kind === 'images' ? files.length : 0, JSON.stringify(fileIds), JSON.stringify(pages), actor]);
      if(input.prepareCourses)await tx.query('INSERT INTO speaking.material_course_preparations(id,material_id,source_revision,owner_tenant_id,actor_id,review_pages) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),id,next,tenant,actor,input.reviewPages===true]);
      await audit(tx, actor, tenant, existingId ? 'material.replaced' : 'material.created', id, { revision: next, kind, ...(existingId ? { requestId: request, fingerprint } : {}) });
      return detail(tx, ctx, await material(tx, ctx, id, true));
    });
  }

  async function upload(actor, tenant, id, fileId, bytes) {
    requireValue(Buffer.isBuffer(bytes) && bytes.length <= materialLimits.pdfBytes, 'FILE_TOO_LARGE', '文件超过允许大小。', 413);
    const commit = staged => transaction(async tx => {
      const ctx = await access(tx, actor, tenant, true), row = await material(tx, ctx, id, true);
      requireValue(row.state === 'active', 'MATERIAL_UNAVAILABLE', '请先恢复材料使用。', 409);
      const r = await revision(tx, row);
      requireValue(r.file_ids.includes(uuid(fileId)), 'MATERIAL_NOT_FOUND', '没有这个待上传文件。', 404);
      const f = (await tx.query('SELECT id,expected_size,mime_type,sha256 FROM speaking.material_files WHERE material_id=$1 AND id=$2', [id, fileId])).rows[0];
      requireValue(bytes.length === f.expected_size, 'INCOMPLETE_FILE', '文件大小与所选原件不符，请重新选择原文件。');
      const digest = hash(bytes);
      if (f.sha256) { requireValue(f.sha256 === digest, 'FILE_CHANGED', '原件已保存；更换文件请创建新修订。', 409); return { ok: true }; }
      await assertIdle(tx, row);
      const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      requireValue(f.mime_type === 'application/pdf' ? bytes.subarray(0, 5).toString() === '%PDF-' : f.mime_type === 'image/png' ? png : jpeg, 'INVALID_FORMAT', '文件实际格式不符，请重新选择。');

      if (database.resources && !staged) return {mime:f.mime_type, owner:row.owner_tenant_id};
      if (staged) {
        await tx.query('UPDATE speaking.material_files SET resource_id=$2,sha256=$3 WHERE id=$1',
          [fileId, await claimResource(tx,staged), digest]);
      } else await tx.query('UPDATE speaking.material_files SET bytes=$2,sha256=$3 WHERE id=$1', [fileId, bytes, digest]);
      await audit(tx, actor, tenant, 'material.file_saved', id, { fileId }); return { ok: true };
    });
    const checked = await commit();
    if (checked.ok) return checked;
    return commit(await database.resources.stage(checked.owner,'original',bytes,checked.mime));
  }

  async function start(actor, tenant, id, input) {
    shape(input, ['requestId', 'version', 'pages']); const request = uuid(input.requestId), chosen = numbers(input.pages ?? [], materialLimits.pdfPages, true, materialLimits.pagesPerJob);
    const result = await transaction(async tx => {
      const ctx = await access(tx, actor, tenant, true), row = await material(tx, ctx, id, true);
      const repeat = (await tx.query('SELECT id,material_id,selected_pages FROM speaking.material_jobs WHERE actor_id=$1 AND request_id=$2', [actor, request])).rows[0];
      if (repeat) { requireValue(repeat.material_id === id && JSON.stringify(repeat.selected_pages) === JSON.stringify(chosen), 'REQUEST_CONFLICT', '本次处理范围已改变，请重新提交。', 409); return { id: repeat.id }; }
      version(row, input.version); await assertIdle(tx, row);
      requireValue(row.state === 'active' && row.kind !== 'text', 'MATERIAL_UNAVAILABLE', '这份材料无需文件解析或已停止使用。', 409);
      const old = await revision(tx, row);
      const missing = (await tx.query('SELECT id FROM speaking.material_files WHERE material_id=$1 AND id=ANY($2::uuid[]) AND sha256 IS NULL', [id, old.file_ids])).rows;
      requireValue(old.file_ids.length && !missing.length, 'UPLOAD_INCOMPLETE', '还有文件未上传完成，请重新选择原文件补传。', 409);
      if (old.page_count) numbers(chosen, old.page_count, true,materialLimits.pagesPerJob);
      const next = row.latest_revision + 1, jobId = randomUUID();
      await tx.query('INSERT INTO speaking.material_revisions(material_id,revision,page_count,file_ids,pages,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)', [id, next, old.page_count, JSON.stringify(old.file_ids), JSON.stringify(old.pages), actor]);
      await tx.query('UPDATE speaking.materials SET latest_revision=$2,version=version+1,updated_at=now() WHERE id=$1', [id, next]);
      await tx.query("INSERT INTO speaking.material_jobs(id,material_id,revision,actor_id,request_id,selected_pages,status) VALUES($1,$2,$3,$4,$5,$6::jsonb,'queued')", [jobId, id, next, actor, request, JSON.stringify(chosen)]);
      await audit(tx, actor, tenant, 'material.parse_requested', id, { revision: next, pages: chosen });
      return { id: jobId };
    });
    wake(); return result;
  }

  async function resume(actor,tenant,id,input) {
    shape(input,['jobId','version']);uuid(input.jobId);
    const result=await transaction(async tx=>{
      const ctx=await access(tx,actor,tenant,true),row=await material(tx,ctx,id,true);
      const j=(await tx.query('SELECT * FROM speaking.material_jobs WHERE id=$1 AND material_id=$2 FOR UPDATE',[input.jobId,id])).rows[0];
      requireValue(j&&j.revision===row.latest_revision,'MATERIAL_CHANGED','材料已修改，请按当前材料重新发起整理，不能继续覆盖旧修订。',409);
      requireValue(row.state==='active','MATERIAL_UNAVAILABLE','材料已停止使用。',409);
      if(activeJobs.includes(j.status))return{id:j.id};
      version(row,input.version);
      requireValue(['failed','interrupted','canceled','partial'].includes(j.status),'MATERIAL_CHANGED','这次整理已经完成。',409);
      await assertIdle(tx,row);
      const completed=j.completed_pages.filter(n=>!j.failed_pages.includes(n));
      requireValue(j.target_pages===null||completed.length<j.target_pages.length,'MATERIAL_CHANGED','这次整理没有剩余页面。',409);
      const referenced=(await tx.query('SELECT 1 FROM speaking.material_selections WHERE material_id=$1 AND revision=$2 UNION ALL SELECT 1 FROM speaking.material_shared_revisions WHERE material_id=$1 AND revision=$2 LIMIT 1',[id,j.revision])).rows.length;
      let workingRevision=j.revision;
      if(referenced){
        const old=await revision(tx,row);workingRevision=row.latest_revision+1;
        await tx.query('INSERT INTO speaking.material_revisions(material_id,revision,page_count,file_ids,pages,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)',[id,workingRevision,old.page_count,JSON.stringify(old.file_ids),JSON.stringify(old.pages),actor]);
        await tx.query('UPDATE speaking.materials SET latest_revision=$2,version=version+1,updated_at=now() WHERE id=$1',[id,workingRevision]);
      }
      await tx.query("UPDATE speaking.material_jobs SET status='queued',reason=NULL,revision=$3,run_by=$4,completed_pages=$2::jsonb,failed_pages='[]',lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[j.id,JSON.stringify(completed),workingRevision,actor]);
      await tx.query("UPDATE speaking.material_course_preparations SET status='parsing',actor_id=$2,reason=NULL,updated_at=now() WHERE parse_job_id=$1 AND status='blocked' AND plan_id IS NULL",[j.id,actor]);
      await audit(tx,actor,tenant,'material.parse_resumed',id,{jobId:j.id,completed:completed.length});return{id:j.id};
    });wake();return result;
  }

  async function runNext() {
    if (busy || closed) return false; busy = true;
    let job, controller;
    try {
      // Commit recovery before acquiring tenant/material locks. All operations
      // that need both kinds of lock use tenant -> material -> job order.
      await database.query("UPDATE speaking.material_jobs SET status='interrupted',reason='处理已中断，请检查已保存的页面后手动继续。',lease_id=NULL,lease_until=NULL WHERE status='running' AND lease_until < now()");
      job = await transaction(async tx => {
        const j = (await tx.query("SELECT j.*,m.owner_tenant_id,m.kind FROM speaking.material_jobs j JOIN speaking.materials m ON m.id=j.material_id WHERE j.status='queued' ORDER BY j.created_at LIMIT 1")).rows[0];
        if (!j) return null;
        try { const ctx = await access(tx, j.run_by??j.actor_id, j.owner_tenant_id, true); const row = await material(tx, ctx, j.material_id, true); requireValue(row.state === 'active'); }
        catch { await tx.query("UPDATE speaking.material_jobs SET status='canceled',reason='权限或材料状态已变化，处理已停止。' WHERE id=$1", [j.id]); return null; }
        const lease = randomUUID();
        const claimed = await tx.query("UPDATE speaking.material_jobs SET status='running',lease_id=$2,lease_until=now()+interval '120 seconds',updated_at=now() WHERE id=$1 AND status='queued' RETURNING id", [j.id, lease]);
        if (!claimed.rows.length) return null;
        return { ...j, actor_id:j.run_by??j.actor_id, lease };
      });
      if (!job) return false;
      controller = new AbortController(); controllers.set(job.id, controller);
      const r = (await database.query('SELECT * FROM speaking.material_revisions WHERE material_id=$1 AND revision=$2', [job.material_id, job.revision])).rows[0];
      let selected=job.selected_pages,pageCount=r.page_count,pages=structuredClone(r.pages),target=job.target_pages;
      const completed=new Set(job.completed_pages),failed=new Set(job.failed_pages);
      async function persistTarget(count) {
        requireValue(Number.isInteger(count)&&count>=1&&count<=materialLimits.pdfPages,'TOO_MANY_PAGES',`PDF 最多支持 ${materialLimits.pdfPages} 页。`,422);
        requireValue(!pageCount||pageCount===count,'PARSE_FAILED','原件页数不一致，请检查文件。',422);
        pageCount=count;target??=selected.length?selected:Array.from({length:count},(_,i)=>i+1);
        numbers(target,count,false,materialLimits.pagesPerJob);
        return transaction(async tx=>{
          const ctx=await access(tx,job.actor_id,job.owner_tenant_id,true),row=await material(tx,ctx,job.material_id,true);
          const live=(await tx.query('SELECT status,lease_id FROM speaking.material_jobs WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
          if(live.status!=='running'||live.lease_id!==job.lease||row.state!=='active')return false;
          await tx.query('UPDATE speaking.material_revisions SET page_count=$3 WHERE material_id=$1 AND revision=$2',[row.id,job.revision,count]);
          await tx.query("UPDATE speaking.material_jobs SET target_pages=$2::jsonb,lease_until=now()+interval '120 seconds',updated_at=now() WHERE id=$1",[job.id,JSON.stringify(target)]);return true;
        });
      }
      async function persistPage(result, fileId) {
        const preview = result.preview && Buffer.from(result.preview);
        const staged = preview && await database.resources?.stage(job.owner_tenant_id,'preview',preview,'image/png');
        return transaction(async tx => {
          const ctx = await access(tx, job.actor_id, job.owner_tenant_id, true), row = await material(tx, ctx, job.material_id, true);
          const live = (await tx.query('SELECT status,lease_id FROM speaking.material_jobs WHERE id=$1 FOR UPDATE', [job.id])).rows[0];
          if (live.status !== 'running' || live.lease_id !== job.lease || row.state !== 'active') return false;
          let previewId = null;
          if (preview) { previewId = randomUUID(); await insertPreview(tx,previewId,row.id,preview,staged); }
          const old = pages.find(p => p.number === result.number);
          const keepText=old&&(old.state==='ready'||old.reviewed);
          const next = { number: result.number, fileId, state: result.state, kind: result.kind ?? old?.kind ?? 'image',
            text: keepText?old.text:result.text, previewId: previewId ?? old?.previewId ?? null,
            reviewed: old?.reviewed ?? false, excluded: old?.excluded ?? false, note: result.note ?? null };
          if(old&&Object.hasOwn(old,'candidateText'))next.candidateText=old.candidateText;
          if (keepText && result.state === 'ready' && old.text !== result.text) next.candidateText = result.text;
          if (result.state === 'failed' && old?.state === 'ready') { next.state = 'ready'; next.note = '重新处理未完成，已保留原内容。'; }
          pages = pages.filter(p => p.number !== result.number).concat(next).sort((a, b) => a.number - b.number);
          await tx.query('UPDATE speaking.material_revisions SET page_count=$3,pages=$4::jsonb WHERE material_id=$1 AND revision=$2', [row.id, job.revision, pageCount, JSON.stringify(pages)]);
          completed.add(result.number);if(result.state==='failed')failed.add(result.number);else failed.delete(result.number);
          await tx.query("UPDATE speaking.material_jobs SET completed_pages=$2::jsonb,failed_pages=$3::jsonb,lease_until=now()+interval '120 seconds',updated_at=now() WHERE id=$1",[job.id,JSON.stringify([...completed].sort((a,b)=>a-b)),JSON.stringify([...failed].sort((a,b)=>a-b))]);return true;
        });
      }
      if(job.kind==='pdf') {
        const f=(await database.query('SELECT * FROM speaking.material_files WHERE id=$1',[r.file_ids[0]])).rows[0];
        const sourceBytes=await materialBytes(database,f);
        async function parseChunk(chunk) {
          const result=await parser({bytes:sourceBytes,mimeType:f.mime_type,selectedPages:chunk},{signal:controller.signal});
          if(!await persistTarget(result.pageCount))return false;
          const expected=chunk.length?chunk:target.slice(0,materialLimits.pagesPerBatch);
          requireValue(Array.isArray(result.pages)&&result.pages.length<=materialLimits.pagesPerBatch&&new Set(result.pages.map(p=>p.number)).size===result.pages.length&&result.pages.every(p=>expected.includes(p.number)&&['ready','failed'].includes(p.state)),'PARSE_FAILED','页面解析结果与本次范围不一致。',422);
          for(const number of expected){
            if(completed.has(number))continue;
            const page=result.pages.find(p=>p.number===number)??{number,state:'failed',text:'',note:'此页未返回解析结果，可单独重试。'};
            if(!await persistPage(page,f.id))return false;
          }return true;
        }
        if(!pageCount){if(!await parseChunk((target??selected).filter(n=>!completed.has(n)).slice(0,materialLimits.pagesPerBatch)))return true;}
        else if(!await persistTarget(pageCount))return true;
        while(!controller.signal.aborted){
          const chunk=target.filter(n=>!completed.has(n)).slice(0,materialLimits.pagesPerBatch);if(!chunk.length)break;
          if(!await parseChunk(chunk))return true;
        }
      }else{
        pageCount=r.file_ids.length;if(!await persistTarget(pageCount))return true;
        for(const number of target){
          if(completed.has(number))continue;if(controller.signal.aborted)break;
          const f=(await database.query('SELECT * FROM speaking.material_files WHERE id=$1',[r.file_ids[number-1]])).rows[0];let result;
          try{result=(await parser({bytes:await materialBytes(database,f),mimeType:f.mime_type},{signal:controller.signal})).pages[0];}
          catch(error){if(controller.signal.aborted)break;result={state:'failed',text:'',note:error.status?error.message:'图片处理失败，可替换原件、补充文字或排除。'};}
          if(!await persistPage({...result,number},f.id))return true;
        }
      }
      await database.query("UPDATE speaking.material_jobs SET status=$3,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'", [job.id, job.lease, controller.signal.aborted ? 'interrupted' : failed.size ? 'partial' : 'succeeded']);
      return true;
    } catch (error) {
      if (job) await database.query("UPDATE speaking.material_jobs SET status=$3,reason=$4,lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'", [job.id, job.lease, closed ? 'interrupted' : 'failed', error.status ? error.message : '处理未完成，原件与已完成页面仍已保存。']).catch(() => {});
      return Boolean(job);
    } finally { if (job) controllers.delete(job.id); busy = false; }
  }
  function wake() { if (autoRun && !closed) setImmediate(() => { void runNext(); }); }
  if (autoRun) { timer = setInterval(wake, 2500); timer.unref(); wake(); }

  return {
    accessInTransaction: access,
    access: (actor, tenant) => transaction(async tx => ({ ...await access(tx, actor, tenant), limits: materialLimits })),
    create, upload, start, resume, runNext,
    prepare: (actor,tenant,id,input) => transaction(async tx=>{
      shape(input,['version','reviewPages']);requireValue(input.reviewPages===undefined||typeof input.reviewPages==='boolean','INVALID_INPUT','材料范围选项无效。');const ctx=await access(tx,actor,tenant,true),row=await material(tx,ctx,id,true);version(row,input.version);
      requireValue(row.state==='active'&&row.allow_adapt,'MATERIAL_UNAVAILABLE','材料已停止使用或不允许改编。',409);
      const r=await revision(tx,row),prior=(await tx.query(`SELECT p.* FROM speaking.material_course_preparations p LEFT JOIN speaking.material_jobs j ON j.id=p.parse_job_id
        WHERE p.material_id=$1 AND (p.source_revision=$2 OR j.revision=$2) ORDER BY p.created_at DESC LIMIT 1`,[id,r.revision])).rows[0];
      if(prior){
        requireValue(ctx.canManage||prior.actor_id===actor,'MATERIAL_BUSY','负责人已在准备课程建议，请联系负责人查看。',409);
        if(input.reviewPages&&prior.plan_id){
          const jobs=(await tx.query('SELECT id,status,cursor,active_call FROM speaking.authoring_plan_jobs WHERE plan_id=$1 FOR UPDATE',[prior.plan_id])).rows;
          const calls=(await tx.query('SELECT 1 FROM speaking.authoring_calls WHERE plan_job_id=ANY($1::uuid[]) LIMIT 1',[jobs.map(j=>j.id)])).rows;
          requireValue(!calls.length&&jobs.every(j=>j.cursor===0&&!j.active_call&&!['running','unknown','reviewable','adopted'].includes(j.status)),'MATERIAL_ANALYSIS_STARTED','这份方案已经开始分析，不能把已读页面追溯排除。请保留原方案，替换或修订材料后重新准备。',409);
          await tx.query("UPDATE speaking.authoring_plan_jobs SET status='canceled',reason='改为先核对材料范围，原方案保留。' WHERE plan_id=$1",[prior.plan_id]);
          const next=row.latest_revision+1;
          await tx.query('INSERT INTO speaking.material_revisions(material_id,revision,page_count,file_ids,pages,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)',[id,next,r.page_count,JSON.stringify(r.file_ids),JSON.stringify(r.pages),actor]);
          await tx.query('UPDATE speaking.materials SET latest_revision=$2,version=version+1,updated_at=now() WHERE id=$1',[id,next]);
          await tx.query("INSERT INTO speaking.material_course_preparations(id,material_id,source_revision,owner_tenant_id,actor_id,review_pages,status) VALUES($1,$2,$3,$4,$5,true,'awaiting_pages')",[randomUUID(),id,next,tenant,actor]);
        }else if(input.reviewPages)await tx.query('UPDATE speaking.material_course_preparations SET review_pages=true WHERE id=$1',[prior.id]);
        // An explicit continue may take over after the original author loses
        // access. Never creates a second plan or retries an unknown model call.
        if(prior.status==='blocked')await tx.query("UPDATE speaking.material_course_preparations SET actor_id=$2,status='pending',reason=NULL,updated_at=now() WHERE id=$1",[prior.id,actor]);
      }else await tx.query('INSERT INTO speaking.material_course_preparations(id,material_id,source_revision,owner_tenant_id,actor_id,review_pages) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),id,r.revision,tenant,actor,input.reviewPages===true]);
      await audit(tx,actor,tenant,'material.course_preparation_requested',id,{revision:r.revision});
      return detail(tx,ctx,await material(tx,ctx,id,true));
    }),
    confirmScope:(actor,tenant,id,input)=>transaction(async tx=>{
      shape(input,['version','preparationId','excludedPages']);const ctx=await access(tx,actor,tenant,true),row=await material(tx,ctx,id,true);version(row,input.version);
      requireValue(row.state==='active'&&row.allow_adapt,'MATERIAL_UNAVAILABLE','材料已停止使用或不允许改编。',409);
      const r=await revision(tx,row),p=(await tx.query('SELECT * FROM speaking.material_course_preparations WHERE id=$1 AND material_id=$2 FOR UPDATE',[uuid(input.preparationId),id])).rows[0];
      requireValue(p&&(ctx.canManage||p.actor_id===actor),'MATERIAL_NOT_FOUND','没有可管理的课程准备记录。',404);
      const linked=p.parse_job_id?(await tx.query('SELECT revision FROM speaking.material_jobs WHERE id=$1',[p.parse_job_id])).rows[0]:null;
      requireValue(r.revision===(linked?.revision??p.source_revision),'MATERIAL_CHANGED','材料已有新修订，请重新核对范围。',409);
      const excluded=numbers(input.excludedPages,r.page_count,true,materialLimits.pdfPages);
      requireValue(p.status==='awaiting_pages','MATERIAL_CHANGED','当前不能修改分析范围，请刷新查看最新进度。',409);
      requireValue(r.pages.some(x=>!excluded.includes(x.number)&&!x.excluded),'MATERIAL_NOT_READY','至少保留一页材料用于课程分析。',409);
      await tx.query("UPDATE speaking.material_course_preparations SET review_pages=true,excluded_pages=$2::jsonb,actor_id=$3,reason=NULL,updated_at=now() WHERE id=$1",[p.id,JSON.stringify(excluded),actor]);
      await audit(tx,actor,tenant,'material.analysis_scope_confirmed',id,{preparationId:p.id,revision:r.revision,excludedPages:excluded});return detail(tx,ctx,row);
    }),
    list: (actor, tenant, { scope = tenant ? 'private' : 'all', search = '' } = {}) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant); text(search, 120, true);
      requireValue(['private', 'public', 'all'].includes(scope), 'INVALID_INPUT', '材料范围无效。');
      const rows = (await tx.query(`SELECT * FROM speaking.materials WHERE state <> 'deleted' AND
        (owner_tenant_id IS NOT DISTINCT FROM $1::uuid OR (visibility='platform_shared' AND state='active'))
        AND title ILIKE $2 ORDER BY updated_at DESC LIMIT 200`, [tenant, `%${search.replace(/[\\%_]/gu, '\\$&')}%`])).rows;
      const items = [];
      for (const row of rows) {
        const p = await permissions(tx, ctx, row);
        if (!p.read || scope === 'private' && row.owner_tenant_id !== tenant || scope === 'public' && !p.shared) continue;
        const r = await revision(tx, { ...row, permit: p });
        items.push({ ...summary(row, p), pageCount: r.page_count, readyPages: r.pages.filter(p => p.state === 'ready' && !p.excluded).length });
      }
      return { items, limits: materialLimits, writable: ctx.writable, canManage: ctx.canManage };
    }),
    get: (actor, tenant, id) => transaction(async tx => { const ctx = await access(tx, actor, tenant); return detail(tx, ctx, await material(tx, ctx, id)); }),
    // File authorization is repeated on every request, including previews.
    binary: (actor, tenant, id, fileId, kind, requestedRevision, selectionId) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant);
      let row, r;
      if (selectionId) {
        const selection = await selectedSource(tx, ctx, selectionId); ({ row, r } = selection);
        requireValue(row.id === id && (requestedRevision === undefined || requestedRevision === r.revision), 'MATERIAL_NOT_FOUND', '选用版本不符。', 404);
        if (kind === 'preview') requireValue(r.pages.some(p => selection.saved.page_numbers.includes(p.number) && p.previewId === fileId), 'MATERIAL_NOT_FOUND', '这页不在所选范围内。', 404);
      } else { row = await material(tx, ctx, id); r = await revision(tx, row, requestedRevision); }
      uuid(fileId);
      if (kind === 'preview') {
        requireValue(r.pages.some(p => p.previewId === fileId), 'MATERIAL_NOT_FOUND', '该页预览不可用。', 404);
        const data = (await tx.query('SELECT * FROM speaking.material_previews WHERE material_id=$1 AND id=$2', [id, fileId])).rows[0];
        requireValue(data, 'MATERIAL_NOT_FOUND', '该页预览不可用。', 404); return { bytes: await materialBytes(tx,data), mimeType: 'image/png', name: 'page.png' };
      }
      requireValue((row.permit.edit || row.allow_download) && r.file_ids.includes(fileId), 'MATERIAL_NOT_FOUND', '原件未开放下载。', 404);
      const data = (await tx.query('SELECT * FROM speaking.material_files WHERE material_id=$1 AND id=$2', [id, fileId])).rows[0];
      requireValue(data?.bytes || data?.resource_id, 'MATERIAL_NOT_FOUND', '原件尚未上传完成。', 404); return { bytes: await materialBytes(tx,data), mimeType: data.mime_type, name: data.name };
    }),
    savePages: (actor, tenant, id, input) => transaction(async tx => {
      shape(input, ['version', 'pages']);
      const ctx = await access(tx, actor, tenant, true), row = await material(tx, ctx, id, true); version(row, input.version); await assertIdle(tx, row);
      requireValue(row.state === 'active' && Array.isArray(input.pages) && input.pages.length >= 1 && input.pages.length <= 20, 'INVALID_INPUT', '请选择需要保存的页面。');
      const old = await revision(tx, row), pages = structuredClone(old.pages), seen = new Set();
      for (const change of input.pages) {
        shape(change, ['number', 'text', 'reviewed', 'excluded', 'candidateAction']);
        requireValue(Number.isInteger(change.number) && change.number >= 1 && change.number <= old.page_count && !seen.has(change.number), 'INVALID_PAGE_RANGE', '页码无效或重复。'); seen.add(change.number);
        let page = pages.find(p => p.number === change.number);
        if (!page) { page = { number: change.number, state: 'pending', kind: 'text', text: '', reviewed: false, excluded: false }; pages.push(page); }
        if (Object.hasOwn(change, 'text')) { page.text = text(change.text, 30000, true); if (page.text) page.state = 'ready'; }
        if (change.candidateAction) {
          requireValue(['adopt', 'discard'].includes(change.candidateAction) && Object.hasOwn(page, 'candidateText'), 'INVALID_INPUT', '没有待采用的文字候选。');
          if (change.candidateAction === 'adopt') page.text = page.candidateText; delete page.candidateText;
        }
        for (const key of ['reviewed', 'excluded']) if (Object.hasOwn(change, key)) { requireValue(typeof change[key] === 'boolean', 'INVALID_INPUT', '页面状态无效。'); page[key] = change[key]; }
      }
      const next = row.latest_revision + 1;
      await tx.query('INSERT INTO speaking.material_revisions(material_id,revision,page_count,file_ids,pages,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)', [id, next, old.page_count, JSON.stringify(old.file_ids), JSON.stringify(pages.sort((a, b) => a.number - b.number)), actor]);
      await tx.query('UPDATE speaking.materials SET latest_revision=$2,version=version+1,updated_at=now() WHERE id=$1', [id, next]);
      await audit(tx, actor, tenant, 'material.pages_saved', id, { revision: next, pages: [...seen] }); return detail(tx, ctx, await material(tx, ctx, id, true));
    }),
    cancel: (actor, tenant, id) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant, true); await material(tx, ctx, id, true);
      const jobs = (await tx.query("UPDATE speaking.material_jobs SET status='canceled',reason='已停止处理，已完成页面保留。',lease_id=NULL,lease_until=NULL,updated_at=now() WHERE material_id=$1 AND status IN ('queued','running') RETURNING id", [id])).rows;
      for (const job of jobs) controllers.get(job.id)?.abort();
      await audit(tx, actor, tenant, 'material.parse_canceled', id); return { ok: true };
    }),
    changeState: (actor, tenant, id, input) => transaction(async tx => {
      shape(input, ['version', 'action', 'confirmed']);
      const ctx = await access(tx, actor, tenant, true), row = await material(tx, ctx, id, true); version(row, input.version); await assertIdle(tx, row);
      requireValue(ctx.canManage || input.action === 'delete', 'MATERIAL_FORBIDDEN', '请由内容管理员调整使用范围。', 403);
      requireValue(input.confirmed === true, 'CONFIRM_REQUIRED', '请确认操作及影响。');
      const action = input.action;
      requireValue(['share', 'retire', 'revoke', 'restore', 'delete'].includes(action), 'INVALID_INPUT', '操作无效。');
      if (action === 'share') {
        requireValue(tenant === null && row.state === 'active', 'MATERIAL_FORBIDDEN', '公共材料须由平台内容管理员开放。', 403);
        const r = await revision(tx, row);
        requireValue(r.pages.some(p => p.state === 'ready' && !p.excluded) && !r.pages.some(p => p.state === 'failed' && !p.excluded), 'MATERIAL_NOT_READY', '请先处理失败页面，至少保留一页可用材料。', 409);
        await tx.query("UPDATE speaking.materials SET visibility='platform_shared',public_revision=latest_revision,version=version+1,updated_at=now() WHERE id=$1", [id]);
        await tx.query('INSERT INTO speaking.material_shared_revisions(material_id,revision) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, row.latest_revision]);
      } else if (action === 'delete') {
        const used = (await tx.query('SELECT 1 FROM speaking.material_selections WHERE material_id=$1 LIMIT 1', [id])).rows.length;
        requireValue(!used && !row.public_revision, 'MATERIAL_REFERENCED', '材料已有使用记录或曾向机构开放，请停止新使用；不能直接删除。', 409);
        await tx.query("UPDATE speaking.materials SET state='deleted',version=version+1 WHERE id=$1", [id]);
        await tx.query('UPDATE speaking.material_files SET bytes=NULL,sha256=NULL,resource_id=NULL WHERE material_id=$1', [id]);
        await tx.query('DELETE FROM speaking.material_previews WHERE material_id=$1', [id]);
        await tx.query("UPDATE speaking.material_revisions SET pages='[]' WHERE material_id=$1", [id]);
      } else await tx.query('UPDATE speaking.materials SET state=$2,version=version+1,updated_at=now() WHERE id=$1', [id, { retire: 'retired', revoke: 'revoked', restore: 'active' }[action]]);
      let affected = 0;
      if (action === 'revoke') {
        const publications = (await tx.query("SELECT p.id,p.owner_tenant_id FROM speaking.course_publications p JOIN speaking.material_selections s ON s.id=p.selection_id WHERE s.material_id=$1 ORDER BY p.id", [id])).rows;
        for (const p of publications) {
          const changed = await tx.query("UPDATE speaking.course_publication_state SET state='revoked',version=version+1,reason='引用材料已被撤销使用',changed_by=$2,updated_at=now() WHERE publication_id=$1 AND state<>'revoked' RETURNING publication_id", [p.id, actor]);
          if (changed.rows.length) { affected++; await tx.query('INSERT INTO speaking.content_workflow_events(id,tenant_id,actor_id,request_id,action,fingerprint,publication_id,details,response) VALUES($1,$2,$3,$4,\'content.source_revoked\',$5,$6,$7::jsonb,$8::jsonb)', [randomUUID(), p.owner_tenant_id, actor, randomUUID(), hash(`source-revoke:${id}:${p.id}:${row.version}`), p.id, JSON.stringify({ reason: '引用材料已被撤销使用', materialId: id }), JSON.stringify({ state: 'revoked' })]); }
        }
      }
      await audit(tx, actor, tenant, `material.${action}`, id, { affectedPublications: affected }); return { ok: true, affectedPublications: affected };
    }),
    select: (actor, tenant, id, input) => transaction(async tx => {
      shape(input, ['requestId', 'revision', 'pages']);
      const ctx = await access(tx, actor, tenant, true), row = await material(tx, ctx, id);
      requireValue(row.state === 'active' && row.allow_adapt, 'MATERIAL_UNAVAILABLE', '这份材料暂不可用于制作新课程。', 409);
      const r = await revision(tx, row, input.revision), selected = numbers(input.pages, r.page_count), request = uuid(input.requestId);
      requireValue(!(await tx.query("SELECT 1 FROM speaking.material_jobs WHERE material_id=$1 AND revision=$2 AND status IN ('queued','running')",[id,r.revision])).rows.length,'MATERIAL_BUSY','材料仍在整理，请完成或停止后再保存本课选用范围。',409);
      requireValue(!(await tx.query("SELECT 1 FROM speaking.material_jobs WHERE material_id=$1 AND revision=$2 AND status IN ('queued','running')", [id,r.revision])).rows.length, 'MATERIAL_BUSY', '所选修订正在处理，请等待完成。',409);
      requireValue(selected.every(n => r.pages.some(p => p.number === n && p.state === 'ready' && !p.excluded && !Object.hasOwn(p, 'candidateText'))), 'MATERIAL_NOT_READY', '请先处理所选页的失败、排除或待确认候选。', 409);
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`material-selection:${actor}:${request}`]);
      const repeat = (await tx.query('SELECT * FROM speaking.material_selections WHERE actor_id=$1 AND request_id=$2', [actor, request])).rows[0];
      if (repeat) { requireValue(repeat.owner_tenant_id === tenant && repeat.material_id === id && repeat.revision === r.revision && JSON.stringify(repeat.page_numbers) === JSON.stringify(selected), 'REQUEST_CONFLICT', '选用内容已改变，请重新提交。', 409); return { id: repeat.id }; }
      const selectionId = randomUUID();
      await tx.query('INSERT INTO speaking.material_selections(id,owner_tenant_id,actor_id,material_id,revision,page_numbers,request_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)', [selectionId, tenant, actor, id, r.revision, JSON.stringify(selected), request]);
      await audit(tx, actor, tenant, 'material.selected', id, { selectionId, revision: r.revision, pages: selected }); return { id: selectionId };
    }),
    selections: (actor, tenant) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant);
      return (await tx.query(`SELECT s.id,s.material_id AS "materialId",s.revision,s.page_numbers AS pages,s.created_at AS "createdAt",m.title,m.state,
        (m.state='active' AND (m.owner_tenant_id IS NOT DISTINCT FROM s.owner_tenant_id OR m.visibility='platform_shared')) AS available
        FROM speaking.material_selections s JOIN speaking.materials m ON m.id=s.material_id
        WHERE s.owner_tenant_id IS NOT DISTINCT FROM $1::uuid AND ($2::boolean OR s.actor_id=$3) ORDER BY s.created_at DESC LIMIT 100`, [tenant, ctx.canManage, actor])).rows;
    }),
    getSelection: (actor, tenant, selectionId) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant), { saved, row, r } = await selectedSource(tx, ctx, selectionId);
      return { ...summary(row, { edit: false }), id: row.id, selectionId, revision: r.revision,
        pages: r.pages.filter(p => saved.page_numbers.includes(p.number)), pageCount: r.page_count,
        selectedPages: saved.page_numbers, files: [], job: null, writable: false, canManage: false, canEdit: false };
    }),
    authors: (actor, tenant) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant); requireValue(ctx.canManage && tenant, 'MATERIAL_FORBIDDEN', '需要机构管理权限。', 403);
      const members = await createTenantService(within(tx)).listMembers(actor, tenant);
      const enabled = (await tx.query('SELECT membership_id FROM speaking.content_authors WHERE tenant_id=$1', [tenant])).rows.map(r => r.membership_id);
      return members.filter(m => m.roles.includes('teacher') && m.status === 'active').map(m => ({ id: m.id, displayName: m.displayName, enabled: enabled.includes(m.id) }));
    }),
    setAuthor: (actor, tenant, input) => transaction(async tx => {
      shape(input, ['membershipId', 'enabled']);
      const ctx = await access(tx, actor, tenant, true); requireValue(ctx.canManage && tenant && typeof input.enabled === 'boolean', 'MATERIAL_FORBIDDEN', '需要机构管理权限。', 403);
      const members = await createTenantService(within(tx)).listMembers(actor, tenant), membership = uuid(input.membershipId);
      requireValue(members.some(m => m.id === membership && m.roles.includes('teacher') && m.status === 'active'), 'INVALID_MEMBER', '请选择本机构在职教师。');
      if (input.enabled) await tx.query('INSERT INTO speaking.content_authors(tenant_id,membership_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [tenant, membership]);
      else await tx.query('DELETE FROM speaking.content_authors WHERE tenant_id=$1 AND membership_id=$2', [tenant, membership]);
      await audit(tx, actor, tenant, 'material.author_changed', membership, { enabled: input.enabled }); return { ok: true };
    }),
    setEditors: (actor, tenant, id, input) => transaction(async tx => {
      shape(input, ['version', 'membershipIds']);
      const ctx = await access(tx, actor, tenant, true), row = await material(tx, ctx, id, true); version(row, input.version);
      requireValue(ctx.canManage && tenant && Array.isArray(input.membershipIds) && input.membershipIds.length <= 100, 'MATERIAL_FORBIDDEN', '需要机构管理权限。', 403);
      const enabled = (await tx.query('SELECT membership_id FROM speaking.content_authors WHERE tenant_id=$1', [tenant])).rows.map(r => r.membership_id);
      requireValue(input.membershipIds.every(v => enabled.includes(v)), 'INVALID_MEMBER', '请先为这些教师开放编课权限。');
      await tx.query('DELETE FROM speaking.material_editors WHERE tenant_id=$1 AND material_id=$2', [tenant, id]);
      for (const member of new Set(input.membershipIds)) await tx.query('INSERT INTO speaking.material_editors(tenant_id,material_id,membership_id) VALUES($1,$2,$3)', [tenant, id, member]);
      await tx.query('UPDATE speaking.materials SET version=version+1 WHERE id=$1', [id]);
      await audit(tx, actor, tenant, 'material.editors_changed', id); return { ok: true };
    }),
    duplicates: (actor, tenant, id) => transaction(async tx => {
      const ctx = await access(tx, actor, tenant); const row = await material(tx, ctx, id, true), r = await revision(tx, row);
      const matches = (await tx.query(`SELECT DISTINCT m.* FROM speaking.materials m JOIN speaking.material_files f ON f.material_id=m.id
        WHERE m.id<>$1 AND m.state='active' AND (m.owner_tenant_id IS NOT DISTINCT FROM $2::uuid OR m.visibility='platform_shared')
        AND f.id::text IN (SELECT jsonb_array_elements_text(rv.file_ids) FROM speaking.material_revisions rv
          WHERE rv.material_id=m.id AND rv.revision=CASE WHEN m.owner_tenant_id IS NOT DISTINCT FROM $2::uuid THEN m.latest_revision ELSE m.public_revision END)
        AND f.sha256 IN (SELECT sha256 FROM speaking.material_files WHERE id=ANY($3::uuid[]) AND sha256 IS NOT NULL)`, [id, tenant, r.file_ids])).rows;
      const visible = [];
      for (const match of matches) { const p = await permissions(tx, ctx, match); if (p.read) visible.push({ id: match.id, title: match.title }); }
      return visible;
    }),
    async close() { closed = true; clearInterval(timer); for (const c of controllers.values()) c.abort(); while (busy) await new Promise(resolve => setTimeout(resolve, 10)); },
  };
}
