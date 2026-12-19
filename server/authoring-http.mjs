import {packageLimit} from './course-package-archive.mjs';
import {requireValue,fault} from './errors.mjs';
export async function authoringWorkflowSample() {
  const sources=[{id:'page-1',kind:'self-authored',page:1}];
  const requirements={ageNotes:'小学三至四年级',abilityNotes:'能理解简单现在进行时，需要练习主动提问。',goal:'描述机器人动作，主动询问电话伙伴在哪里和在做什么。',minutes:10};
  return {
    kind:'platform-course-workflow-v3',
    input:{ sources, requirements, pages:[{
      sourceId:'page-1',
      text:'Self-authored source fact: The robot is drawing. Explicit teaching simulation for the phone dialogue: The partner is in the classroom. The partner is reading. These partner details are simulated teaching information, not source facts.',
      hasImage:false,
    }] },
    images:[],
  };
}
export async function authoringHttp({ req, res, path, login, service, art, packages, models, tenants, selected, json, bodyOf, rate }) {
  if (/^\/api\/platform\/authoring-models(?:\/|$)/u.test(path)) {
    const suffix = path.slice('/api/platform/authoring-models'.length).replace(/^\//u, '');
    // Models service independently checks platform access for every operation.
    const respond = async promise => { json(res, await promise); return true; };
    if (!['GET','HEAD'].includes(req.method)) await rate(req, 'authoring-config', 30, login.actorId);
    if (!suffix && req.method === 'GET') return respond(models.list(login.actorId));
    if (!suffix && req.method === 'POST') return respond(models.save(login.actorId, await bodyOf(req)));
    if (/^[0-9a-f-]{36}$/iu.test(suffix) && req.method === 'PUT') return respond(models.edit(login.actorId,suffix,await bodyOf(req)));
    if (suffix === 'policy' && req.method === 'PUT') return respond(models.updatePolicy(login.actorId, await bodyOf(req)));
    if (suffix === 'usage' && req.method === 'GET') return respond(models.usage(login.actorId));
    const timeout=/^([^/]+)\/timeout$/u.exec(suffix);
    if(timeout&&req.method==='PUT')return respond(models.setTimeoutSeconds(login.actorId,timeout[1],await bodyOf(req)));
    const imageTest=/^image-tests\/([^/]+)$/u.exec(suffix);
    if(imageTest&&req.method==='GET')return respond(models.imageTestStatus(login.actorId,imageTest[1]));
    const imageStart=/^([^/]+)\/validate-image$/u.exec(suffix);
    if(imageStart&&req.method==='POST')return respond(models.validateImage(login.actorId,imageStart[1],await bodyOf(req)));
    const workflow=/^workflow-tests\/([^/]+)$/u.exec(suffix);
    if(workflow&&req.method==='GET')return respond(models.workflowStatus(login.actorId,workflow[1]));
    const workflowStart=/^([^/]+)\/validate-workflow$/u.exec(suffix);
    if(workflowStart&&req.method==='POST'){
      await models.list(login.actorId);
      const input=await bodyOf(req),sample=await authoringWorkflowSample();
      return respond(models.validateWorkflow(login.actorId,workflowStart[1],input,sample));
    }
    const reconcile = /^usage\/([^/]+)\/reconcile$/u.exec(suffix);
    if(reconcile && req.method==='POST') return respond(models.reconcile(login.actorId,reconcile[1],await bodyOf(req)));
    const item = /^([^/]+)\/(activate|revoke)$/u.exec(suffix);
    if (item && req.method === 'POST') {
      const input = await bodyOf(req);
      if (item[2] === 'revoke') return respond(models.revoke(login.actorId, item[1]));
      return respond(models.activate(login.actorId, item[1], input.purpose));
    }
    throw fault('NOT_FOUND', '没有这个模型配置入口。', 404);
  }
  const match = /^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/authoring(?:\/(.*))?$/u.exec(path); if (!match) return false;
  const tenant = match[2] ?? match[3] ?? null, actor = login.actorId, suffix = match[4] ?? '';
  if (tenant) {
    requireValue(await selected(login) === tenant && req.headers['x-tenant-id'] === tenant, 'TENANT_SELECTION_CHANGED', '当前机构已切换，请刷新页面。', 409);
    const ctx = await tenants.getAccess(actor, tenant);
    requireValue((match[2] ? ['org_owner','org_admin'] : ['teacher']).some(role => ctx.membership.roles.includes(role)), 'AUTHORING_FORBIDDEN', '当前身份不能进入这个工作台。', 403);
  }
  const d = /^drafts\/([^/]+)(?:\/(preview))?$/u.exec(suffix);
  let previewInput;
  if(d?.[2]&&req.method==='POST') {
    previewInput=await bodyOf(req,12*1024*1024);
    // The simulation transports status/access reads through POST. Background
    // polling must not exhaust the budget used by creation and student turns.
    const reading=Boolean(previewInput?.previewId)&&['get','access'].includes(previewInput.action??'get');
    await rate(req,reading?'authoring-preview-read':'authoring-write',reading?180:40,actor);
  }else if (!['GET','HEAD'].includes(req.method)) await rate(req, suffix.includes('/art')?'authoring-art-write':'authoring-write', suffix.includes('/art')?120:40, actor);
  const respond = async (promise, status = 200) => { json(res, await promise, status); return true; };
  if(suffix.startsWith('packages/')&&req.method==='POST'){
    const params=new URL(req.url,'http://localhost').searchParams;
    if(suffix==='packages/export'){
      const input=await bodyOf(req,1024);
      const bytes=await packages.export(actor,tenant,input.id,input.include===true);
      res.writeHead(200,{'Content-Type':'application/zip','Content-Length':bytes.length,'Content-Disposition':'attachment; filename="course.zip"','Cache-Control':'no-store'});
      res.end(bytes);return true;
    }
    if(['packages/check','packages/import'].includes(suffix)){
      requireValue(req.headers['content-type']==='application/octet-stream','COURSE_PACKAGE_INVALID','请上传课程包文件。');
      let size=0;
      const chunks=[];
      for await(const chunk of req){
        size+=chunk.length;
        requireValue(size<=packageLimit,'COURSE_PACKAGE_LIMIT','课程包不能超过 160 MB。',413);
        chunks.push(chunk);
      }
      const confirmation=suffix==='packages/import'?{token:params.get('token'),replace:params.getAll('replace')}:null;
      return respond(packages.transfer(actor,tenant,Buffer.concat(chunks),confirmation));
    }
  }
  const artRoute=/^drafts\/([^/]+)\/art(?:\/assets\/([^/]+))?$/u.exec(suffix);
  if(artRoute){
    if(artRoute[2]&&req.method==='GET'){const value=await art.asset(actor,tenant,artRoute[1],artRoute[2]);res.writeHead(200,{'Content-Type':value.mimeType,'Content-Length':value.bytes.length,'Cache-Control':'no-store'});res.end(value.bytes);return true;}
    if(!artRoute[2]&&req.method==='GET')return respond(art.get(actor,tenant,artRoute[1]));
    if(!artRoute[2]&&req.method==='POST')return respond(art.action(actor,tenant,artRoute[1],await bodyOf(req,28*1024*1024)));
  }
  if (!suffix && req.method === 'GET') return respond(service.list(actor, tenant));
  if (!suffix && req.method === 'POST') return respond(service.create(actor, tenant, await bodyOf(req, 16384)), 202);
  const item = /^([^/]+)(?:\/(resume|cancel|adopt|budget))?$/u.exec(suffix);
  if (item) {
    if (!item[2] && req.method === 'GET') return respond(service.get(actor, tenant, item[1]));
    if (item[2]==='budget' && req.method==='PUT') return respond(service.updateBudget(actor,tenant,item[1],await bodyOf(req)));
    if (item[2] && item[2]!=='budget' && req.method === 'POST') return respond(service[item[2]](actor, tenant, item[1], await bodyOf(req)));
  }
  if (d && !d[2] && req.method === 'GET') return respond(service.getDraft(actor, tenant, d[1]));
  if (d && d[2] && req.method === 'GET') return respond(service.previewStatus(actor, tenant, d[1]));
  if (d && d[2] && req.method === 'POST') return respond(service.preview(actor, tenant, d[1], previewInput));
  const media=/^drafts\/([^/]+)\/previews\/([^/]+)\/media\/([^/]+)$/u.exec(suffix);
  if(media&&req.method==='GET'){
    const value=await service.previewMedia(actor,tenant,media[1],media[2],media[3]);
    res.writeHead(200,{'Content-Type':value.mimeType,'Content-Length':value.bytes.length,'Cache-Control':'no-store'});res.end(value.bytes);return true;
  }
  throw fault('NOT_FOUND', '没有这个课程制作入口。', 404);
}
