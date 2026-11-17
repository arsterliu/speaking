import test from 'node:test';
import assert from 'node:assert/strict';
import {accountFixture} from './helpers/accounts.mjs';
import {createAccountProfiles} from '../server/account-profiles.mjs';
import {createGuardianLinks} from '../server/guardian-links.mjs';
import {seedLearning} from './helpers/learning.mjs';

test('教务不能通过档案修改负责人或其他教务的登录资料，普通教师仍可管理',async t=>{
 const f=await accountFixture(t),p=createAccountProfiles(f.database);
 const owner=(await f.tenants.getAccess(f.owner.id,f.alpha.id)).membership;
 await p.update(f.owner.id,f.alpha.id,owner.id,{phone:'13800000101'});
 const admin=await f.account('qa_admin'),peer=await f.account('qa_admin_peer');
 await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:admin.id,displayName:'教务',roles:['org_admin']});
 const peerMember=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:peer.id,displayName:'兼任教师的教务',roles:['org_admin','teacher']});
 await p.update(f.owner.id,f.alpha.id,peerMember.id,{phone:'13800000102'});
 for(const id of [owner.id,peerMember.id])await assert.rejects(p.update(admin.id,f.alpha.id,id,{phone:'13800000103'}),e=>e.code==='PROFILE_FORBIDDEN');
 assert.equal((await p.get(f.owner.id,f.alpha.id,owner.id)).phone,'13800000101');
 assert.equal((await p.get(f.owner.id,f.alpha.id,peerMember.id)).phone,'13800000102');
 assert.equal((await p.update(admin.id,f.alpha.id,f.teacherMember.id,{phone:'13800000104',name:'任教老师'})).name,'任教老师');
 assert.equal((await p.update(peer.id,f.alpha.id,peerMember.id,{bio:'自己的简介'})).bio,'自己的简介');
});

test('机构修改登录手机不能影响兼有家长身份的账号',async t=>{
 const f=await accountFixture(t),l=await seedLearning(f);t.after(()=>l.learning.close());
 const p=createAccountProfiles(f.database),g=createGuardianLinks(f.database);
 await p.update(f.owner.id,f.alpha.id,f.teacherMember.id,{phone:'13800000111'});
 const invitation=await g.createInvitation(f.owner.id,f.alpha.id,{studentId:f.studentMember.id,username:f.teacher.username,scopes:['learning_summary'],verificationReference:'QA-synthetic',confirmed:true});
 await g.accept(f.teacher.id,invitation.token,{confirmed:true});
 await assert.rejects(p.update(f.owner.id,f.alpha.id,f.teacherMember.id,{phone:'13800000112'}),e=>e.code==='ACCOUNT_SHARED');
 assert.equal(await p.resolveLogin('13800000111'),f.teacher.username);
 assert.equal((await p.update(f.owner.id,f.alpha.id,f.teacherMember.id,{bio:'机构内简介'})).bio,'机构内简介');
});

test('负责人转交同步平台联系电话，不能沿用上一任号码',async t=>{
 const f=await accountFixture(t),p=createAccountProfiles(f.database),owner=(await f.tenants.getAccess(f.owner.id,f.alpha.id)).membership;
 await p.update(f.owner.id,f.alpha.id,owner.id,{phone:'13800000121'});
 await p.update(f.owner.id,f.alpha.id,f.teacherMember.id,{phone:'13800000122'});
 await f.tenants.transferOwnership(f.owner.id,f.alpha.id,f.teacherMember.id);
 assert.equal((await f.tenants.listTenants(f.platform.id)).find(r=>r.id===f.alpha.id).ownerPhone,'13800000122');
 assert.equal((await p.resetOwner(f.platform.id,f.alpha.id)).login,'13800000122');
 const next=await f.account('qa_owner_without_phone');
 const member=await f.tenants.addMember(f.teacher.id,f.alpha.id,{userId:next.id,displayName:'无手机号教务',roles:['org_admin']});
 await f.tenants.transferOwnership(f.teacher.id,f.alpha.id,member.id);
 assert.equal((await f.tenants.listTenants(f.platform.id)).find(r=>r.id===f.alpha.id).ownerPhone,'');
});
