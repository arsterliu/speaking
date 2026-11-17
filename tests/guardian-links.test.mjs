import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { createGuardianLinks } from '../server/guardian-links.mjs';
import { createTeachingService } from '../server/teaching-service.mjs';
import { migrateDatabase } from '../server/database-migrations.mjs';
import { databaseReadiness } from '../server/runtime-operations.mjs';
import { mkdtemp,copyFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const rejects=(work,code)=>assert.rejects(work,e=>e.code===code);
test('I7a 机构核验、家长接受与按关系授权（仅合成账号和内存数据库）',async t=>{
  const f=await accountFixture(t),db=f.database,teaching=createTeachingService(db);
  let clock=Date.now();const links=createGuardianLinks(db,{now:()=>clock});
  const parent=await f.account('guardian_one'),other=await f.account('guardian_two'),child=await f.account('another_child');
  const second=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:child.id,displayName:'第二位学生',roles:['student']});
  const elsewhere=await f.tenants.addMember(f.other.id,f.beta.id,{userId:f.student.id,displayName:'另一机构学生档案',roles:['student']});
  for(const [owner,tenant,studentId] of [[f.owner.id,f.alpha.id,f.studentMember.id],[f.owner.id,f.alpha.id,second.id],[f.other.id,f.beta.id,elsewhere.id]])await teaching.saveProfile(owner,tenant,studentId,{studentNumber:'',grade:'三年级'});
  const input=(overrides={})=>({studentId:f.studentMember.id,username:parent.username,scopes:['learning_summary'],verificationReference:'SYNTHETIC-VERIFIED-001',confirmed:true,...overrides});
  const create=(overrides={},actor=f.owner.id,tenant=f.alpha.id)=>links.createInvitation(actor,tenant,input(overrides));
  const read=(actor,tenant,linkId,scope='learning_summary')=>links.withChildAccess(actor,tenant,linkId,scope,async(tx,grant)=>({grant,students:(await tx.query('SELECT membership_id FROM speaking.student_profiles WHERE tenant_id=$1 AND membership_id=$2',[grant.tenantId,grant.studentId])).rows.length}));
  let first;

  await t.test('新迁移可重复；机构核验和严格范围是必填，教师、学生与纯平台身份不能关联',async()=>{
    assert.deepEqual(await migrateDatabase(db),{applied:[],version:30});
    for(const actor of [f.teacher.id,f.student.id])await rejects(create({},actor),'GUARDIAN_MANAGEMENT_REQUIRED');
    await rejects(create({},f.platform.id),'TENANT_NOT_FOUND');
    await rejects(create({confirmed:false}),'GUARDIAN_VERIFICATION_REQUIRED');
    for(const scopes of [[],['student'],['learning_summary','learning_summary'],['learning_summary','recording_authorization','admin']])await rejects(create({scopes}),'INVALID_GUARDIAN_SCOPE');
    await rejects(create({verificationReference:''}),'INVALID_VERIFICATION_REFERENCE');
    await rejects(create({guardianId:parent.id}),'INVALID_INPUT');
    await rejects(create({studentId:elsewhere.id}),'STUDENT_UNAVAILABLE');
    await rejects(create({username:f.student.username}),'GUARDIAN_SELF_LINK');
    assert.equal((await db.query('SELECT count(*)::int n FROM speaking.guardian_links')).rows[0].n,0);
  });
  await t.test('并行邀请只保留一份，原始令牌只返回一次；待接受关联不提供孩子访问',async()=>{
    const results=await Promise.allSettled([create(),create()]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'GUARDIAN_LINK_EXISTS');
    first=results.find(r=>r.status==='fulfilled').value;assert.equal(first.status,'pending');
    const raw=(await db.query('SELECT * FROM speaking.guardian_links WHERE id=$1',[first.id])).rows[0];
    assert.notEqual(raw.token_hash,first.token);assert.equal(JSON.stringify(raw).includes(first.token),false);
    assert.deepEqual(await links.listMine(parent.id),[]);
    await rejects(read(parent.id,f.alpha.id,first.id),'GUARDIAN_LINK_UNAVAILABLE');
    const registration=await links.registrationTarget(first.token);assert.deepEqual(Object.keys(registration).sort(),['expiresAt','username']);
    await rejects(links.preview(other.id,first.token),'GUARDIAN_ACCOUNT_MISMATCH');
    const preview=await links.preview(parent.id,first.token);assert.equal(preview.studentId,f.studentMember.id);assert.equal(preview.scopes[0],'learning_summary');
    assert.equal('verificationReference' in preview,false);assert.equal('token' in preview,false);
  });
  await t.test('必须由指定已登录账号确认，接受不创建成员或录音授权，令牌只能使用一次',async()=>{
    const members=Number((await db.query('SELECT count(*) n FROM speaking.memberships')).rows[0].n);
    await rejects(links.accept(parent.id,first.token,{confirmed:false}),'GUARDIAN_ACCEPTANCE_REQUIRED');
    await rejects(links.accept(other.id,first.token,{confirmed:true}),'GUARDIAN_ACCOUNT_MISMATCH');
    const results=await Promise.allSettled([links.accept(parent.id,first.token,{confirmed:true}),links.accept(parent.id,first.token,{confirmed:true})]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'GUARDIAN_INVITATION_UNAVAILABLE');
    assert.equal((await links.listMine(parent.id))[0].status,'active');
    assert.equal(Number((await db.query('SELECT count(*) n FROM speaking.memberships')).rows[0].n),members);
    assert.equal(Number((await db.query('SELECT count(*) n FROM speaking.recording_authorizations')).rows[0].n),0);
    await assert.rejects(f.tenants.getAccess(parent.id,f.alpha.id));
    assert.equal((await read(parent.id,f.alpha.id,first.id)).students,1);
    await rejects(read(parent.id,f.alpha.id,first.id,'recording_authorization'),'GUARDIAN_LINK_UNAVAILABLE');
    await rejects(read(other.id,f.alpha.id,first.id),'GUARDIAN_LINK_UNAVAILABLE');
    await rejects(read(parent.id,f.beta.id,first.id),'GUARDIAN_LINK_UNAVAILABLE');
    await rejects(read(parent.id,f.alpha.id,randomUUID()),'GUARDIAN_LINK_UNAVAILABLE');
    await rejects(read(parent.id,f.alpha.id,first.id,'recording_upload'),'INVALID_GUARDIAN_SCOPE');
  });
  await t.test('一对多、多对一及跨机构独立关联；本人学生身份不会合并孩子身份',async()=>{
    const oneMore=await create({studentId:second.id,scopes:['recording_authorization','learning_summary']});
    await links.accept(parent.id,oneMore.token,{confirmed:true});
    const another=await create({username:other.username});await links.accept(other.id,another.token,{confirmed:true});
    assert.equal((await links.listMine(parent.id)).length,2);assert.equal((await links.listMine(other.id)).length,1);
    assert.equal((await read(parent.id,f.alpha.id,oneMore.id,'recording_authorization')).grant.studentId,second.id);
    assert.equal((await links.listMine(parent.id)).some(row=>row.tenantId===f.beta.id),false);
    const beta=await create({studentId:elsewhere.id},f.other.id,f.beta.id);await links.accept(parent.id,beta.token,{confirmed:true});
    assert.equal((await links.listMine(parent.id)).length,3);assert.equal((await read(parent.id,f.beta.id,beta.id)).grant.studentId,elsewhere.id);
    const own=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:parent.id,displayName:'家长本人的学生身份',roles:['student']});
    assert.deepEqual((await f.tenants.getAccess(parent.id,f.alpha.id)).membership.roles,['student']);
    assert.notEqual((await read(parent.id,f.alpha.id,first.id)).grant.studentId,own.id);
    await assert.rejects(links.listStudent(parent.id,f.alpha.id,f.studentMember.id),e=>e.code==='GUARDIAN_MANAGEMENT_REQUIRED');
    assert.equal(Number((await db.query('SELECT count(*) n FROM speaking.recording_authorizations')).rows[0].n),0);
  });
  await t.test('每次访问核对机构、学生、角色和账户状态，不缓存关联权限',async()=>{
    for(const [disable,enable] of [
      [()=>f.tenants.setMemberStatus(f.owner.id,f.alpha.id,f.studentMember.id,'suspended'),()=>f.tenants.setMemberStatus(f.owner.id,f.alpha.id,f.studentMember.id,'active')],
      [()=>f.tenants.setMemberRoles(f.owner.id,f.alpha.id,f.studentMember.id,['teacher']),()=>f.tenants.setMemberRoles(f.owner.id,f.alpha.id,f.studentMember.id,['student'])],
      [()=>db.query("UPDATE speaking.accounts SET status='disabled' WHERE id=$1",[f.student.id]),()=>db.query("UPDATE speaking.accounts SET status='active' WHERE id=$1",[f.student.id])],
      [()=>db.query("UPDATE speaking.accounts SET status='disabled' WHERE id=$1",[parent.id]),()=>db.query("UPDATE speaking.accounts SET status='active' WHERE id=$1",[parent.id])],
      [()=>f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'suspended',serviceUntil:null}),()=>f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'active',serviceUntil:null})],
    ]) {
      await disable();let executed=false;await assert.rejects(links.withChildAccess(parent.id,f.alpha.id,first.id,'learning_summary',()=>{executed=true;}));assert.equal(executed,false);await enable();
      assert.equal((await read(parent.id,f.alpha.id,first.id)).students,1);
    }
    await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'active',serviceUntil:new Date(clock+1000).toISOString()});clock+=2000;
    await rejects(read(parent.id,f.alpha.id,first.id),'INSTITUTION_UNAVAILABLE');
    await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'active',serviceUntil:null});
  });
  await t.test('撤销幂等且即时生效；旧登录、新服务实例和旧令牌都不能恢复关联',async()=>{
    const auth=await f.signIn(parent);assert.ok(await f.auth.session(auth.headers));
    await rejects(links.revoke(f.owner.id,f.beta.id,first.id),'TENANT_NOT_FOUND');
    await rejects(links.revokeMine(other.id,f.alpha.id,first.id),'GUARDIAN_LINK_UNAVAILABLE');
    await links.revoke(f.owner.id,f.alpha.id,first.id);await links.revoke(f.owner.id,f.alpha.id,first.id);
    assert.ok(await f.auth.session(auth.headers));await rejects(read(parent.id,f.alpha.id,first.id),'GUARDIAN_LINK_UNAVAILABLE');
    const restarted=createGuardianLinks(db);await rejects(restarted.withChildAccess(parent.id,f.alpha.id,first.id,'learning_summary',()=>true),'GUARDIAN_LINK_UNAVAILABLE');
    await rejects(links.accept(parent.id,first.token,{confirmed:true}),'GUARDIAN_INVITATION_UNAVAILABLE');
    const own=(await links.listMine(parent.id)).find(r=>r.tenantId===f.alpha.id);
    await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'suspended',serviceUntil:null});
    await links.revokeMine(parent.id,f.alpha.id,own.id);await links.revokeMine(parent.id,f.alpha.id,own.id);
    await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'active',serviceUntil:null});
    await rejects(read(parent.id,f.alpha.id,own.id),'GUARDIAN_LINK_UNAVAILABLE');
    assert.equal((await db.query("SELECT count(*)::int n FROM speaking.audit_events WHERE target_id=$1 AND action='guardian.link.revoked'",[first.id])).rows[0].n,1);
    assert.equal((await links.listMine(other.id)).length,1); // another guardian unaffected
    const renewed=await create();await links.accept(parent.id,renewed.token,{confirmed:true});assert.notEqual(renewed.id,first.id);
    await rejects(read(parent.id,f.alpha.id,first.id),'GUARDIAN_LINK_UNAVAILABLE');
  });
  await t.test('过期邀请可重建但旧令牌不能再用；签发人的管理资格在接受前再次核对',async()=>{
    const invited=await f.account('guardian_pending');
    const expiring=await create({username:invited.username});clock+=73*3600_000;
    assert.equal((await links.listStudent(f.owner.id,f.alpha.id,f.studentMember.id)).find(r=>r.id===expiring.id).status,'expired');
    await rejects(links.preview(invited.id,expiring.token),'GUARDIAN_INVITATION_UNAVAILABLE');
    const fresh=await create({username:invited.username});assert.notEqual(fresh.token,expiring.token);
    await rejects(links.accept(invited.id,expiring.token,{confirmed:true}),'GUARDIAN_INVITATION_UNAVAILABLE');
    const admin=await f.account('guardian_verifier');const adminMember=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:admin.id,displayName:'核验教务',roles:['org_admin']});
    const signed=await create({username:invited.username,studentId:second.id},admin.id);
    await f.tenants.setMemberStatus(f.owner.id,f.alpha.id,adminMember.id,'suspended');await assert.rejects(links.accept(invited.id,signed.token,{confirmed:true}));
    await links.revoke(f.owner.id,f.alpha.id,signed.id);await links.accept(invited.id,fresh.token,{confirmed:true});
    const unknown=await create({studentId:second.id,username:'not_registered_yet'});assert.equal((await links.registrationTarget(unknown.token)).username,'not_registered_yet');
    await links.revoke(f.owner.id,f.alpha.id,unknown.id);await rejects(links.registrationTarget(unknown.token),'GUARDIAN_INVITATION_UNAVAILABLE');
  });
  await t.test('审计不含邀请令牌或核验材料；数据库复合约束拒绝跨租户拼接',async()=>{
    const audit=await f.tenants.listAudit(f.owner.id,f.alpha.id),serialized=JSON.stringify(audit);
    for(const forbidden of [first.token,'SYNTHETIC-VERIFIED-001','token_hash','verification_reference'])assert.equal(serialized.includes(forbidden),false);
    assert.ok(audit.some(row=>row.action==='guardian.invitation.accepted'));
    await assert.rejects(db.query('UPDATE speaking.guardian_links SET student_membership_id=$2 WHERE id=$1',[first.id,elsewhere.id]),e=>e.code==='23503');
    assert.equal((await links.listStudent(f.owner.id,f.alpha.id,f.studentMember.id)).some(r=>'token' in r||'token_hash' in r),false);
  });
});

test('I7a 审计写入失败回滚整个关联；缺少007明确拒绝，不替现用库隐式迁移',async t=>{
  await rejects(createGuardianLinks({transaction:work=>work({query:async()=>({rows:[{name:null}]})})}).listMine(randomUUID()),'GUARDIAN_NOT_INSTALLED');
  const f=await accountFixture(t),teaching=createTeachingService(f.database);await teaching.saveProfile(f.owner.id,f.alpha.id,f.studentMember.id,{studentNumber:'',grade:''});
  const broken={transaction:work=>f.database.transaction(tx=>work({query:(sql,args)=>{
    if(sql.startsWith('INSERT INTO speaking.audit_events'))throw Error('synthetic audit failure');return tx.query(sql,args);
  }}))};
  await assert.rejects(createGuardianLinks(broken).createInvitation(f.owner.id,f.alpha.id,{studentId:f.studentMember.id,username:'guardian_atomic',scopes:['learning_summary'],verificationReference:'SYNTHETIC',confirmed:true}),/synthetic audit failure/);
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.guardian_links')).rows[0].n,0);
});

test('I7a 从006增量升级保留既有账号、学生档案与录音授权',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'speaking-family-upgrade-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const name of ['001_tenant_foundation.sql','002_identity_workspaces.sql','003_teaching_organization.sql','004_institution_learning.sql','005_learning_feedback_usage.sql','006_learning_retention.sql'])await copyFile(new URL(`../db/migrations/${name}`,import.meta.url),join(directory,name));
  const f=await accountFixture(t,{migrationDirectory:directory}),db=f.database,teaching=createTeachingService(db);
  await teaching.saveProfile(f.owner.id,f.alpha.id,f.studentMember.id,{studentNumber:'UPGRADE001',grade:'三年级'});
  await teaching.grantAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,{source:'guardian',evidenceReference:'SYNTHETIC-EXISTING-CONSENT',noticeVersion:'speech-practice-v1',grantedAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),confirmed:true});
  const snapshot=async()=>{
    const saved={};for(const table of ['accounts','memberships','membership_roles','student_profiles','recording_authorizations','audit_events'])saved[table]=(await db.query(`SELECT * FROM speaking.${table} ORDER BY 1,2`)).rows;return saved;
  };
  const before=await snapshot();assert.equal(await databaseReadiness(db),false);
  await rejects(createGuardianLinks(db).listMine(f.student.id),'GUARDIAN_NOT_INSTALLED');
  await copyFile(new URL('../db/migrations/007_guardian_links.sql',import.meta.url),join(directory,'007_guardian_links.sql'));
  assert.deepEqual(await migrateDatabase(db,{directory}),{applied:['007_guardian_links.sql'],version:7});
  assert.equal(await databaseReadiness(db),false);assert.deepEqual(await snapshot(),before);
  assert.deepEqual(await createGuardianLinks(db).listMine(f.student.id),[]);
  assert.deepEqual(await migrateDatabase(db),{applied:['008_content_materials.sql','009_course_authoring.sql','010_course_publication.sql','011_learning_activities.sql','012_course_issues.sql','013_authoring_batches.sql','014_single_live_course.sql','015_authoring_tokens.sql','016_material_parse_progress.sql','017_material_course_preparation.sql','018_material_scope_review.sql','019_authoring_model_edits.sql','020_authoring_workflow.sql','021_authoring_curricula.sql','022_student_runtime_preview.sql','023_course_art.sql','024_course_art_styles.sql','025_curriculum_art.sql','026_authoring_model_services.sql','027_authoring_recovery.sql','028_course_voice_settings.sql','029_course_material_use.sql','030_account_profiles.sql'],version:30});
  assert.equal(await databaseReadiness(db),true);const upgraded=await snapshot();for(const row of upgraded.student_profiles){assert.equal(row.nickname,'');delete row.nickname;}assert.deepEqual(upgraded,before);
});
