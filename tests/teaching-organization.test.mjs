import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { accountFixture, testPassword } from './helpers/accounts.mjs';
import { createTeachingService, recordingNoticeVersion } from '../server/teaching-service.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { testPostgres } from './helpers/pglite-pool.mjs';
import { migrateDatabase } from '../server/database-migrations.mjs';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('I2 数据库可以增量升级到 I3，迁移重复执行不改库',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'speaking-i3-migrations-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const name of ['001_tenant_foundation.sql','002_identity_workspaces.sql']) await copyFile(new URL(`../db/migrations/${name}`,import.meta.url),join(directory,name));
  const db=testPostgres();t.after(()=>db.close());
  assert.equal((await migrateDatabase(db,{directory})).version,2);
  await copyFile(new URL('../db/migrations/003_teaching_organization.sql',import.meta.url),join(directory,'003_teaching_organization.sql'));
  assert.deepEqual((await migrateDatabase(db,{directory})).applied,['003_teaching_organization.sql']);
  assert.deepEqual((await migrateDatabase(db)).applied,['004_institution_learning.sql','005_learning_feedback_usage.sql','006_learning_retention.sql','007_guardian_links.sql','008_content_materials.sql','009_course_authoring.sql','010_course_publication.sql','011_learning_activities.sql','012_course_issues.sql','013_authoring_batches.sql','014_single_live_course.sql','015_authoring_tokens.sql','016_material_parse_progress.sql','017_material_course_preparation.sql','018_material_scope_review.sql','019_authoring_model_edits.sql','020_authoring_workflow.sql','021_authoring_curricula.sql','022_student_runtime_preview.sql','023_course_art.sql','024_course_art_styles.sql','025_curriculum_art.sql','026_authoring_model_services.sql','027_authoring_recovery.sql','028_course_voice_settings.sql']);
  assert.deepEqual((await migrateDatabase(db)).applied,[]);
});

test('I3 教学组织、逐学生授权及共享设备边界', async t => {
  const f=await accountFixture(t),{database:db,tenants,owner,other,teacher,student,alpha,beta,teacherMember,studentMember}=f;
  let clock=Date.now(); const service=createTeachingService(db,{now:()=>clock});
  const consent=()=>({source:'guardian',evidenceReference:'QA-ONLY-001',grantedAt:new Date(clock-1000).toISOString(),expiresAt:new Date(clock+86400000).toISOString(),noticeVersion:recordingNoticeVersion,confirmed:true});
  const grant=()=>service.grantAuthorization(owner.id,alpha.id,studentMember.id,consent());
  const rejected=(operation,code)=>assert.rejects(operation,error=>error.code===code);
  const group=await service.createClass(owner.id,alpha.id,{name:'口语一班'});
  const unrelated=await service.createClass(owner.id,alpha.id,{name:'其他班级'});
  const foreign=await service.createClass(other.id,beta.id,{name:'另一机构班级'});
  const peer=await f.account('student_peer');
  const peerMember=await tenants.addMember(owner.id,alpha.id,{userId:peer.id,displayName:'小周',roles:['student']});
  const relation=(kind,membershipId,status='active',classId=group.id)=>service.setRelationship(owner.id,alpha.id,classId,kind,{membershipId,status});
  await relation('teachers',teacherMember.id);await relation('students',studentMember.id);await relation('students',peerMember.id,'active',unrelated.id);

  await t.test('机构建班；教师仅任教范围，学生本人范围，跨机构标识无效',async()=>{
    assert.equal((await service.listClasses(owner.id,alpha.id)).length,2);
    assert.deepEqual((await service.listClasses(teacher.id,alpha.id,'teach')).map(x=>x.id),[group.id]);
    await rejected(service.getClass(teacher.id,alpha.id,unrelated.id,'teach'),'CLASS_NOT_FOUND');
    await rejected(service.getClass(owner.id,alpha.id,foreign.id),'CLASS_NOT_FOUND');
    await rejected(service.createClass(teacher.id,alpha.id,{name:'越权班'}),'TEACHING_FORBIDDEN');
    await rejected(service.listStudents(student.id,alpha.id),'TEACHING_FORBIDDEN');
    const mine=await service.myLearning(student.id,alpha.id);
    assert.equal(mine.student.id,studentMember.id);assert.deepEqual(mine.classes.map(x=>x.id),[group.id]);
    assert.ok(!JSON.stringify(mine).includes(peerMember.id));
    await rejected(service.getClass(f.platform.id,alpha.id,group.id),'TENANT_NOT_FOUND');
  });
  await t.test('兼任教师的负责人也必须分配任教；管理范围与教学范围分离',async()=>{
    const own=(await tenants.getAccess(owner.id,alpha.id)).membership;
    await tenants.setMemberRoles(owner.id,alpha.id,own.id,['org_owner','teacher']);
    assert.equal((await service.listClasses(owner.id,alpha.id,'teach')).length,0);
    assert.equal((await service.listClasses(owner.id,alpha.id,'manage')).length,2);
    await relation('teachers',own.id);assert.equal((await service.listClasses(owner.id,alpha.id,'teach')).length,1);
    await relation('teachers',own.id,'removed');
  });
  await t.test('学生档案、角色约束与跨机构数据库复合外键',async()=>{
    await service.saveProfile(owner.id,alpha.id,studentMember.id,{studentNumber:'S001',grade:'三年级'});
    await rejected(service.saveProfile(owner.id,alpha.id,peerMember.id,{studentNumber:'S001',grade:'三年级'}),'TEACHING_RECORD_EXISTS');
    await rejected(relation('students',teacherMember.id),'INVALID_CLASS_MEMBER');
    await rejected(relation('teachers',studentMember.id),'INVALID_CLASS_MEMBER');
    await assert.rejects(db.query('INSERT INTO speaking.class_teachers (tenant_id,class_id,membership_id) VALUES ($1,$2,$3)',[beta.id,foreign.id,teacherMember.id]),error=>error.code==='23503');
    await rejected(service.createClass(owner.id,alpha.id,{name:'x',tenantId:beta.id}),'INVALID_INPUT');
  });
  await t.test('授权按人、用途和版本登记；教师不能授权；状态与材料详情分级',async()=>{
    await rejected(service.assertStudentCanRecord(student.id,alpha.id),'RECORDING_NOT_AUTHORIZED');
    await rejected(service.createStation(teacher.id,alpha.id,group.id,studentMember.id),'RECORDING_NOT_AUTHORIZED');
    await rejected(service.grantAuthorization(teacher.id,alpha.id,studentMember.id,consent()),'TEACHING_FORBIDDEN');
    for(const input of [{...consent(),confirmed:false},{...consent(),noticeVersion:'old'},{...consent(),source:'teacher'}]) await rejected(service.grantAuthorization(owner.id,alpha.id,studentMember.id,input),'INVALID_AUTHORIZATION');
    await rejected(service.grantAuthorization(owner.id,alpha.id,studentMember.id,{...consent(),grantedAt:new Date(clock+5000).toISOString()}),'INVALID_AUTHORIZATION_PERIOD');
    const authorization=await grant();assert.equal(authorization.allowed,true);
    assert.equal((await service.assertStudentCanRecord(student.id,alpha.id)).authorizationId,authorization.id);
    const teacherView=JSON.stringify(await service.getClass(teacher.id,alpha.id,group.id,'teach'));
    assert.ok(!teacherView.includes('evidenceReference'));assert.ok(!teacherView.includes('QA-ONLY'));
    assert.ok(JSON.stringify(await service.listStudents(owner.id,alpha.id)).includes('QA-ONLY'));
    assert.ok(!JSON.stringify(await service.myLearning(student.id,alpha.id)).includes('evidenceReference'));
    await rejected(service.assertStudentCanRecord(peer.id,alpha.id),'RECORDING_NOT_AUTHORIZED');
  });
  await t.test('授权写入和审计同事务回滚；部署恢复审计允许明确的无浏览器操作者',async()=>{
    const before=await service.myLearning(student.id,alpha.id);
    const broken=createTeachingService({transaction:work=>db.transaction(tx=>work({query:(sql,args)=>sql.startsWith('INSERT INTO speaking.audit_events')?Promise.reject(new Error('audit failed')):tx.query(sql,args)}))});
    await assert.rejects(broken.grantAuthorization(owner.id,alpha.id,studentMember.id,consent()),/audit failed/u);
    assert.equal((await service.myLearning(student.id,alpha.id)).student.authorization.id,before.student.authorization.id);
    await db.query("INSERT INTO speaking.audit_events (id,actor_id,action,target_id,details) VALUES ($1,NULL,'account.deployment_password_reset',$2,'{\"source\":\"deployment_cli\"}')",[randomUUID(),student.id]);
    await assert.rejects(db.query("INSERT INTO speaking.audit_events (id,actor_id,action,target_id) VALUES ($1,NULL,'class.created',$2)",[randomUUID(),group.id]),error=>error.code==='23514');
  });
  await t.test('学生模式只有单人信息，令牌仅存摘要；伪造、非本班与到期均拒绝',async()=>{
    const issued=await service.createStation(teacher.id,alpha.id,group.id,studentMember.id);
    const mode=await service.getStation(issued.token);assert.equal(mode.student.id,studentMember.id);assert.ok(!JSON.stringify(mode).includes(peerMember.id));
    assert.ok(Date.parse(issued.expiresAt)<=clock+20*60000);
    assert.ok(!(await db.query('SELECT token_hash FROM speaking.student_stations')).rows.some(x=>x.token_hash===issued.token));
    await rejected(service.getStation('x'.repeat(43)),'STATION_EXPIRED');
    await rejected(service.createStation(teacher.id,alpha.id,group.id,peerMember.id),'STUDENT_NOT_FOUND');
    clock+=20*60000;await rejected(service.getStation(issued.token),'STATION_EXPIRED');clock-=20*60000;
  });
  await t.test('撤回立刻阻断访问；重新登记也不复活旧入口；保留历史',async()=>{
    const issued=await service.createStation(teacher.id,alpha.id,group.id,studentMember.id);
    await rejected(service.revokeAuthorization(teacher.id,alpha.id,peerMember.id,'learner_request'),'STUDENT_NOT_FOUND');
    await rejected(service.revokeAuthorization(student.id,alpha.id,peerMember.id,'learner_request'),'STUDENT_NOT_FOUND');
    await service.revokeAuthorization(student.id,alpha.id,studentMember.id,'learner_request');
    await rejected(service.getStation(issued.token),'STATION_EXPIRED');await rejected(service.assertStudentCanRecord(student.id,alpha.id),'RECORDING_NOT_AUTHORIZED');
    await grant();await rejected(service.getStation(issued.token),'STATION_EXPIRED');
    assert.ok((await db.query('SELECT id FROM speaking.recording_authorizations WHERE student_membership_id=$1',[studentMember.id])).rows.length>=2);
    const again=await service.createStation(teacher.id,alpha.id,group.id,studentMember.id);await grant();await rejected(service.getStation(again.token),'STATION_EXPIRED');
  });
  await t.test('到期或旧告知版本拒绝录音，短授权同时缩短学生模式',async()=>{
    const input={...consent(),expiresAt:new Date(clock+1000).toISOString()};await service.grantAuthorization(owner.id,alpha.id,studentMember.id,input);
    const issued=await service.createStation(teacher.id,alpha.id,group.id,studentMember.id);assert.equal(issued.expiresAt,input.expiresAt);
    clock+=1001;await rejected(service.assertStudentCanRecord(student.id,alpha.id),'RECORDING_NOT_AUTHORIZED');clock-=1001;
    await db.query("UPDATE speaking.recording_authorizations SET notice_version='old' WHERE status='active'");
    await rejected(service.assertStudentCanRecord(student.id,alpha.id),'RECORDING_NOT_AUTHORIZED');await grant();
  });
  await t.test('离班、取消任教、停用成员、改角色、归档、停租后恢复，旧入口仍失效',async()=>{
    const transitions=[
      [()=>relation('students',studentMember.id,'removed'),()=>relation('students',studentMember.id)],
      [()=>relation('teachers',teacherMember.id,'removed'),()=>relation('teachers',teacherMember.id)],
      [()=>tenants.setMemberStatus(owner.id,alpha.id,teacherMember.id,'suspended'),()=>tenants.setMemberStatus(owner.id,alpha.id,teacherMember.id,'active')],
      [()=>tenants.setMemberStatus(owner.id,alpha.id,studentMember.id,'suspended'),()=>tenants.setMemberStatus(owner.id,alpha.id,studentMember.id,'active')],
      [()=>tenants.setMemberRoles(owner.id,alpha.id,teacherMember.id,['org_admin']),()=>tenants.setMemberRoles(owner.id,alpha.id,teacherMember.id,['teacher'])],
      [()=>service.updateClass(owner.id,alpha.id,group.id,{name:'口语一班',status:'archived'}),()=>service.updateClass(owner.id,alpha.id,group.id,{name:'口语一班',status:'active'})],
      [()=>tenants.setTenantState(f.platform.id,alpha.id,{status:'suspended',serviceUntil:null}),()=>tenants.setTenantState(f.platform.id,alpha.id,{status:'active',serviceUntil:null})],
      [()=>db.query("UPDATE speaking.accounts SET status='disabled' WHERE id=$1",[teacher.id]),()=>db.query("UPDATE speaking.accounts SET status='active' WHERE id=$1",[teacher.id])],
    ];
    for(const [remove,restore] of transitions) {
      const issued=await service.createStation(teacher.id,alpha.id,group.id,studentMember.id);await remove();await rejected(service.getStation(issued.token),'STATION_EXPIRED');await restore();await rejected(service.getStation(issued.token),'STATION_EXPIRED');
    }
    await tenants.setTenantState(f.platform.id,alpha.id,{status:'suspended',serviceUntil:null});
    await service.revokeAuthorization(teacher.id,alpha.id,studentMember.id,'learner_request');
    await tenants.setTenantState(f.platform.id,alpha.id,{status:'active',serviceUntil:null});await grant();
  });

  const server=createWorkspaceApp(f);server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const request=async(path,{cookie='',method='GET',body,csrf,tenant=alpha.id,origin=f.baseURL}={})=>fetch(`${f.baseURL}${path}`,{method,redirect:'manual',headers:{cookie,origin,'content-type':'application/json','x-tenant-id':tenant,...(csrf?{'x-csrf-token':csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  async function session(user) {const signed=await f.signIn(user),response=await request('/api/workspace/context',{cookie:signed.cookie}),context=await response.json();const result={cookie:signed.cookie,csrf:context.csrf};await request('/api/workspace/switch',{...result,method:'POST',body:{tenantId:alpha.id}});return result;}
  await t.test('HTTP 当前机构、CSRF、跨班与越权端点都由后端检查',async()=>{
    const login=await session(teacher),prefix=`/api/teach/${alpha.id}`;
    assert.equal((await request(`${prefix}/classes`,login)).status,200);
    assert.equal((await request(`${prefix}/classes/${unrelated.id}`,login)).status,404);
    assert.equal((await request(`/api/org/${alpha.id}/students`,login)).status,403);
    assert.equal((await request(`${prefix}/classes`,{...login,tenant:beta.id})).status,409);
    const target=`${prefix}/classes/${group.id}/station`,input={studentId:studentMember.id,confirmed:true};
    assert.equal((await request(target,{...login,csrf:'wrong',method:'POST',body:input})).status,403);
    assert.equal((await request(target,{...login,origin:'https://other.invalid',method:'POST',body:input})).status,403);
    assert.equal((await request(target,{...login,method:'POST',body:{studentId:studentMember.id}})).status,400);
    const learner=await session(student);
    assert.equal((await request(`/api/learn/${alpha.id}/students/${peerMember.id}/authorization`,{...learner,method:'DELETE',body:{}})).status,404);
    assert.equal((await request(`/api/practice/start`,{...learner,method:'POST',body:{}})).status,404);
  });
  await t.test('共享交接撤销真实教师会话；重放原 Cookie 无权；学生端无同伴及机构数据',async()=>{
    const login=await session(teacher);
    const response=await request(`/api/teach/${alpha.id}/classes/${group.id}/station`,{...login,method:'POST',body:{studentId:studentMember.id,confirmed:true}});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});
    const cookies=response.headers.getSetCookie();const stationCookie=cookies.find(x=>x.startsWith('speaking_station='));
    assert.match(stationCookie,/HttpOnly/u);assert.match(stationCookie,/SameSite=Strict/u);assert.match(stationCookie,/Max-Age=\d+/u);
    const limited={cookie:stationCookie.split(';')[0]};
    assert.equal((await request('/api/workspace/context',login)).status,401);
    const context=await (await request('/api/station/context',limited)).json();assert.equal(context.student.id,studentMember.id);
    assert.ok(!JSON.stringify(context).includes(peerMember.id));assert.ok(!JSON.stringify(context).includes('evidenceReference'));
    assert.equal((await request(`/api/teach/${alpha.id}/classes`,limited)).status,401);
    assert.equal((await request('/station',limited)).status,200);
    await service.revokeAuthorization(teacher.id,alpha.id,studentMember.id,'learner_request');
    assert.equal((await request('/api/station/context',limited)).status,401);await grant();
    assert.equal((await request('/api/station/context',limited)).status,401);
  });
  await t.test('结束、重新登录均撤销学生模式；不会恢复旧教师登录',async()=>{
    for(const way of ['exit','login']) {
      const login=await session(teacher),result=await request(`/api/teach/${alpha.id}/classes/${group.id}/station`,{...login,method:'POST',body:{studentId:studentMember.id,confirmed:true}});
      const cookie=result.headers.getSetCookie().find(x=>x.startsWith('speaking_station=')).split(';')[0];
      const response=await request(way==='exit'?'/api/station/exit':'/api/account/login',{cookie,method:'POST',body:way==='exit'?{}:{username:teacher.username,password:testPassword}});
      assert.equal(response.status,200);assert.equal((await request('/api/station/context',{cookie})).status,401);
      assert.equal((await request('/api/workspace/context',login)).status,401);
    }
  });
});
