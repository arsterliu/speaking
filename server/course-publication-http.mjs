import { requireValue, fault } from './errors.mjs';
import {artContains} from './course-art-manifest.mjs';

export async function publicationHttp({req,res,path,login,service,art,tenants,selected,json,bodyOf,rate}) {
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
  if(suffix==='reviews'&&req.method==='GET'){
    const query=new URL(req.url,'http://localhost').searchParams;
    return respond(service.queue(actor,tenant,{status:query.get('status')??'all',search:query.get('search')??'',offset:Number(query.get('offset')??0)}));
  }
  if(suffix==='permissions'){
    if(req.method==='GET')return respond(service.permissions(actor,tenant));
    if(req.method==='PUT')return respond(service.setPermissions(actor,tenant,await bodyOf(req)));
  }
  if(suffix==='publications'&&req.method==='GET')return respond(service.publishedList(actor,tenant));
  const refill=/^publications\/([^/]+)\/speech-refill$/u.exec(suffix);
  if(refill&&req.method==='POST')return respond(service.refillSpeech(actor,tenant,refill[1],await bodyOf(req)));
  if(refill&&req.method==='GET')return respond(service.speechProgress(actor,tenant,refill[1]));
  const inspection=/^publications\/([^/]+)\/speech-check$/u.exec(suffix);
  if(inspection&&req.method==='GET'){
    await rate(req,'content-speech-check',20,actor);
    return respond(service.inspectSpeech(actor,tenant,inspection[1]));
  }
  const picture=/^publications\/([^/]+)\/images\/([^/]+)$/u.exec(suffix);
  if(picture&&req.method==='GET'){
    const d=await service.published(actor,tenant,picture[1]);
    requireValue(Object.values(d.art?.activities??{}).some(a=>artContains(a,picture[2])),'ART_NOT_FOUND','图片不存在或不可访问。',404);
    const image=await art.readStoredAsset(picture[2]);res.writeHead(200,{'Content-Type':image.mimeType,'Content-Length':image.bytes.length,'Cache-Control':'no-store'});res.end(image.bytes);return true;
  }
  const item=/^(drafts|publications)\/([^/]+)(?:\/(submit|withdraw|decide|publish|confirm-use|revision|editors|state|preview)(?:\/([^/]+))?)?$/u.exec(suffix);
  if(item){
    const [,kind,id,operation,child]=item;
    if(!operation&&req.method==='GET')return respond(kind==='drafts'?service.detail(actor,tenant,id):service.published(actor,tenant,id));
    if(operation==='preview'&&child&&req.method==='GET'){
      const image=await service.previewAsset(actor,tenant,id,child,kind==='publications');res.writeHead(200,{'Content-Type':image.mimeType,'Content-Length':image.bytes.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.end(image.bytes);return true;
    }
    if(!child&&req.method==='POST'){
      const body=await bodyOf(req);
      if(kind==='drafts'&&operation==='confirm-use')return respond(service.confirmUse(actor,tenant,id,body));
      if(kind==='drafts'&&['submit','withdraw','decide','publish','editors'].includes(operation))return respond(service[operation](actor,tenant,id,body));
      if(kind==='drafts'&&operation==='revision')return respond(service.createRevision(actor,tenant,id,body));
      if(kind==='publications'&&operation==='state')return respond(service.changeState(actor,tenant,id,body));
    }
  }
  throw fault('NOT_FOUND','没有这个内容审核入口。',404);
}
