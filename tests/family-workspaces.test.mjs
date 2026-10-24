import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { accountFixture,testPassword } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { createGuardianLinks } from '../server/guardian-links.mjs';
import { createFamilyLearning } from '../server/family-learning.mjs';
import { createLearningRetention } from '../server/learning-retention.mjs';

test('I7 家庭 HTTP 流程：邀请、最小学习摘要、独立授权、撤销与真实退出交接',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f),db=f.database;
  const parent=await f.account('family_parent'),stranger=await f.account('family_stranger'),links=createGuardianLinks(db);
  const server=createWorkspaceApp({...f,learning:l.learning,catalog:l.catalog,retention:createLearningRetention(db,{days:20})});
  server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await l.learning.close();});
  const request=async(path,{method='GET',body,session,csrf=true,origin=f.baseURL,tenant}={})=>{
    const response=await fetch(f.baseURL+path,{method,redirect:'manual',headers:{'content-type':'application/json',origin,...(session?{cookie:session.cookie,...(csrf?{'x-csrf-token':session.csrf}:{} )}:{}),...(tenant?{'x-tenant-id':tenant}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const text=await response.text();return {status:response.status,headers:response.headers,data:response.headers.get('content-type')?.includes('application/json')?JSON.parse(text):text};
  };
  const login=async user=>{const s=await f.signIn(user);const response=await request('/api/workspace/context',{session:s});assert.equal(response.status,200);return {...s,csrf:response.data.csrf};};
  const owner=await login(f.owner),parentSession=await login(parent),other=await login(stranger),student=await login(f.student),teacher=await login(f.teacher);
  await request('/api/workspace/switch',{method:'POST',body:{tenantId:f.alpha.id},session:owner});
  await request('/api/workspace/switch',{method:'POST',body:{tenantId:f.alpha.id},session:student});
  await request('/api/workspace/switch',{method:'POST',body:{tenantId:f.alpha.id},session:teacher});
  const manage=`/api/org/${f.alpha.id}/students/${f.studentMember.id}/guardians`,input={username:parent.username,verificationReference:'SYNTHETIC-GUARDIAN-RECORD',scopes:['learning_summary','recording_authorization'],confirmed:true};
  let invitation,base;
  await t.test('机构管理要求当前机构、管理身份和CSRF；公开邀请只返回账号提示',async()=>{
    assert.equal((await request(manage,{method:'POST',body:input,session:owner})).status,409);
    assert.equal((await request(manage,{method:'POST',body:input,session:owner,tenant:f.alpha.id,csrf:false})).status,403);
    assert.equal((await request(manage,{method:'POST',body:input,session:teacher,tenant:f.alpha.id})).status,403);
    assert.equal((await request(manage,{method:'POST',body:input,session:student,tenant:f.alpha.id})).status,403);
    const response=await request(manage,{method:'POST',body:input,session:owner,tenant:f.alpha.id});assert.equal(response.status,201);invitation=response.data;base=`/api/family/${f.alpha.id}/links/${invitation.id}`;
    const target=await request('/api/guardian-invitations/target',{method:'POST',body:{token:invitation.token}});
    assert.deepEqual(Object.keys(target.data).sort(),['existingAccount','expiresAt','username']);
    assert.equal((await request('/api/guardian-invitations/preview',{method:'POST',body:{token:invitation.token}})).status,401);
    assert.equal((await request('/api/guardian-invitations/preview',{method:'POST',body:{token:invitation.token},session:other})).status,403);
    assert.equal((await request(`${base}/summary`,{session:parentSession})).status,404);
    const listed=await request(manage,{session:owner,tenant:f.alpha.id});assert.equal(listed.status,200);assert.doesNotMatch(JSON.stringify(listed.data),/token|token_hash/u);
  });
  await t.test('接受后可进入共用学习端；不授予成员身份、不自动改变录音授权',async()=>{
    const before=(await db.query('SELECT count(*)::int AS n FROM speaking.recording_authorizations')).rows[0].n;
    const body={token:invitation.token,confirmed:true};
    assert.equal((await request('/api/guardian-invitations/accept',{method:'POST',body,session:parentSession,csrf:false})).status,403);
    assert.equal((await request('/api/guardian-invitations/accept',{method:'POST',body,session:parentSession})).status,200);
    assert.equal((await request('/api/guardian-invitations/accept',{method:'POST',body,session:parentSession})).status,404);
    const context=(await request('/api/workspace/context',{session:parentSession})).data;
    assert.equal(context.guardianLinks.length,1);assert.deepEqual(context.memberships,[]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM speaking.recording_authorizations')).rows[0].n,before);
    assert.equal((await request('/learn?view=children',{session:parentSession})).status,200);
    assert.equal((await request(`/api/learning/${f.alpha.id}/tasks`,{session:parentSession,tenant:f.alpha.id})).status,409);
    assert.equal((await request(`${base}/summary`,{session:other})).status,404);
    assert.equal((await request(`/api/family/${f.beta.id}/links/${invitation.id}/summary`,{session:parentSession})).status,404);
    assert.equal((await request(`${base}/media`,{session:parentSession})).status,404);
  });
  let practice;
  await t.test('家长只读任务与汇总；不输出转写、原始状态、音频、供应商或成本',async()=>{
    practice=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});
    practice=await l.learning.action(l.principal,practice.id,'submit',{text:'Yes, I like apples.',revision:practice.revision,requestId:randomUUID()});
    const response=await request(`${base}/summary`,{session:parentSession});assert.equal(response.status,200);assert.equal(response.data.retentionDays,20);
    assert.equal(response.data.tasks[0].attempts,1);assert.equal(response.data.tasks[0].title,'水果野餐');
    assert.doesNotMatch(JSON.stringify(response.data),/transcript|conversation|referenceText|audioUrl|provider|cost|Yes, I like|actorId/u);
    assert.deepEqual(Object.keys(response.data.tasks[0].latest).sort(),['at','help','kind','skipped','spoken','status','written']);
    assert.equal(response.data.tasks[0].latest.written,1);assert.equal(response.data.tasks[0].latest.kind,'task');
  });
  await t.test('家长授权绑定当前告知与留存配置；撤回阻止既有练习继续，未知范围不可写',async()=>{
    const policy=(await request(`${base}/authorization`,{session:parentSession})).data.notice;assert.equal(policy.retentionDays,20);
    const grant={confirmed:true,noticeVersion:policy.version,retentionDays:20,expiresAt:new Date(Date.now()+86400000).toISOString()};
    assert.equal((await request(`${base}/authorization`,{method:'POST',body:{...grant,retentionDays:30},session:parentSession})).status,409);
    assert.equal((await request(`${base}/authorization`,{method:'POST',body:{...grant,studentId:f.studentMember.id},session:parentSession})).status,400);
    assert.equal((await request(`${base}/authorization`,{method:'POST',body:grant,session:parentSession})).status,201);
    const row=(await db.query("SELECT * FROM speaking.recording_authorizations WHERE status='active'")).rows[0];assert.equal(row.recorded_by,parent.id);assert.equal(row.source,'guardian');
    assert.equal((await request(`${base}/authorization`,{method:'DELETE',session:parentSession,csrf:false})).status,403);
    assert.equal((await request(`${base}/authorization`,{method:'DELETE',session:parentSession})).status,200);
    await assert.rejects(l.learning.action(l.principal,practice.id,'submit',{text:'No, I do not like bananas.',revision:practice.revision,requestId:randomUUID()}),e=>e.code==='RECORDING_NOT_AUTHORIZED');
    await l.grant();
    await f.tenants.setMemberStatus(f.owner.id,f.alpha.id,f.studentMember.id,'suspended');
    assert.equal((await request(`${base}/summary`,{session:parentSession})).status,403);
    assert.equal((await request(`${base}/authorization`,{method:'POST',body:grant,session:parentSession})).status,403);
    assert.equal((await request(`${base}/authorization`,{method:'DELETE',session:parentSession})).status,200);
    const paused=(await request('/api/family/links',{session:parentSession})).data[0];assert.equal(paused.available,false);
    await f.tenants.setMemberStatus(f.owner.id,f.alpha.id,f.studentMember.id,'active');await l.grant();
  });
  await t.test('设备交接必须确认，退出家长真实会话，不创建任何学生练习或授权',async()=>{
    const n=(await db.query('SELECT count(*)::int AS n FROM speaking.learning_sessions')).rows[0].n;
    assert.equal((await request(`${base}/handoff`,{method:'POST',body:{confirmed:false},session:parentSession})).status,400);
    const response=await request(`${base}/handoff`,{method:'POST',body:{confirmed:true},session:parentSession});assert.equal(response.status,200);
    assert.equal((await request('/api/workspace/context',{session:parentSession})).status,401);
    assert.equal((await request(`${base}/summary`,{session:parentSession})).status,401);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM speaking.learning_sessions')).rows[0].n,n);
    const fresh=await login(f.student);assert.equal((await request('/api/workspace/switch',{method:'POST',body:{tenantId:f.alpha.id},session:fresh})).status,200);
    assert.equal((await request(`/api/learning/${f.alpha.id}/tasks`,{session:fresh,tenant:f.alpha.id})).status,200);
  });
  await t.test('删除内容不再出现在摘要；解除关联令旧会话失去孩子访问，但不撤回独立授权',async()=>{
    const p=await login(parent),retention=createLearningRetention(db),preview=await retention.preview(f.owner.id,f.alpha.id,f.studentMember.id);
    await retention.deleteStudent(f.owner.id,f.alpha.id,f.studentMember.id,{confirmed:true,before:preview.before});
    assert.equal((await request(`${base}/summary`,{session:p})).data.tasks[0].attempts,0);
    assert.equal((await request(base,{method:'DELETE',session:p})).status,200);
    assert.equal((await request(`${base}/summary`,{session:p})).status,404);
    assert.equal((await request(`${base}/authorization`,{method:'DELETE',session:p})).status,404);
    assert.equal((await request('/api/workspace/context',{session:p})).data.guardianLinks.length,0);
    assert.equal((await l.teaching.myLearning(f.student.id,f.alpha.id)).student.authorization.allowed,true);
  });
  await t.test('新家长通过邀请注册；注册不等于接受；只有被授予的范围可用',async()=>{
    const invite=await links.createInvitation(f.owner.id,f.alpha.id,{...input,studentId:f.studentMember.id,username:'new_family',scopes:['learning_summary']});
    const newBase=`/api/family/${f.alpha.id}/links/${invite.id}`;
    assert.equal((await request('/api/guardian-invitations/register',{method:'POST',origin:'https://invalid.example',body:{token:invite.token,password:testPassword}})).status,403);
    assert.equal((await request('/api/guardian-invitations/register',{method:'POST',body:{token:invite.token,password:testPassword}})).status,200);
    const s=await login({username:'new_family'});assert.equal((await request('/api/family/links',{session:s})).data.length,0);
    assert.equal((await request('/api/guardian-invitations/accept',{method:'POST',body:{token:invite.token,confirmed:true},session:s})).status,200);
    assert.equal((await request(`${newBase}/summary`,{session:s})).status,200);
    assert.equal((await request(`${newBase}/authorization`,{session:s})).status,404);
    assert.equal((await request(`${newBase}/authorization`,{method:'DELETE',session:s})).status,404);
    await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'suspended',serviceUntil:null});
    assert.equal((await request(`${newBase}/summary`,{session:s})).status,403);
    assert.equal((await request(newBase,{method:'DELETE',session:s})).status,200);
  });
});

test('I7 家长授权写入和审计一起回滚',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f),parent=await f.account('family_atomic');
  const links=createGuardianLinks(f.database),invitation=await links.createInvitation(f.owner.id,f.alpha.id,{studentId:f.studentMember.id,username:parent.username,scopes:['recording_authorization'],verificationReference:'SYNTHETIC',confirmed:true});await links.accept(parent.id,invitation.token,{confirmed:true});
  const broken={transaction:work=>f.database.transaction(tx=>work({query:(sql,args)=>sql.includes('INSERT INTO speaking.audit_events')?Promise.reject(Error('synthetic audit failure')):tx.query(sql,args)}))};
  const family=createFamilyLearning(broken);await assert.rejects(family.revoke(parent.id,f.alpha.id,invitation.id),/synthetic audit failure/u);
  assert.equal((await l.teaching.myLearning(f.student.id,f.alpha.id)).student.authorization.allowed,true);
});
