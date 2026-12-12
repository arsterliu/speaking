import {randomUUID,randomBytes} from 'node:crypto';
import {hashPassword} from 'better-auth/crypto';
import {createTenantService} from './tenant-service.mjs';
import {passwordIdentityIssuer,loginName} from './account-auth.mjs';
import {requireValue,fault} from './errors.mjs';
import {recordingNoticeVersion,createTeachingService} from './teaching-service.mjs';
import {within, learningId, learningAudit} from './learning-context.mjs';

const text=(v,max=80,optional=false)=>{requireValue(typeof v==='string'&&v.length<=max&&!/[\u0000-\u001f\u007f]/u.test(v)&&(optional||v.trim()),'INVALID_INPUT','请填写有效且长度合适的资料。');return v.trim();};
const phone=v=>{requireValue(/^1[3-9]\d{9}$/u.test(v),'INVALID_PHONE','请填写有效的 11 位手机号。');return v;};
const shape=(input,keys)=>requireValue(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).every(k=>keys.includes(k)),'INVALID_INPUT','包含不允许修改的资料字段。');
export function createAccountProfiles(database,{now=Date.now}={}){
 const tenants=tx=>createTenantService(within(tx),{now});
 const transaction=async work=>{try{return await database.transaction(work);}catch(e){if(e.code==='23505')throw fault('PROFILE_EXISTS','手机号、工号或学号已使用，请核对已有档案。',409);throw e;}};
 async function access(tx,actor,tenant,manage=false){await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);const ctx=await tenants(tx).getAccess(actor,tenant);if(manage)requireValue(ctx.membership.roles.some(r=>['org_owner','org_admin'].includes(r)),'PROFILE_FORBIDDEN','需要本机构管理权限。',403);return ctx;}
 const available=ctx=>requireValue(ctx.serviceAvailable,'INSTITUTION_UNAVAILABLE','机构服务暂不可用。',403);
 async function credentials(tx,name,contact,kind){
   const uid=randomUUID(),accountId=randomUUID(),username=kind+'_'+randomBytes(8).toString('hex'),password=randomBytes(18).toString('base64url');
   await tx.query(`INSERT INTO speaking.auth_users(id,name,email,"emailVerified",username,"displayUsername") VALUES($1,$2,$3,false,$4,$4)`,[uid,name,username+'@accounts.speaking.invalid',username]);
   await tx.query(`INSERT INTO speaking.auth_credentials(id,"accountId","providerId","userId",password,"updatedAt") VALUES($1,$2,'credential',$2,$3,now())`,[randomUUID(),uid,await hashPassword(password)]);
   await tx.query('INSERT INTO speaking.accounts(id,auth_issuer,auth_subject) VALUES($1,$2,$3)',[accountId,passwordIdentityIssuer,uid]);
   await tx.query('INSERT INTO speaking.account_contacts(user_id,phone,must_change_password) VALUES($1,$2,true)',[accountId,contact||null]);
   return {userId:accountId,username,login:contact||username,temporaryPassword:password};
 }
 async function rows(tx,tenant){return (await tx.query(`SELECT m.id,m.user_id,m.display_name,m.status,a.status AS account_status,u.username,
 ARRAY(SELECT role FROM speaking.membership_roles r WHERE r.tenant_id=m.tenant_id AND r.membership_id=m.id) AS roles,
 s.student_number,s.grade,s.nickname,t.phone,t.display_name AS teaching_name,t.employee_number,t.bio
 FROM speaking.memberships m JOIN speaking.accounts a ON a.id=m.user_id LEFT JOIN speaking.auth_users u ON a.auth_subject=u.id AND a.auth_issuer=$2
 LEFT JOIN speaking.student_profiles s ON s.tenant_id=m.tenant_id AND s.membership_id=m.id
 LEFT JOIN speaking.teacher_profiles t ON t.tenant_id=m.tenant_id AND t.membership_id=m.id WHERE m.tenant_id=$1 ORDER BY m.created_at,m.id`,[tenant,passwordIdentityIssuer])).rows;}
 async function visible(tx,ctx,row){
   if(ctx.membership.roles.some(r=>['org_owner','org_admin'].includes(r))||ctx.membership.id===row.id)return;
   requireValue(ctx.membership.roles.includes('teacher')&&row.roles.includes('student')&&(await tx.query(`SELECT 1 FROM speaking.class_teachers t JOIN speaking.class_enrollments e ON e.tenant_id=t.tenant_id AND e.class_id=t.class_id JOIN speaking.classes c ON c.tenant_id=t.tenant_id AND c.id=t.class_id WHERE t.tenant_id=$1 AND t.membership_id=$2 AND e.membership_id=$3 AND t.status='active' AND e.status='active' AND c.status='active'`,[ctx.tenant.id,ctx.membership.id,row.id])).rows.length,'PROFILE_NOT_FOUND','档案不存在或不在可见范围内。',404);
 }
 async function dto(tx,tenant,r){
   const classes=(await tx.query(`SELECT c.id,c.name,ARRAY(SELECT m.display_name FROM speaking.class_teachers t JOIN speaking.memberships m ON m.tenant_id=t.tenant_id AND m.id=t.membership_id WHERE t.tenant_id=c.tenant_id AND t.class_id=c.id AND t.status='active') AS teachers FROM speaking.classes c WHERE c.tenant_id=$1 AND c.status='active' AND (EXISTS(SELECT 1 FROM speaking.class_enrollments e WHERE e.tenant_id=c.tenant_id AND e.class_id=c.id AND e.membership_id=$2 AND e.status='active') OR EXISTS(SELECT 1 FROM speaking.class_teachers t WHERE t.tenant_id=c.tenant_id AND t.class_id=c.id AND t.membership_id=$2 AND t.status='active'))`,[tenant,r.id])).rows;
   return {id:r.id,name:r.display_name,status:r.status,accountStatus:r.account_status,roles:r.roles,username:r.username,phone:r.phone||'',displayName:r.teaching_name||'',employeeNumber:r.employee_number||'',bio:r.bio||'',studentNumber:r.student_number||'',grade:r.grade||'',nickname:r.nickname||'',classes};
 }
 const service={
   resetOwner:(actor,tenant)=>transaction(async tx=>{
     requireValue(await tenants(tx).isPlatformAdmin(actor),'PLATFORM_FORBIDDEN','需要平台管理员处理负责人账号恢复。',403);
     await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[learningId(tenant)]);
     const r=(await rows(tx,tenant)).find(r=>r.roles.includes('org_owner'));requireValue(r,'PROFILE_NOT_FOUND','负责人不存在。',404);
     requireValue(!(await tx.query('SELECT 1 FROM speaking.platform_roles WHERE user_id=$1',[r.user_id])).rows.length,'PROFILE_FORBIDDEN','平台管理员账号请使用部署恢复流程。',403);
     const a=(await tx.query('SELECT auth_subject,auth_issuer FROM speaking.accounts WHERE id=$1',[r.user_id])).rows[0];requireValue(a.auth_issuer===passwordIdentityIssuer,'PROFILE_FORBIDDEN','此账号使用外部身份登录。',409);
     const password=randomBytes(18).toString('base64url');await tx.query(`UPDATE speaking.auth_credentials SET password=$2,"updatedAt"=now() WHERE "userId"=$1 AND "providerId"='credential'`,[a.auth_subject,await hashPassword(password)]);
     await tx.query('DELETE FROM speaking.auth_sessions WHERE "userId"=$1',[a.auth_subject]);await tx.query('INSERT INTO speaking.account_contacts(user_id,must_change_password) VALUES($1,true) ON CONFLICT(user_id) DO UPDATE SET must_change_password=true',[r.user_id]);await learningAudit(tx,actor,tenant,'account.owner_password_reset',r.id);return {login:r.phone||r.username,temporaryPassword:password};
   }),
   createClass:(actor,tenant,input)=>transaction(async tx=>{
     available(await access(tx,actor,tenant,true));shape(input,['name','teacherId','studentNames']);
     requireValue(Array.isArray(input.studentNames)&&input.studentNames.length<=20&&input.studentNames.every(n=>typeof n==='string'&&n.trim().length>0&&n.length<=80),'INVALID_INPUT','每次最多建立 20 位学生档案，每行填写一位学生姓名。');
     const teaching=createTeachingService(within(tx),{now}),group=await teaching.createClass(actor,tenant,{name:text(input.name)});
     await teaching.setRelationship(actor,tenant,group.id,'teachers',{membershipId:learningId(input.teacherId),status:'active'});
     const accounts=[];for(const name of input.studentNames){const created=await createAccountProfiles(within(tx),{now}).create(actor,tenant,'student',{name});await teaching.setRelationship(actor,tenant,group.id,'students',{membershipId:created.profile.id,status:'active'});accounts.push({name,...created.credentials});}
     return {group,accounts};
   }),
   resolveLogin:async value=>{const v=typeof value==='string'?value.trim():'';if(!/^1[3-9]\d{9}$/u.test(v))return loginName(v);const row=(await database.query(`SELECT u.username FROM speaking.account_contacts c JOIN speaking.accounts a ON a.id=c.user_id JOIN speaking.auth_users u ON u.id=a.auth_subject AND a.auth_issuer=$2 WHERE c.phone=$1`,[v,passwordIdentityIssuer])).rows[0];return row?.username||'unknown_phone_account';},
   passwordRequired:async actor=>(await database.query('SELECT must_change_password FROM speaking.account_contacts WHERE user_id=$1',[actor])).rows[0]?.must_change_password===true,
   passwordChanged:actor=>database.query('UPDATE speaking.account_contacts SET must_change_password=false WHERE user_id=$1',[actor]),
   createOrganization:(actor,input)=>transaction(async tx=>{
     requireValue(await tenants(tx).isPlatformAdmin(actor),'PLATFORM_FORBIDDEN','需要平台管理权限。',403);shape(input,['name','ownerName','ownerPhone']);
     const name=text(input.name),ownerName=text(input.ownerName),ownerPhone=phone(input.ownerPhone);
     const account=await credentials(tx,ownerName,ownerPhone,'owner');
     const result=await tenants(tx).createTenant(actor,{slug:'org-'+randomBytes(6).toString('hex'),name,ownerUserId:account.userId,ownerDisplayName:ownerName,status:'active',serviceUntil:null});
     await tx.query('UPDATE speaking.tenants SET owner_phone=$2 WHERE id=$1',[result.tenant.id,ownerPhone]);
     await tx.query('INSERT INTO speaking.teacher_profiles(tenant_id,membership_id,phone) VALUES($1,$2,$3)',[result.tenant.id,result.owner.id,ownerPhone]);
     return {tenant:result.tenant,credentials:{login:account.login,temporaryPassword:account.temporaryPassword}};
   }),
   list:(actor,tenant,kind)=>transaction(async tx=>{const ctx=await access(tx,actor,tenant);const out=[];for(const r of await rows(tx,tenant)){if(!r.roles.includes(kind)&&!(kind==='teacher'&&r.roles.includes('org_owner')))continue;try{await visible(tx,ctx,r);}catch(e){if(e.code==='PROFILE_NOT_FOUND')continue;throw e;}out.push(await dto(tx,tenant,r));}return out;}),
   get:(actor,tenant,id)=>transaction(async tx=>{const ctx=await access(tx,actor,tenant),r=(await rows(tx,tenant)).find(r=>r.id===id);requireValue(r,'PROFILE_NOT_FOUND','档案不存在。',404);await visible(tx,ctx,r);return dto(tx,tenant,r);}),
   create:(actor,tenant,kind,input)=>transaction(async tx=>{
     const ctx=await access(tx,actor,tenant,true);available(ctx);requireValue(['teacher','student'].includes(kind),'INVALID_INPUT','账号类型无效。');
     shape(input,['name','phone','displayName','employeeNumber','bio','nickname','grade','studentNumber']);const name=text(input.name),contact=kind==='teacher'?phone(input.phone):null;
     const account=await credentials(tx,name,contact,kind==='teacher'?'teacher':'student');
     const member=await tenants(tx).addMember(actor,tenant,{userId:account.userId,displayName:name,roles:[kind]});
     await save(tx,tenant,member.id,kind,{...input,name});
     await learningAudit(tx,actor,tenant,'profile.created',member.id,{kind});return {profile:await dto(tx,tenant,(await rows(tx,tenant)).find(r=>r.id===member.id)),credentials:{login:account.login,temporaryPassword:account.temporaryPassword}};
   }),
   update:(actor,tenant,id,input)=>transaction(async tx=>{
     const ctx=await access(tx,actor,tenant),r=(await rows(tx,tenant)).find(r=>r.id===id);requireValue(r,'PROFILE_NOT_FOUND','档案不存在。',404);await visible(tx,ctx,r);available(ctx);
     const manager=ctx.membership.roles.some(r=>['org_owner','org_admin'].includes(r)),student=r.roles.includes('student');
     requireValue(manager||ctx.membership.id===id,'PROFILE_FORBIDDEN','只能编辑自己的展示资料。',403);
     requireValue(!manager||ctx.membership.id===id||ctx.membership.roles.includes('org_owner')||!r.roles.some(role=>['org_owner','org_admin'].includes(role)),
       'PROFILE_FORBIDDEN','只有负责人可以修改其他管理人员的资料。',403);
     shape(input,manager?(student?['name','nickname','grade','studentNumber']:['name','phone','displayName','employeeNumber','bio']):student?['nickname']:['displayName','bio']);
     const old=await dto(tx,tenant,r),next={...old,...input};
     if(!student&&manager){const contact=phone(next.phone);if(contact!==old.phone)requireValue(!(await tx.query("SELECT 1 FROM speaking.memberships WHERE user_id=$1 AND tenant_id<>$2 UNION ALL SELECT 1 FROM speaking.platform_roles WHERE user_id=$1 UNION ALL SELECT 1 FROM speaking.guardian_links WHERE guardian_user_id=$1 AND status='active'",[r.user_id,tenant])).rows.length,'ACCOUNT_SHARED','跨机构、平台或家长账号的登录手机须统一维护，请联系平台支持。',409);await tx.query('INSERT INTO speaking.account_contacts(user_id,phone) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET phone=EXCLUDED.phone',[r.user_id,contact]);if(r.roles.includes('org_owner'))await tx.query('UPDATE speaking.tenants SET owner_phone=$2 WHERE id=$1',[tenant,contact]);}
     await save(tx,tenant,id,student?'student':'teacher',next);await learningAudit(tx,actor,tenant,'profile.updated',id,{fields:Object.keys(input)});return dto(tx,tenant,(await rows(tx,tenant)).find(r=>r.id===id));
   }),
   resetPassword:(actor,tenant,id)=>transaction(async tx=>{
     const ctx=await access(tx,actor,tenant,true);available(ctx);const r=(await rows(tx,tenant)).find(r=>r.id===id);requireValue(r&&!r.roles.includes('org_owner')&&r.id!==ctx.membership.id,'PROFILE_FORBIDDEN','不能在这里重置负责人或自己的密码。',403);
     requireValue(ctx.membership.roles.includes('org_owner')||!r.roles.includes('org_admin'),'PROFILE_FORBIDDEN','只有负责人可重置教务账号。',403);
     requireValue(!(await tx.query("SELECT 1 FROM speaking.memberships WHERE user_id=$1 AND tenant_id<>$2 UNION ALL SELECT 1 FROM speaking.platform_roles WHERE user_id=$1 UNION ALL SELECT 1 FROM speaking.guardian_links WHERE guardian_user_id=$1 AND status='active'",[r.user_id,tenant])).rows.length,'ACCOUNT_SHARED','此账号还有其他机构或家长身份，请使用本人密码恢复流程。',409);
     const a=(await tx.query('SELECT auth_subject,auth_issuer FROM speaking.accounts WHERE id=$1',[r.user_id])).rows[0];requireValue(a.auth_issuer===passwordIdentityIssuer,'PROFILE_FORBIDDEN','此账号使用外部身份登录。',409);
     const password=randomBytes(18).toString('base64url');await tx.query(`UPDATE speaking.auth_credentials SET password=$2,"updatedAt"=now() WHERE "userId"=$1 AND "providerId"='credential'`,[a.auth_subject,await hashPassword(password)]);
     await tx.query('DELETE FROM speaking.auth_sessions WHERE "userId"=$1',[a.auth_subject]);await tx.query('INSERT INTO speaking.account_contacts(user_id,must_change_password) VALUES($1,true) ON CONFLICT(user_id) DO UPDATE SET must_change_password=true',[r.user_id]);await learningAudit(tx,actor,tenant,'account.password_reset',id);return {login:r.phone||r.username,temporaryPassword:password};
   }),
   confirmVoice:(actor,tenant,input)=>transaction(async tx=>{
     const ctx=await access(tx,actor,tenant);available(ctx);requireValue(ctx.membership.roles.includes('student'),'PROFILE_FORBIDDEN','请从学生账号完成首次确认。',403);
     shape(input,['noticeVersion','confirmed','source']);requireValue(input.confirmed===true&&input.noticeVersion===recordingNoticeVersion&&['guardian','adult_self'].includes(input.source),'INVALID_AUTHORIZATION','请阅读当前语音用途说明并确认身份。');
     const student=ctx.membership.id;await tx.query('INSERT INTO speaking.student_profiles(tenant_id,membership_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenant,student]);
     await tx.query("UPDATE speaking.recording_authorizations SET status='superseded' WHERE tenant_id=$1 AND student_membership_id=$2 AND status='active'",[tenant,student]);
     await tx.query(`INSERT INTO speaking.recording_authorizations(id,tenant_id,student_membership_id,purpose,notice_version,source,evidence_reference,granted_at,expires_at,recorded_by) VALUES($1,$2,$3,'speech_practice',$4,$5,$6,$7,$8,$9)`,[randomUUID(),tenant,student,recordingNoticeVersion,input.source,'student-device-confirmation:'+randomUUID(),new Date(now()),new Date(now()+365*86400000),actor]);
     await learningAudit(tx,actor,tenant,'student.voice_notice_confirmed',student,{noticeVersion:recordingNoticeVersion,source:input.source,channel:'student_device',identityVerification:'account_attestation'});return {ok:true};
   })
 };
 async function save(tx,tenant,id,kind,v){
   await tx.query('UPDATE speaking.memberships SET display_name=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2',[tenant,id,text(v.name)]);
   if(kind==='student')await tx.query(`INSERT INTO speaking.student_profiles(tenant_id,membership_id,student_number,grade,nickname) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,membership_id) DO UPDATE SET student_number=EXCLUDED.student_number,grade=EXCLUDED.grade,nickname=EXCLUDED.nickname,updated_at=now()`,[tenant,id,text(v.studentNumber??'',32,true)||null,text(v.grade??'',40,true),text(v.nickname??'',40,true)]);
   else await tx.query(`INSERT INTO speaking.teacher_profiles(tenant_id,membership_id,phone,display_name,employee_number,bio) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,membership_id) DO UPDATE SET phone=EXCLUDED.phone,display_name=EXCLUDED.display_name,employee_number=EXCLUDED.employee_number,bio=EXCLUDED.bio`,[tenant,id,v.phone?phone(v.phone):'',text(v.displayName??'',80,true),text(v.employeeNumber??'',32,true)||null,text(v.bio??'',300,true)]);
 }
 return service;
}
