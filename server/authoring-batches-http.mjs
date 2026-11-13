import { requireValue,fault } from './errors.mjs';
export async function authoringBatchesHttp({req,res,path,login,service,tenants,selected,json,bodyOf,rate}){
  const m=/^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/authoring-batches(?:\/(.*))?$/u.exec(path);if(!m)return false;
  const tenant=m[2]??m[3]??null,actor=login.actorId,suffix=m[4]??'';
  if(tenant){requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新。',409);const ctx=await tenants.getAccess(actor,tenant);requireValue((m[2]?['org_owner','org_admin']:['teacher']).some(r=>ctx.membership.roles.includes(r)),'BATCH_FORBIDDEN','当前身份不能进入这个工作台。',403);}
  if(!['GET','HEAD'].includes(req.method))await rate(req,'batch-write',40,actor);
  const reply=async p=>{json(res,await p);return true;};
  if(!suffix&&req.method==='GET')return reply(service.list(actor,tenant));
  if(suffix==='setup'&&req.method==='GET')return reply(service.setup(actor,tenant));
  if(suffix==='plans'&&req.method==='POST')return reply(service.createPlan(actor,tenant,await bodyOf(req,20000)));
  const artSettings=/^plans\/([^/]+)\/art-settings$/u.exec(suffix);
  if(artSettings&&req.method==='PUT')return reply(service.updateArtSettings(actor,tenant,artSettings[1],await bodyOf(req)));
  const plan=/^plans\/([^/]+)(?:\/(revise|adopt|batches|budget))?$/u.exec(suffix);
  if(plan){if(!plan[2]&&req.method==='GET')return reply(service.getPlan(actor,tenant,plan[1]));if(plan[2]==='budget'&&req.method==='PUT')return reply(service.updateBudget(actor,tenant,plan[1],await bodyOf(req)));if(plan[2]&&plan[2]!=='budget'&&req.method==='POST'){const methods={revise:'revisePlan',adopt:'adoptPlan',batches:'createBatch'};return reply(service[methods[plan[2]]](actor,tenant,plan[1],await bodyOf(req,20000)));}}
  const job=/^plans\/([^/]+)\/jobs\/([^/]+)\/(resume|cancel)$/u.exec(suffix);if(job&&req.method==='POST')return reply(service.jobAction(actor,tenant,job[1],job[2],await bodyOf(req),job[3]));
  const batch=/^batches\/([^/]+)(?:\/(cancel|courses\/([^/]+)\/resume))?$/u.exec(suffix);
  if(batch){if(!batch[2]&&req.method==='GET')return reply(service.getBatch(actor,tenant,batch[1]));if(batch[2]&&req.method==='POST')return reply(batch[3]?service.resumeCourse(actor,tenant,batch[1],batch[3],await bodyOf(req)):service.cancelBatch(actor,tenant,batch[1],await bodyOf(req)));}
  throw fault('NOT_FOUND','没有这个批量制作入口。',404);
}
