import { requireValue, fault } from './errors.mjs';
import { materialLimits } from './content-materials.mjs';

async function fileBody(req, maximum) {
  requireValue(req.headers['content-type'] === 'application/octet-stream', 'INVALID_CONTENT_TYPE', '请上传原始文件。', 415);
  const size = Number(req.headers['content-length']);
  requireValue(Number.isInteger(size) && size > 0 && size <= maximum, 'FILE_TOO_LARGE', '文件超过允许大小或上传不完整。', 413);
  let length = 0; const parts = [];
  for await (const part of req) { length += part.length; requireValue(length <= maximum, 'FILE_TOO_LARGE', '文件超过允许大小。', 413); parts.push(part); }
  requireValue(length === size, 'INCOMPLETE_FILE', '上传中断，请重新选择原文件补传。');
  return Buffer.concat(parts);
}

export async function materialsHttp({ req, res, path, baseURL, login, service, tenants, selected, json, bodyOf, rate }) {
  const match = /^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/materials(?:\/(.*))?$/u.exec(path);
  if (!match) return false;
  const tenant = match[2] ?? match[3] ?? null, actor = login.actorId, suffix = match[4] ?? '';
  if (tenant) {
    requireValue(await selected(login) === tenant && req.headers['x-tenant-id'] === tenant, 'TENANT_SELECTION_CHANGED', '当前机构已切换，请刷新页面。', 409);
    const ctx = await tenants.getAccess(actor, tenant);
    requireValue((match[2] ? ['org_owner', 'org_admin'] : ['teacher']).some(role => ctx.membership.roles.includes(role)), 'MATERIAL_FORBIDDEN', '当前身份不能进入这个工作台。', 403);
  }
  await service.access(actor, tenant);
  if (!['GET', 'HEAD'].includes(req.method)) await rate(req, 'material-write', 60, actor);
  const respond = async (promise, code = 200) => { json(res, await promise, code); return true; };
  const query = new URL(req.url, baseURL).searchParams;
  if (suffix === 'access' && req.method === 'GET') return respond(service.access(actor, tenant));
  if (suffix === 'authors') {
    if (req.method === 'GET') return respond(service.authors(actor, tenant));
    if (req.method === 'PUT') return respond(service.setAuthor(actor, tenant, await bodyOf(req)));
  }
  if (suffix === 'selections' && req.method === 'GET') return respond(service.selections(actor, tenant));
  const savedSelection = /^selections\/([^/]+)$/u.exec(suffix);
  if (savedSelection && req.method === 'GET') return respond(service.getSelection(actor, tenant, savedSelection[1]));
  if (!suffix) {
    if (req.method === 'GET') return respond(service.list(actor, tenant, { scope: query.get('scope') ?? (tenant ? 'private' : 'all'), search: query.get('search') ?? '' }));
    if (req.method === 'POST') return respond(service.create(actor, tenant, await bodyOf(req, 128 * 1024)), 201);
  }
  const item = /^([^/]+)(?:\/(files|preview|parse|resume|pages|cancel|state|select|editors|duplicates|replace|prepare|scope)(?:\/([^/]+))?)?$/u.exec(suffix);
  if (item) {
    const [, id, operation, child] = item;
    if (!operation && req.method === 'GET') return respond(service.get(actor, tenant, id));
    if (operation === 'files' && child && req.method === 'PUT') {
      const source = await service.get(actor, tenant, id);
      requireValue(source.canEdit && source.files.some(f => f.id === child), 'MATERIAL_NOT_FOUND', '没有这个待上传文件。', 404);
      return respond(service.upload(actor, tenant, id, child, await fileBody(req, source.kind === 'pdf' ? materialLimits.pdfBytes : materialLimits.imageBytes)));
    }
    if (['files', 'preview'].includes(operation) && child && req.method === 'GET') {
      const data = await service.binary(actor, tenant, id, child, operation, query.has('revision') ? Number(query.get('revision')) : undefined, query.get('selection') ?? undefined);
      res.writeHead(200, { 'Content-Type': data.mimeType, 'Content-Length': data.bytes.length,
        'Content-Disposition': `${operation === 'preview' ? 'inline' : 'attachment'}; filename="material"; filename*=UTF-8''${encodeURIComponent(data.name)}`,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" });
      res.end(data.bytes); return true;
    }
    if (!child) {
      if(operation==='prepare'&&req.method==='POST')return respond(service.prepare(actor,tenant,id,await bodyOf(req)),202);
      if(operation==='scope'&&req.method==='POST')return respond(service.confirmScope(actor,tenant,id,await bodyOf(req)),202);
      if (operation === 'parse' && req.method === 'POST') return respond(service.start(actor, tenant, id, await bodyOf(req)), 202);
      if(operation==='resume'&&req.method==='POST')return respond(service.resume(actor,tenant,id,await bodyOf(req)),202);
      if (operation === 'pages' && req.method === 'PATCH') return respond(service.savePages(actor, tenant, id, await bodyOf(req, 2 * 1024 * 1024)));
      if (operation === 'cancel' && req.method === 'POST') return respond(service.cancel(actor, tenant, id));
      if (operation === 'state' && req.method === 'POST') return respond(service.changeState(actor, tenant, id, await bodyOf(req)));
      if (operation === 'select' && req.method === 'POST') return respond(service.select(actor, tenant, id, await bodyOf(req)), 201);
      if (operation === 'editors' && req.method === 'PUT') return respond(service.setEditors(actor, tenant, id, await bodyOf(req)));
      if (operation === 'duplicates' && req.method === 'GET') return respond(service.duplicates(actor, tenant, id));
      if (operation === 'replace' && req.method === 'POST') return respond(service.create(actor, tenant, await bodyOf(req, 128 * 1024), id), 201);
    }
  }
  throw fault('NOT_FOUND', '没有这个材料操作。', 404);
}
