import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning,seedHistoricalCourse } from './helpers/learning.mjs';
import { createInstitutionLearning } from '../server/institution-learning.mjs';
import { createProvider,loadConfig } from '../server/providers.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { fruitAdapter } from '../server/courses.mjs';
import { fixed } from '../server/course.mjs';
import { readFile } from 'node:fs/promises';
import { createOralCourse } from '../server/oral-course.mjs';
import { createLearningCatalog,restoreCurriculum } from '../server/learning-catalog.mjs';
import { recordingNoticeVersion } from '../server/teaching-service.mjs';

test('I4 发布、布置、持久化练习及机构边界',async t=>{
  const f=await accountFixture(t);let clock=Date.now();const now=()=>clock;
  const audio={bytes:Buffer.from('synthetic-audio'),mimeType:'audio/wav',source:'fixed'};
  const l=await seedLearning(f,{now,fixedMedia:new Map([[fixed.start,audio],[fixed.bananas,audio]])});
  const {catalog,learning,principal:p,task,group,version,teaching}=l;
  const start=()=>learning.start(p,{taskId:task.id,requestId:randomUUID()});
  const rejects=(work,code)=>assert.rejects(work,error=>error.code===code);
  let view;
  await t.test('只有平台可发布与开放；需要审核，发布版本不可变，重复发布复用',async()=>{
    const input={courseId:fruitAdapter.course.id,version:fruitAdapter.course.version,reviewed:true,reviewNote:'synthetic'};
    await rejects(catalog.publish(f.teacher.id,input),'PLATFORM_FORBIDDEN');await rejects(catalog.publish(f.platform.id,{...input,reviewed:false}),'REVIEW_REQUIRED');
    assert.equal((await catalog.publish(f.platform.id,input)).id,version.id);
    await assert.rejects(f.database.query('UPDATE speaking.course_versions SET metadata=$2::jsonb WHERE id=$1',[version.id,'{}']));
    assert.equal((await catalog.available(f.other.id,f.beta.id)).length,0);
  });
  await t.test('课程预览按教学步骤排列，不依赖 JSONB 对象键顺序',async()=>{
    const [course]=await catalog.available(f.owner.id,f.alpha.id);
    assert.deepEqual(course.preview.map(step=>step.instruction),[
      '告诉小橙，你喜不喜欢苹果。','再说说你喜不喜欢香蕉。',
      '轮到你提问了：问问小橙喜不喜欢苹果和香蕉。',
      '根据刚才的对话，选出你们都喜欢的水果。没有共同喜欢的也可以。'
    ]);
  });
  await t.test('任务只能布置当前任教班学生；学生、跨租户与跨班不能布置',async()=>{
    const input={classId:group.id,versionId:version.id,title:'test',studentIds:[randomUUID()],dueAt:null};
    await rejects(catalog.assign(f.teacher.id,f.alpha.id,input),'INVALID_RECIPIENTS');
    await assert.rejects(catalog.assign(f.student.id,f.alpha.id,{...input,studentIds:null}));
    await assert.rejects(catalog.assign(f.other.id,f.beta.id,{...input,studentIds:null}));
    const outsider=await teaching.createClass(f.owner.id,f.alpha.id,{name:'其他班'});
    await assert.rejects(catalog.assign(f.teacher.id,f.alpha.id,{...input,classId:outsider.id,studentIds:null}));
    assert.equal((await catalog.tasks(f.teacher.id,f.alpha.id,group.id)).length,1);
  });
  await t.test('学生开始绑定本人任务，重复点击只创建一次，无成人记录与供应商字段',async()=>{
    const input={taskId:task.id,requestId:randomUUID()};view=await learning.start(p,input);
    assert.equal((await learning.start(p,input)).id,view.id);assert.equal((await start()).id,view.id);
    assert.equal((await learning.list(p)).records.length,1);assert.equal(view.courseTitle,fruitAdapter.course.title);
    for(const name of ['usage','costs','provider','mode','reviewStatus','privateAudits'])assert.equal(name in view,false);
    await assert.rejects(learning.get({...p,tenantId:f.beta.id},view.id));
  });
  await t.test('播放音频跨会话和跨租户不可读；进度变化后旧音频失效',async()=>{
    const mediaId=view.response.audioUrl.split('/').at(-1);
    assert.deepEqual(Buffer.from((await learning.media(p,view.id,mediaId)).bytes),audio.bytes);
    await assert.rejects(learning.media({...p,tenantId:f.beta.id},view.id,mediaId));
    view=await learning.action(p,view.id,'submit',{text:'Yes',revision:view.revision,requestId:randomUUID()});
    assert.equal(view.step,'bananas');await rejects(learning.media(p,view.id,mediaId),'MEDIA_EXPIRED');
  });
  await t.test('重启服务恢复原课程及对话；相同请求不推进两次，改正文拒绝',async()=>{
    const restarted=createInstitutionLearning(f.database,{now,enabled:true,preview:true,config:loadConfig({})});
    assert.equal((await restarted.get(p,view.id)).step,'bananas');
    const input={text:"I don't like bananas.",revision:view.revision,requestId:randomUUID()};
    view=await restarted.action(p,view.id,'submit',input);assert.equal(view.step,'ask');
    assert.equal((await restarted.action(p,view.id,'submit',input)).revision,view.revision);
    await rejects(restarted.action(p,view.id,'submit',{...input,text:'Yes'}),'REQUEST_CONFLICT');
    assert.equal(view.outcome.spoken,0);assert.equal(view.outcome.written,2);
  });
  await t.test('完成反馈与历史保存，教师仅本班可读；平台身份不默认读取学生记录',async()=>{
    for(const text of ['Do you like bananas?','Do you like apples?'])view=await learning.action(p,view.id,'submit',{text,revision:view.revision,requestId:randomUUID()});
    view=await learning.action(p,view.id,'decide',{choice:'apples',revision:view.revision,requestId:randomUUID()});assert.equal(view.status,'completed');
    const rows=await catalog.results(f.teacher.id,f.alpha.id,task.id);assert.equal(rows[0].result.outcome.written,4);
    await assert.rejects(catalog.results(f.platform.id,f.alpha.id,task.id));await assert.rejects(catalog.results(f.other.id,f.beta.id,task.id));
    assert.equal((await learning.get(p,view.id)).status,'completed');
  });
  await t.test('授权撤回、课程收回、机构停用分别阻止后续调用，历史保留',async()=>{
    await teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');await rejects(start(),'RECORDING_NOT_AUTHORIZED');assert.equal((await learning.get(p,view.id)).status,'completed');await l.grant();
    await catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'withdrawn'});await rejects(start(),'TASK_UNAVAILABLE');await catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
    await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'suspended',serviceUntil:null});await assert.rejects(start());assert.equal((await learning.get(p,view.id)).status,'completed');await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'active',serviceUntil:null});
  });
  await t.test('短时会话到期不恢复进行中状态，新任务请求可开始；旧登录撤销立即拒绝',async()=>{
    const active=await start();clock+=duration();assert.equal((await learning.get(p,active.id)).status,'stopped');
    const next=await start();assert.notEqual(next.id,active.id);const stopped=await learning.stop(p,next.id);
    assert.equal(stopped.status,'stopped');assert.ok(stopped.taskProgress);assert.ok(stopped.availability);assert.ok(Array.isArray(stopped.feedback));
    const peerLogin=await f.signIn(f.student),auth=await f.auth.session(peerLogin.headers);await f.database.query('INSERT INTO speaking.workspace_sessions VALUES($1,$2)',[auth.session.id,f.alpha.id]);
    await f.database.query('DELETE FROM speaking.auth_sessions WHERE id=$1',[auth.session.id]);await rejects(learning.list({...p,sessionId:auth.session.id}),'LOGIN_REQUIRED');
  });
  await t.test('共享设备只能读取交接班级的单个学生任务；撤回后原令牌不复活',async()=>{
    const station=await teaching.createStation(f.teacher.id,f.alpha.id,group.id,f.studentMember.id),sp={tenantId:f.alpha.id,stationToken:station.token};
    assert.equal((await learning.list(sp)).tasks.length,1);await learning.start(sp,{taskId:task.id,requestId:randomUUID()});
    await teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');await assert.rejects(learning.list(sp));await l.grant();await assert.rejects(learning.list(sp));
  });
  await t.test('两个机构使用同课，同一账号在不同机构的任务与记录隔离',async()=>{
    const member=await f.tenants.addMember(f.other.id,f.beta.id,{userId:f.student.id,displayName:'乙机构学生',roles:['student']});
    const betaClass=await teaching.createClass(f.other.id,f.beta.id,{name:'乙机构课堂'});
    await teaching.setRelationship(f.other.id,f.beta.id,betaClass.id,'students',{membershipId:member.id,status:'active'});
    await teaching.grantAuthorization(f.other.id,f.beta.id,member.id,{source:'guardian',evidenceReference:'SYNTHETIC-BETA',grantedAt:new Date(clock-1000).toISOString(),expiresAt:new Date(clock+86400000).toISOString(),noticeVersion:recordingNoticeVersion,confirmed:true});
    await catalog.grant(f.platform.id,f.beta.id,{versionId:version.id,status:'active'});
const betaOwner=(await f.tenants.getAccess(f.other.id,f.beta.id)).membership;await f.tenants.setMemberRoles(f.other.id,f.beta.id,betaOwner.id,['org_owner','teacher']);await teaching.setRelationship(f.other.id,f.beta.id,betaClass.id,'teachers',{membershipId:betaOwner.id,status:'active'});
    const betaTask=await catalog.assign(f.other.id,f.beta.id,{classId:betaClass.id,versionId:version.id,title:'乙机构水果',studentIds:null,dueAt:null},'manage');
    const signed=await f.signIn(f.student),auth=await f.auth.session(signed.headers);await f.database.query('INSERT INTO speaking.workspace_sessions VALUES($1,$2)',[auth.session.id,f.beta.id]);
    const bp={actorId:f.student.id,sessionId:auth.session.id,tenantId:f.beta.id};assert.equal((await learning.list(bp)).records.length,0);
    const otherSession=await learning.start(bp,{taskId:betaTask.id,requestId:randomUUID()});assert.notEqual(otherSession.id,view.id);
    await rejects(learning.get(bp,view.id),'SESSION_NOT_FOUND');await rejects(learning.get(p,otherSession.id),'SESSION_NOT_FOUND');
    await assert.rejects(catalog.results(f.teacher.id,f.alpha.id,betaTask.id));
    await assert.rejects(f.database.query('INSERT INTO speaking.task_recipients VALUES($1,$2,$3)',[f.alpha.id,task.id,member.id]),e=>e.code==='23503');
  });
  await t.test('个人布置不能被同班其他学生读取；兼任管理员教师仍按入口限定范围',async()=>{
    const peer=await f.account('i4_student_peer'),member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:peer.id,displayName:'同班同学',roles:['student']});
    await teaching.setRelationship(f.owner.id,f.alpha.id,group.id,'students',{membershipId:member.id,status:'active'});
    const personal=await catalog.assign(f.teacher.id,f.alpha.id,{classId:group.id,versionId:version.id,title:'个人练习',studentIds:[member.id],dueAt:null});
    assert.ok(!(await learning.list(p)).tasks.some(x=>x.id===personal.id));await rejects(learning.start(p,{taskId:personal.id,requestId:randomUUID()}),'TASK_NOT_FOUND');
    await f.tenants.setMemberRoles(f.owner.id,f.alpha.id,f.teacherMember.id,['org_admin','teacher']);
    const otherClass=await teaching.createClass(f.owner.id,f.alpha.id,{name:'仅管理员可管理的班级'});
    await assert.rejects(catalog.tasks(f.teacher.id,f.alpha.id,otherClass.id));assert.equal((await catalog.tasks(f.teacher.id,f.alpha.id,otherClass.id,'manage')).length,0);
    await f.tenants.setMemberRoles(f.owner.id,f.alpha.id,f.teacherMember.id,['teacher']);
  });
  await t.test('口语包发布快照不受后续改稿影响，旧引擎拒绝继续，私有版本不能开放给别的机构',async()=>{
    const data=JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json',import.meta.url),'utf8')),adapter=createOralCourse(data);
    const oralCatalog=createLearningCatalog(f.database,{courses:{all:()=>[adapter],get:id=>id===adapter.course.id?adapter:undefined}});
    const published=await seedHistoricalCourse(f,adapter);
    const saved=(await f.database.query('SELECT * FROM speaking.course_versions WHERE id=$1',[published.id])).rows[0];data.tasks[0].entryText='Changed';adapter.definition.tasks[0].entryText='Changed again';
    assert.notEqual(restoreCurriculum(saved).start,'Changed again');
    assert.throws(()=>restoreCurriculum({...saved,definition:{...saved.definition,runtimeHash:'old'}}),e=>e.code==='COURSE_VERSION_UNAVAILABLE');
    const privateId=randomUUID();await f.database.query(`INSERT INTO speaking.course_versions(id,course_key,engine_version,content_hash,definition,metadata,owner_tenant_id,reviewed_by,review_note) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,'SYNTHETIC')`,[privateId,saved.course_key,saved.engine_version,'synthetic-private',JSON.stringify(saved.definition),JSON.stringify(saved.metadata),f.beta.id,f.platform.id]);
    await rejects(catalog.grant(f.platform.id,f.alpha.id,{versionId:privateId,status:'active'}),'COURSE_NOT_FOUND');
  });
});
function duration(){return 15*60_000+1;}

test('I4 请求中撤回授权，阻断后续供应商步骤与重试',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f);
  let enter,release,calls=0;const entered=new Promise(r=>enter=r),blocked=new Promise(r=>release=r);
  const provider=createProvider({mode:'demo',config:loadConfig({})}),understand=provider.understand;
  provider.understand=async(...args)=>{calls++;enter();await blocked;return understand(...args);};
  const service=createInstitutionLearning(f.database,{enabled:true,preview:true,config:loadConfig({}),providerFactory:()=>provider});
  const view=await service.start(l.principal,{taskId:l.task.id,requestId:randomUUID()}),input={text:'Yes',revision:0,requestId:randomUUID()};
  const pending=service.action(l.principal,view.id,'submit',input);await entered;
  await assert.rejects(service.action(l.principal,view.id,'submit',{...input,requestId:randomUUID()}),e=>e.code==='SESSION_BUSY');
  await l.teaching.revokeAuthorization(f.owner.id,f.alpha.id,f.studentMember.id,'learner_request');release();await assert.rejects(pending,e=>e.code==='LEARNING_INTERRUPTED');
  assert.equal((await service.get(l.principal,view.id)).revision,0);await l.grant();
  await assert.rejects(service.action(l.principal,view.id,'submit',input),e=>e.code==='REQUEST_UNCERTAIN');assert.equal(calls,1);
});

test('I4 HTTP 认证、当前机构、CSRF、共享设备及生产默认关闭',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f);
  const server=createWorkspaceApp({...f,catalog:l.catalog,learning:l.learning});server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const request=(path,{cookie=l.login.cookie,csrf,method='GET',body,tenant=f.alpha.id}={})=>fetch(f.baseURL+path,{method,headers:{cookie,origin:f.baseURL,'content-type':'application/json','x-tenant-id':tenant,...(csrf?{'x-csrf-token':csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const ctx=await (await request('/api/workspace/context')).json(),base=`/api/learning/${f.alpha.id}`;
  assert.equal((await request(base+'/tasks',{cookie:''})).status,401);assert.equal((await request(base+'/tasks',{tenant:f.beta.id})).status,409);
  assert.equal((await request(base+'/sessions',{method:'POST',body:{taskId:l.task.id,requestId:randomUUID()}})).status,403);
  const response=await request(base+'/sessions',{method:'POST',csrf:ctx.csrf,body:{taskId:l.task.id,requestId:randomUUID()}});assert.equal(response.status,201);const view=await response.json();
  assert.equal((await request(`${base}/sessions/${view.id}`)).status,200);
  assert.equal((await request('/api/platform/courses/versions')).status,403);
  assert.match((await request('/learn')).headers.get('permissions-policy'),/microphone=\(self\)/u);
  const authorLogin=await f.signIn(f.platform);
  const authoringPage=await request('/admin/authoring/lessons/sample',{cookie:authorLogin.cookie});
  assert.equal(authoringPage.status,200);assert.equal(authoringPage.headers.get('permissions-policy'),'microphone=(self), camera=(), geolocation=()');await authoringPage.arrayBuffer();
  const settingsPage=await request('/admin/models',{cookie:authorLogin.cookie});
  assert.equal(settingsPage.status,200);assert.equal(settingsPage.headers.get('permissions-policy'),'microphone=(), camera=(), geolocation=()');await settingsPage.arrayBuffer();
  const station=await l.teaching.createStation(f.teacher.id,f.alpha.id,l.group.id,f.studentMember.id),cookie=`speaking_station=${station.token}`;
  const stationCtx=await (await request('/api/station/context',{cookie})).json();
  assert.equal((await request('/api/station/learning/tasks',{cookie})).status,404);
  assert.equal((await request('/api/station/learning/sessions',{cookie,csrf:stationCtx.csrf,method:'POST',body:{taskId:l.task.id,requestId:randomUUID()}})).status,404);
  await assert.rejects(createInstitutionLearning(f.database).start(l.principal,{taskId:l.task.id,requestId:randomUUID()}),e=>e.code==='LEARNING_NOT_OPEN');
});
