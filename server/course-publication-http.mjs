import { requireValue, fault } from './errors.mjs';

export async function publicationHttp({req,res,path,login,service,tenants,selected,json,bodyOf,rate}) {
  const match=/^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/content(?:\/(.*))?$/u.exec(path);if(!match)return false;
  const tenant=match[2]??match[3]??null,actor=login.actorId,suffix=match[4]??'';
  if(tenant){
    requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新页面。',409);
    const ctx=await tenants.getAccess(actor,tenant);requireValue((match[2]?['org_owner','org_admin']:['teacher']).some(r=>ctx.membership.roles.includes(r)),'CONTENT_FORBIDDEN','当前身份不能进入这个工作台。',403);
  }
  await service.access(actor,tenant);
  if(!['GET','HEAD'].includes(req.method))await rate(req,'content-workflow',40,actor);
  const respond=async promise=>{json(res,await promise);return true;};
  if(suffix==='access'&&req.method==='GET')return respond(service.access(actor,tenant));
  if(suffix==='reviews'&&req.method==='GET')return respond(service.queue(actor,tenant));
  if(suffix==='permissions'){
    if(req.method==='GET')return respond(service.permissions(actor,tenant));
    if(req.method==='PUT')return respond(service.setPermissions(actor,tenant,await bodyOf(req)));
  }
  if(suffix==='publications'&&req.method==='GET')return respond(service.publishedList(actor,tenant));
  const item=/^(drafts|publications)\/([^/]+)(?:\/(submit|withdraw|decide|publish|revision|editors|state|preview)(?:\/([^/]+))?)?$/u.exec(suffix);
  if(item){
    const [,kind,id,operation,child]=item;
    if(!operation&&req.method==='GET')return respond(kind==='drafts'?service.detail(actor,tenant,id):service.published(actor,tenant,id));
    if(operation==='preview'&&child&&req.method==='GET'){
      const image=await service.previewAsset(actor,tenant,id,child,kind==='publications');res.writeHead(200,{'Content-Type':image.mimeType,'Content-Length':image.bytes.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.end(image.bytes);return true;
    }
    if(!child&&req.method==='POST'){
      const body=await bodyOf(req);
      if(kind==='drafts'&&['submit','withdraw','decide','publish','editors'].includes(operation))return respond(service[operation](actor,tenant,id,body));
      if(kind==='drafts'&&operation==='revision')return respond(service.createRevision(actor,tenant,id,body));
      if(kind==='publications'&&operation==='state')return respond(service.changeState(actor,tenant,id,body));
    }
  }
  throw fault('NOT_FOUND','没有这个内容审核入口。',404);
}
