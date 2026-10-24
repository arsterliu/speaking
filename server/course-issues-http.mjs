import { requireValue,fault } from './errors.mjs';
export async function courseIssuesHttp({req,res,path,login,service,tenants,selected,json,bodyOf,rate}){
  const match=/^\/api\/(platform|org\/([^/]+)|teach\/([^/]+))\/course-issues(?:\/([^/]+)(?:\/(claim|supplement|requestEvidence|revision|verification|verify|noChange|reopen|read))?)?$/u.exec(path);if(!match)return false;
  const tenant=match[2]??match[3]??null,id=match[4],action=match[5],actor=login.actorId;
  if(tenant){requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新。',409);const ctx=await tenants.getAccess(actor,tenant);requireValue((match[2]?['org_owner','org_admin']:['teacher']).some(role=>ctx.membership.roles.includes(role)),'ISSUE_FORBIDDEN','需要教学工作台身份。',403);}
  if(!['GET','HEAD'].includes(req.method))await rate(req,'course-issues',40,actor);
  let result;
  if(!id&&req.method==='GET')result=await service.list(actor,tenant);
  else if(!id&&req.method==='POST')result=await service.create(actor,tenant,await bodyOf(req));
  else if(id&&!action&&req.method==='GET')result=await service.detail(actor,tenant,id);
  else if(id&&action&&req.method==='POST')result=await service[action](actor,tenant,id,await bodyOf(req));
  else throw fault('NOT_FOUND','没有这个课程问题入口。',404);
  json(res,result);return true;
}
