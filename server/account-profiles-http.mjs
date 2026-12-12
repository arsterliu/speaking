import {requireValue} from './errors.mjs';
import {learningId} from './learning-context.mjs';
export async function accountProfilesHttp({req,res,path,login,profiles,family,selected,json,bodyOf,rate}){
 if(path==='/api/family-requests/mine'&&req.method==='GET'){json(res,await family.applications(login.actorId));return true;}
 const ownerReset=/^\/api\/platform\/tenants\/([^/]+)\/owner-password$/u.exec(path);
 if(ownerReset&&req.method==='POST'){await rate(req,'reset-owner',5,login.actorId);json(res,await profiles.resetOwner(login.actorId,learningId(ownerReset[1])));return true;}
 if(path==='/api/platform/tenants'&&req.method==='POST'){await rate(req,'provision-org',12,login.actorId);json(res,await profiles.createOrganization(login.actorId,await bodyOf(req)),201);return true;}
 if(path==='/api/family-requests/apply'&&req.method==='POST'){await rate(req,'family-apply',20,login.actorId);const input=await bodyOf(req);json(res,await family.apply(login.actorId,input.token,input));return true;}
 const match=/^\/api\/(org|teach|learn)\/([^/]+)\/(profiles|family-requests|voice-confirmation|voice-notice|class-setup)(?:\/([^/]+))?(?:\/(password|review))?$/u.exec(path);
 if(!match)return false;
 const [,area,tenant,resource,id,operation]=match;learningId(tenant);
 requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新。',409);
 const actor=login.actorId;
 if(resource==='class-setup'&&area==='org'&&!id&&req.method==='POST'){await rate(req,'class-setup',10,actor);json(res,await profiles.createClass(actor,tenant,await bodyOf(req)),201);return true;}
 if(resource==='profiles'){
   if(req.method==='GET'){json(res,id?await profiles.get(actor,tenant,learningId(id)):await profiles.list(actor,tenant,new URL(req.url,'http://local').searchParams.get('kind')||'student'));return true;}
   if(area==='org'&&!id&&req.method==='POST'){await rate(req,'provision-member',30,actor);const input=await bodyOf(req),{kind,...data}=input;json(res,await profiles.create(actor,tenant,kind,data),201);return true;}
   if(id&&!operation&&req.method==='PATCH'){json(res,await profiles.update(actor,tenant,learningId(id),await bodyOf(req)));return true;}
   if(area==='org'&&id&&operation==='password'&&req.method==='POST'){await rate(req,'reset-member',10,actor);json(res,await profiles.resetPassword(actor,tenant,learningId(id)));return true;}
 }
 if(resource==='voice-confirmation'&&area==='learn'&&!id&&req.method==='POST'){json(res,await profiles.confirmVoice(actor,tenant,await bodyOf(req)));return true;}
 if(resource==='family-requests'){
   if(area==='learn'){
     if(!id&&req.method==='GET'){json(res,await family.mine(actor,tenant));return true;}
     if(!id&&req.method==='POST'){await rate(req,'family-invite',15,actor);json(res,await family.create(actor,tenant),201);return true;}
     if(id&&req.method==='PATCH'){json(res,await family.decide(actor,tenant,id,await bodyOf(req)));return true;}
   }
   if(area==='org'){
     if(!id&&req.method==='GET'){json(res,await family.pending(actor,tenant));return true;}
     if(id&&operation==='review'&&req.method==='POST'){json(res,await family.review(actor,tenant,id,await bodyOf(req)));return true;}
   }
 }
 return false;
}
