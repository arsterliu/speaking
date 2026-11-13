import {requireValue,fault} from './errors.mjs';
export async function speechHttp({req,res,path,baseURL,login,settings,preview,tenants,selected,json,bodyOf,rate}){
  const m=/^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/speech(?:\/(.*))?$/u.exec(path);if(!m)return false;
  const actor=login.actorId,tenant=m[2]??m[3]??null,suffix=m[4]??'';
  if(tenant){requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新。',409);const ctx=await tenants.getAccess(actor,tenant);requireValue((m[2]?['org_owner','org_admin']:['teacher']).some(r=>ctx.membership.roles.includes(r)),'CONTENT_FORBIDDEN','当前身份不能管理声音。',403);}
  if(!['GET','HEAD'].includes(req.method))await rate(req,'speech-settings',30,actor);
  const send=async p=>{json(res,await p);return true;};
  if(suffix==='catalog'&&req.method==='GET')return send(settings.catalog(actor,tenant,new URL(req.url,baseURL).searchParams.get('draftId')));
  if(suffix==='settings'&&tenant===null){if(req.method==='GET')return send(settings.getSettings(actor));if(req.method==='PUT')return send(settings.saveSettings(actor,await bodyOf(req,16384)));}
  const draft=/^drafts\/([^/]+)$/u.exec(suffix);
  if(draft){if(req.method==='GET')return send(settings.getDraft(actor,tenant,draft[1]));if(req.method==='PUT')return send(settings.saveDraft(actor,tenant,draft[1],await bodyOf(req,16384)));}
  if(suffix==='previews'&&req.method==='POST')return send(preview.start(actor,tenant,await bodyOf(req,4096)));
  const sample=/^previews\/([^/]+)(\/audio)?$/u.exec(suffix);
  if(sample&&req.method==='GET'){if(!sample[2])return send(preview.status(actor,tenant,sample[1]));const audio=await preview.audio(actor,tenant,sample[1]);res.writeHead(200,{'Content-Type':audio.mimeType,'Content-Length':audio.bytes.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});res.end(audio.bytes);return true;}
  throw fault('NOT_FOUND','没有这个声音设置入口。',404);
}
