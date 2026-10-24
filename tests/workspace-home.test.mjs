import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { accountFixture } from './helpers/accounts.mjs';
import { publicationFixture } from './helpers/publication-fixture.mjs';
import { createWorkspaceHome } from '../server/workspace-home.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { createCourseIssues } from '../server/course-issues.mjs';
import { createServiceUsage } from '../server/service-usage.mjs';
import { createTeachingService } from '../server/teaching-service.mjs';

test('工作台汇总真实待办，保留平台/机构/编课/审核权限边界，读取不修改工作记录',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const home=createWorkspaceHome(f.database),issues=createCourseIssues(f.database,{publication:h.publication,materials:h.materials,models:h.models});
  const publicCourse=await h.make({actor:f.platform,tenant:null,shared:true});await h.preview(publicCourse);const pr=await h.approve(publicCourse);
  const release=await h.publication.publish(f.platform.id,null,publicCourse.draft.id,h.publishInput(1,pr.reviewId,null));
  const issue=await issues.create(f.teacher.id,f.alpha.id,{requestId:randomUUID(),publicationId:release.publicationId,category:'interaction',title:'公共课程流程需要核对',reproduction:'这是合成验收：请核对活动结束时的提示是否与目标一致。',privacyConfirmed:true});
  await h.publication.createRevision(f.platform.id,null,publicCourse.draft.id,{requestId:randomUUID(),revision:1});await h.preview(publicCourse);await h.publication.submit(f.platform.id,null,publicCourse.draft.id,h.submission(2));
  const privateCourse=await h.make();await h.preview(privateCourse);await h.approve(privateCourse);
  const pending=await h.make();await h.preview(pending);await h.publication.submit(f.teacher.id,f.alpha.id,pending.draft.id,h.submission(1));
  const beta=await h.make({actor:f.other,tenant:f.beta.id});
  await f.database.query("UPDATE speaking.authoring_jobs SET status='needs_input' WHERE id=$1",[privateCourse.job.id]);
  await createServiceUsage(f.database).savePeriod(f.platform.id,f.alpha.id,{startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+86400000).toISOString(),enabled:true,practiceLimit:0,assessmentLimit:100,callLimit:1000});
  await f.tenants.setTenantState(f.platform.id,f.beta.id,{status:'active',serviceUntil:new Date(Date.now()+2*86400000).toISOString()});
  const teaching=createTeachingService(f.database),group=await teaching.createClass(f.owner.id,f.alpha.id,{name:'工作台合成班级'});
  await teaching.setRelationship(f.owner.id,f.alpha.id,group.id,'teachers',{membershipId:f.teacherMember.id,status:'active'});
  const capture=async()=>Object.fromEntries(await Promise.all(['authoring_drafts','authoring_jobs','authoring_reviews','course_publications','course_publication_state','course_issues','course_issue_reads','workspace_sessions'].map(async name=>[name,(await f.database.query(`SELECT * FROM speaking.${name} ORDER BY 1`)).rows])));
  const before=await capture();
  await t.test('平台只看到公共课程和平台接收的问题，提醒不暴露学生明细或密钥',async()=>{
    const view=await home.read(f.platform.id);
    assert.equal(view.todo.find(x=>x.key==='review').count,1);assert.equal(view.todo.find(x=>x.key==='publish').count,0);
    assert.equal(view.todo.find(x=>x.key==='authoring').count,0);assert.equal(view.todo.find(x=>x.key==='issues').count,1);
    assert.ok(view.todo.find(x=>x.key==='issues').items[0].href.includes(issue.id));
    assert.ok(view.alerts.some(x=>x.title==='机构服务到期提醒'));assert.ok(view.alerts.some(x=>x.title==='服务额度不足'));
    const text=JSON.stringify(view);for(const id of [privateCourse.draft.id,pending.draft.id,beta.draft.id,privateCourse.job.id])assert.equal(text.includes(id),false);
    for(const textToHide of ['fixture-not-a-real-key','config_snapshot','reproduction','proposal','transcript','student_alpha'])assert.equal(text.includes(textToHide),false);
  });
  await t.test('机构负责人看到本机构工作与班级，不混入平台或其他机构',async()=>{
    const view=await home.read(f.owner.id,{area:'org',tenantId:f.alpha.id});
    assert.equal(view.todo.find(x=>x.key==='review').count,1);assert.equal(view.todo.find(x=>x.key==='publish').count,1);
    assert.equal(view.todo.find(x=>x.key==='authoring').count,0);assert.equal(view.classes,1);
    const text=JSON.stringify(view);assert.ok(text.includes(privateCourse.job.id));assert.ok(text.includes(group.id));
    assert.equal(text.includes(publicCourse.draft.id),false);assert.equal(text.includes(beta.draft.id),false);
    assert.equal(text.includes('调用剩余'),false);assert.equal(text.includes('CNY'),false);assert.equal(text.includes('/admin'),false);
  });
  await t.test('教师仅看到自己或协作工作稿；仅审核权限不会开放编课记录',async()=>{
    const second=await f.account('second_home_teacher'),member=await f.tenants.addMember(f.owner.id,f.alpha.id,{userId:second.id,displayName:'另一位教师',roles:['teacher']});
    await h.materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:member.id,enabled:true});
    const empty=await home.read(second.id,{area:'teach',tenantId:f.alpha.id});assert.equal(empty.classes,0);assert.equal(empty.recent.length,0);assert.equal(empty.todo.some(x=>x.key==='review'),false);assert.equal(empty.todo.find(x=>x.key==='authoring').count,0);
    await h.materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:member.id,enabled:false});
    await h.publication.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:member.id,canReview:true,canPublish:false});
    const reviewer=await home.read(second.id,{area:'teach',tenantId:f.alpha.id});assert.equal(reviewer.todo.find(x=>x.key==='review').count,1);assert.equal(reviewer.todo.some(x=>x.key==='publish'),false);assert.equal(reviewer.todo.some(x=>x.key==='authoring'),false);assert.equal(reviewer.recent.length,0);
    assert.equal(JSON.stringify(reviewer).includes(privateCourse.draft.id),false);
    const author=await home.read(f.teacher.id,{area:'teach',tenantId:f.alpha.id});assert.equal(author.classes,1);assert.ok(author.recent.some(x=>x.items?.some(c=>c.href.includes(privateCourse.job.id))));
    await h.materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:false});
    const revoked=await home.read(f.teacher.id,{area:'teach',tenantId:f.alpha.id});assert.equal(revoked.recent.some(x=>x.href.includes(privateCourse.draft.id)),false);assert.equal(revoked.todo.some(x=>x.key==='authoring'),false);
  });
  await t.test('学生、错误身份、跨机构和撤销后的权限不能读取汇总',async()=>{
    await assert.rejects(home.read(f.student.id),e=>e.status===403);
    await assert.rejects(home.read(f.teacher.id,{area:'org',tenantId:f.alpha.id}),e=>e.status===403);
    await assert.rejects(home.read(f.owner.id,{area:'org',tenantId:f.beta.id}),e=>[403,404].includes(e.status));
    await assert.rejects(home.read(f.student.id,{area:'teach',tenantId:f.alpha.id}),e=>e.status===403);
  });
  // Permission changes above are outside these content tables; dashboard reads never mark items read or consume quotas.
  assert.deepEqual(await capture(),before);
});

test('工作台 HTTP 需要当前会话和匹配机构，公开汇总不能借参数读取私有工作',async t=>{
  const f=await accountFixture(t),server=createWorkspaceApp(f);server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;});
  assert.equal((await fetch(`${f.baseURL}/api/workspace/home`)).status,401);
  const login=await f.signIn(f.owner),context=await(await fetch(`${f.baseURL}/api/workspace/context`,{headers:{cookie:login.cookie}})).json();
  assert.equal((await fetch(`${f.baseURL}/api/workspace/home?area=platform`,{headers:{cookie:login.cookie}})).status,403);
  assert.equal((await fetch(`${f.baseURL}/api/workspace/home?area=org`,{headers:{cookie:login.cookie,'X-Tenant-Id':f.alpha.id}})).status,409);
  assert.equal((await fetch(`${f.baseURL}/api/workspace/switch`,{method:'POST',headers:{cookie:login.cookie,Origin:f.baseURL,'Content-Type':'application/json','X-CSRF-Token':context.csrf},body:JSON.stringify({tenantId:f.alpha.id})})).status,200);
  assert.equal((await fetch(`${f.baseURL}/api/workspace/home?area=org`,{headers:{cookie:login.cookie,'X-Tenant-Id':f.beta.id}})).status,409);
  const view=await fetch(`${f.baseURL}/api/workspace/home?area=org`,{headers:{cookie:login.cookie,'X-Tenant-Id':f.alpha.id}});assert.equal(view.status,200);assert.equal((await view.json()).area,'org');
  assert.equal((await fetch(`${f.baseURL}/workspace-home.js`)).status,200);
  const curricula=await fetch(`${f.baseURL}/workspace-curricula.js`);assert.equal(curricula.status,200);assert.match(curricula.headers.get('content-type'),/javascript/);
});

test('同一课程只汇总最新有效制作进度，已采用方案压住旧失败与旧修订，计数与列表一致',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const home=createWorkspaceHome(f.database),c=await h.make({actor:f.platform,tenant:null,shared:true});
  await f.database.query("UPDATE speaking.authoring_jobs SET status='needs_revision' WHERE id=$1",[c.job.id]);
  const revise=async()=>{const j=await h.authoring.create(f.platform.id,null,{requestId:randomUUID(),selectionId:c.selection.id,draftId:c.draft.id,revision:1,feedback:'修订课程'});await h.authoring.runNext();await h.authoring.runNext();return j;};
  const old=await revise();await f.database.query("UPDATE speaking.authoring_jobs SET status='needs_revision' WHERE id=$1",[old.id]);
  const latest=await revise();
  const todo=async()=>(await home.read(f.platform.id)).todo.find(x=>x.key==='authoring');
  let view=await todo();assert.equal(view.count,1);assert.equal(view.items.length,1);assert.ok(view.items[0].href.includes(c.job.id));assert.equal(view.items[0].status,'修改待采用');
  await h.authoring.adopt(f.platform.id,null,latest.id,{revision:1});
  view=await todo();assert.equal(view.count,0);assert.equal(view.items.length,0);
  const failed=await h.authoring.create(f.platform.id,null,{requestId:randomUUID(),selectionId:c.selection.id});
  await f.database.query("UPDATE speaking.authoring_jobs SET status='failed' WHERE id=$1",[failed.id]);
  view=await todo();assert.equal(view.count,1);assert.ok(view.items[0].href.includes(failed.id));
  assert.equal((await f.database.query('SELECT status FROM speaking.authoring_jobs WHERE id=$1',[old.id])).rows[0].status,'needs_revision');
});
