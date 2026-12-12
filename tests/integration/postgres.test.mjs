import {previewRuntimeOptions} from '../helpers/preview-runtime.mjs';
import {skipMissingArt} from '../helpers/art-preparation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPostgresDatabase } from '../../server/database.mjs';
import { postgresTarget } from '../../scripts/pg-operations.mjs';
import { accountFixture } from '../helpers/accounts.mjs';
import { seedLearning } from '../helpers/learning.mjs';
import { createServiceUsage, reserveService } from '../../server/service-usage.mjs';
import { createLearningRetention } from '../../server/learning-retention.mjs';
import { migrateDatabase } from '../../server/database-migrations.mjs';
import { exerciseInstitutionHttp } from '../helpers/institution-http-flow.mjs';
import { createGuardianLinks } from '../../server/guardian-links.mjs';
import { createFamilyLearning } from '../../server/family-learning.mjs';
import { createContentMaterials } from '../../server/content-materials.mjs';
import { parseMaterialFile } from '../../server/material-parser.mjs';
import { tinyPdf } from '../helpers/material-files.mjs';
import {createFixtureModels as createAuthoringModels} from '../helpers/model-certification.mjs';
import { createCourseAuthoring } from '../../server/course-authoring.mjs';
import { syntheticProposal,syntheticUnderstanding,syntheticReview } from '../helpers/authoring-fixture.mjs';
import { publicationFixture } from '../helpers/publication-fixture.mjs';
import { assertPublicationUsable,restorePublishedActivities } from '../../server/course-publication.mjs';
import { activityFixture } from '../helpers/activity-fixture.mjs';
import { summarizeLearningReport } from '../../server/learning-feedback.mjs';
import { createCourseIssues } from '../../server/course-issues.mjs';
import { batchFixture } from '../helpers/batch-fixture.mjs';
import { createAuthoringBatches } from '../../server/authoring-batches.mjs';
import { createWorkspaceHome } from '../../server/workspace-home.mjs';
import { authoringWorkflowSample } from '../../server/authoring-http.mjs';

// Intentionally outside tests/*.test.mjs: absence of real PostgreSQL is a
// failing prerequisite, never an automatically skipped/passing classroom check.
test('I6 真实 PostgreSQL：双机构隔离、十连接竞争、幂等与清除', async t => {
  const url = process.env.SPEAKING_I6_TEST_DATABASE_URL;
  assert.ok(url, '请配置 SPEAKING_I6_TEST_DATABASE_URL，指向全新的专用合成测试库。');
  assert.match(postgresTarget(url).database, /^speaking_i6_[a-z0-9_]+$/u, '测试库须以 speaking_i6_ 开头。');
  const database = createPostgresDatabase({ connectionString: url, max: 12 });
  t.after(() => database.close());
  const schemas = await database.query("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%'");
  const objects = await database.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'");
  assert.equal(schemas.rows[0].n + objects.rows[0].n, 0, '仅允许全新的空数据库，不会清空已有库。');
  const migrations = await Promise.all([migrateDatabase(database), migrateDatabase(database)]);
  assert.deepEqual(migrations.map(item => item.applied.length).sort((a,b) => a-b), [0, migrations[0].version]);
  const pids = await Promise.all(Array.from({ length: 10 }, () => database.query('SELECT pg_backend_pid() AS pid, pg_sleep(0.1)')));
  assert.ok(new Set(pids.map(result => result.rows[0].pid)).size >= 2, '必须使用不同 PostgreSQL 后端连接。');
  // Fixture owns normal auth and service calls; outer lifecycle owns this pool.
  const f = await accountFixture({ after() {} }, { database });
  await t.test('十连接重放同一完整流程只派发一次，三阶段产物与预算可恢复',async()=>{
    const seen=[];
    const models=createAuthoringModels(database,{secret:f.secret,env:{},invoke:async args=>{
      seen.push(args.purpose);
      if(args.purpose==='generate')assert.equal(args.input.understanding.summary,syntheticUnderstanding.summary);
      if(args.purpose==='review')assert.equal(args.input.proposal.title,'教室对话');
      return {data:args.purpose==='understand'?syntheticUnderstanding:args.purpose==='generate'?syntheticProposal(args.input.sources):syntheticReview,tokens:{input:40,output:60}};
    }});
    const c=await models.save(f.platform.id,{name:'合成流程并发',protocol:'openai-compatible',baseURL:'https://example.invalid',model:'synthetic',vision:false,apiKey:'synthetic-workflow-key'});
    const sample=await authoringWorkflowSample(),input={confirmed:true,requestId:randomUUID()};
    await Promise.all(Array.from({length:10},()=>models.validateWorkflow(f.platform.id,c.id,input,sample)));
    let state;
    for(let i=0;i<300;i++){state=await models.workflowStatus(f.platform.id,input.requestId);if(state.passed!==null)break;await new Promise(resolve=>setTimeout(resolve,10));}
    assert.equal(state.passed,true);assert.deepEqual(seen,['understand','generate','review']);
    const row=(await database.query('SELECT budget_id FROM speaking.authoring_workflow_tests WHERE id=$1',[input.requestId])).rows[0];
    const counts=(await database.query('SELECT count(*)::int n,sum(c.token_total)::int tokens FROM speaking.authoring_calls c JOIN speaking.authoring_call_outputs o ON o.call_id=c.id WHERE c.budget_id=$1',[row.budget_id])).rows[0];
    assert.deepEqual(counts,{n:3,tokens:300});
    const restarted=createAuthoringModels(database,{secret:f.secret,env:{},invoke:async()=>{throw Error('must not dispatch');}});
    assert.equal((await restarted.validateWorkflow(f.platform.id,c.id,input,sample)).passed,true);
    assert.equal((await restarted.list(f.platform.id)).bindings.length,0);
    await models.close();await restarted.close();
  });
  await t.test('模型配置并发修改只产生一个后继，原配置与启用绑定不被覆盖',async()=>{
    const models=createAuthoringModels(database,{secret:f.secret,env:{}}),original=await models.save(f.platform.id,{name:'编辑并发验证',protocol:'openai-compatible',baseURL:'https://example.com',model:'before',vision:false,apiKey:'synthetic-edit-key'});
    const input={name:'新配置',protocol:'openai-compatible',baseURL:'https://example.com/v1',model:'after',vision:true,keepCredential:true};
    const results=await Promise.allSettled(Array.from({length:10},()=>models.edit(f.platform.id,original.id,input)));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.ok(results.filter(r=>r.status==='rejected').every(r=>r.reason.code==='AUTHORING_CHANGED'));
    const list=await models.list(f.platform.id);assert.ok(list.connections.find(c=>c.id===original.id).replacedBy);assert.equal((await models.connection(original.id)).model,'before');
    assert.equal((await database.query('SELECT count(*)::int n FROM speaking.authoring_connections WHERE previous_id=$1',[original.id])).rows[0].n,1);
  });
  const l = await seedLearning(f);
  const request = { taskId: l.task.id, requestId: randomUUID() };
  const starts = await Promise.allSettled(Array.from({ length: 10 }, () => l.learning.start(l.principal, request)));
  const completed = starts.filter(item => item.status === 'fulfilled');
  assert.ok(completed.length > 0);
  assert.equal(new Set(completed.map(item => item.value.id)).size, 1);
  assert.ok(starts.filter(item => item.status === 'rejected').every(item => item.reason.code === 'SESSION_PENDING'));
  const sessionId = completed[0].value.id;
  assert.equal((await database.query("SELECT count(*)::int AS n FROM speaking.service_reservations WHERE tenant_id=$1 AND kind='practice'", [f.alpha.id])).rows[0].n, 1);
  await assert.rejects(l.learning.get({ ...l.principal, tenantId: f.beta.id }, sessionId));
  const usage = createServiceUsage(database), period = (await usage.read(f.platform.id, f.alpha.id)).periods[0];
  await usage.savePeriod(f.platform.id, f.alpha.id, { id: period.id, startsAt: period.startsAt, endsAt: period.endsAt, enabled: true, practiceLimit: 100, assessmentLimit: 3, callLimit: 1000 });
  const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => database.transaction(tx => reserveService(tx, {
    tenantId: f.alpha.id, sessionId, kind: 'assessment', key: `concurrency-${i}`,
  }))));
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 3);
  assert.ok(attempts.filter(item => item.status === 'rejected').every(item => item.reason.code === 'SERVICE_ALLOWANCE'));
  const retention = createLearningRetention(database), preview = await retention.preview(f.owner.id, f.alpha.id, f.studentMember.id);
  const deletes = await Promise.all(Array.from({ length: 10 }, () => retention.deleteStudent(f.owner.id, f.alpha.id, f.studentMember.id, { confirmed: true, before: preview.before })));
  assert.equal(deletes.reduce((sum, result) => sum + result.deleted, 0), 1);
  await assert.rejects(l.learning.get(l.principal, sessionId), { code: 'LEARNING_CONTENT_DELETED' });
  assert.equal((await usage.read(f.platform.id, f.alpha.id)).periods[0].assessmentsUsed, 3);
  await exerciseInstitutionHttp(f, l);
  await t.test('I7a 家长邀请、接受与撤销在真实多连接下保持唯一和授权顺序',async()=>{
    const parent=await f.account('guardian_pg'),guardians=createGuardianLinks(database);
    const input={studentId:f.studentMember.id,username:parent.username,scopes:['learning_summary','recording_authorization'],verificationReference:'SYNTHETIC-PG-GUARDIAN',confirmed:true};
    const invitations=await Promise.allSettled(Array.from({length:10},()=>guardians.createInvitation(f.owner.id,f.alpha.id,input)));
    assert.equal(invitations.filter(r=>r.status==='fulfilled').length,1);
    assert.ok(invitations.filter(r=>r.status==='rejected').every(r=>r.reason.code==='GUARDIAN_LINK_EXISTS'));
    const invite=invitations.find(r=>r.status==='fulfilled').value;
    const accepts=await Promise.allSettled(Array.from({length:10},()=>guardians.accept(parent.id,invite.token,{confirmed:true})));
    assert.equal(accepts.filter(r=>r.status==='fulfilled').length,1);
    assert.ok(accepts.filter(r=>r.status==='rejected').every(r=>r.reason.code==='GUARDIAN_INVITATION_UNAVAILABLE'));
    const family=createFamilyLearning(database),policy=(await family.authorization(parent.id,f.alpha.id,invite.id)).notice;
    await family.grant(parent.id,f.alpha.id,invite.id,{confirmed:true,noticeVersion:policy.version,retentionDays:policy.retentionDays,expiresAt:new Date(Date.now()+86400000).toISOString()});
    const summary=await family.summary(parent.id,f.alpha.id,invite.id);assert.ok(summary.tasks.length>0);
    await Promise.all(Array.from({length:10},()=>family.revoke(parent.id,f.alpha.id,invite.id)));
    await assert.rejects(l.teaching.assertStudentCanRecord(f.student.id,f.alpha.id),{code:'RECORDING_NOT_AUTHORIZED'});
    assert.equal((await database.query("SELECT count(*)::int n FROM speaking.audit_events WHERE action='student.authorization_revoked' AND actor_id=$1 AND details->>'guardianLinkId'=$2",[parent.id,invite.id])).rows[0].n,1);
    await l.grant();
    let entered;const reading=new Promise(resolve=>{entered=resolve;});
    const read=guardians.withChildAccess(parent.id,f.alpha.id,invite.id,'learning_summary',async tx=>{entered();await tx.query('SELECT pg_sleep(0.15)');return 'read before revocation';});
    await reading;
    const revoke=guardians.revoke(f.owner.id,f.alpha.id,invite.id);
    assert.equal(await read,'read before revocation');await revoke;
    await assert.rejects(guardians.withChildAccess(parent.id,f.alpha.id,invite.id,'learning_summary',()=>true),{code:'GUARDIAN_LINK_UNAVAILABLE'});
    assert.equal((await database.query("SELECT count(*)::int n FROM speaking.audit_events WHERE action='guardian.link.revoked' AND target_id=$1",[invite.id])).rows[0].n,1);
  });
  await t.test('I8a1 公共复用、并发上传幂等与跨进程作业领取',async()=>{
    let parses=0;
    const parser=async(...args)=>{parses++;return parseMaterialFile(...args);};
    const one=createContentMaterials(database,{autoRun:false,parser}),two=createContentMaterials(database,{autoRun:false,parser});
    try {
      const pdf=tinyPdf(),args={requestId:randomUUID(),title:'Synthetic shared PDF',kind:'pdf',files:[{name:'lesson.pdf',size:pdf.length,mimeType:'application/pdf'}],usageNote:'Self-authored acceptance material',allowAdapt:true,allowDownload:false};
      const created=await Promise.all(Array.from({length:10},()=>one.create(f.platform.id,null,args)));
      assert.equal(new Set(created.map(r=>r.id)).size,1);
      const source=created[0];await one.upload(f.platform.id,null,source.id,source.files[0].id,pdf);
      const request={requestId:randomUUID(),version:source.version,pages:[1,2]};
      const queued=await Promise.all(Array.from({length:10},()=>one.start(f.platform.id,null,source.id,request)));
      assert.equal(new Set(queued.map(r=>r.id)).size,1);
      await Promise.all([one.runNext(),two.runNext()]);assert.equal(parses,1);
      const prepared=await one.get(f.platform.id,null,source.id);assert.equal(prepared.job.status,'succeeded');
      assert.match(prepared.pages[0].text,/Lesson 1/);
      await one.changeState(f.platform.id,null,source.id,{version:prepared.version,action:'share',confirmed:true});
      const selected=await one.select(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),revision:prepared.revision,pages:[1]});
      await assert.rejects(one.getSelection(f.other.id,f.beta.id,selected.id),{code:'MATERIAL_NOT_FOUND'});
      assert.equal((await one.get(f.other.id,f.beta.id,source.id)).canEdit,false);
      assert.ok((await one.binary(f.owner.id,f.alpha.id,source.id,prepared.pages[0].previewId,'preview',prepared.revision)).bytes.length);
    }finally{await one.close();await two.close();}
  });
  await t.test('整份 PDF 多连接续做幂等，已完成批次不会重做',async()=>{
    let broken=true,parses=0;
    const parser=async input=>{parses++;if(input.selectedPages[0]===21&&broken){broken=false;throw Error('synthetic interruption');}return{pageCount:42,pages:(input.selectedPages.length?input.selectedPages:Array.from({length:20},(_,i)=>i+1)).map(number=>({number,state:'ready',kind:'text',text:`Page ${number}`}))};};
    const one=createContentMaterials(database,{autoRun:false,parser}),two=createContentMaterials(database,{autoRun:false,parser});
    try{
      const bytes=tinyPdf(42),m=await one.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:'合成整份 PDF 恢复测试',kind:'pdf',files:[{name:'whole.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic local PDF',allowAdapt:true,allowDownload:false});
      await one.upload(f.owner.id,f.alpha.id,m.id,m.files[0].id,bytes);
      const j=await one.start(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),version:m.version});await one.runNext();let d=await one.get(f.owner.id,f.alpha.id,m.id);assert.equal(d.job.progress.completed,20);
      const resumed=await Promise.all(Array.from({length:10},(_,i)=>(i%2?one:two).resume(f.owner.id,f.alpha.id,m.id,{jobId:j.id,version:d.version})));assert.ok(resumed.every(r=>r.id===j.id));
      await Promise.all([one.runNext(),two.runNext()]);d=await one.get(f.owner.id,f.alpha.id,m.id);assert.equal(d.job.status,'succeeded');assert.equal(d.job.progress.completed,42);assert.equal(parses,4);
    }finally{await one.close();await two.close();}
  });
  await t.test('I8a2 十次请求幂等、双工作进程领取、固定模型与预演恢复',async()=>{
    const materials=createContentMaterials(database,{autoRun:false});let invokes=0;
    const models=createAuthoringModels(database,{secret:f.secret,env:{},invoke:async args=>{invokes++;return{data:args.purpose==='understand'?syntheticUnderstanding:args.purpose==='generate'?syntheticProposal(args.input.sources):syntheticReview,tokens:{input:40,output:30}};}});
    const one=createCourseAuthoring(database,{courseFormat:'task-package-v2',materials,models,previewOptions:previewRuntimeOptions(),autoRun:false}),two=createCourseAuthoring(database,{courseFormat:'task-package-v2',materials,models,previewOptions:previewRuntimeOptions(),autoRun:false});
    try{
      const c=await models.save(f.platform.id,{name:'Isolated fixture connection',protocol:'openai-compatible',baseURL:'https://example.com',model:'synthetic',vision:false,apiKey:'fixture-not-a-real-key'});
      for(const use of ['understand','generate','review']){await models.certifyFixture(f.platform.id,c.id,use,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await models.activate(f.platform.id,c.id,use);}
      const policy=(await models.list(f.platform.id)).policy;await models.updatePolicy(f.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000});
      const source=await materials.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:'Authoring restoration fixture',kind:'text',text:'The robot is drawing.',files:[],usageNote:'Self-authored synthetic acceptance',allowAdapt:true,allowDownload:false});
      const selection=await materials.select(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),revision:1,pages:[1]}),input={requestId:randomUUID(),selectionId:selection.id};
      const created=await Promise.all(Array.from({length:10},()=>one.create(f.owner.id,f.alpha.id,input)));assert.equal(new Set(created.map(j=>j.id)).size,1);
      await Promise.all([one.runNext(),two.runNext()]);assert.equal(invokes,4);await one.runNext();await two.runNext();assert.equal(invokes,6);
      const result=await one.get(f.owner.id,f.alpha.id,created[0].id);assert.equal(result.status,'reviewable');
      await assert.rejects(one.getDraft(f.other.id,f.beta.id,result.draftId),{code:'AUTHORING_NOT_FOUND'});
      await skipMissingArt(database,result.draftId);
      const p=await one.preview(f.owner.id,f.alpha.id,result.draftId,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()});
      const restored=await two.preview(f.owner.id,f.alpha.id,result.draftId,{revision:1,activityId:'first',previewId:p.id});assert.equal(restored.response,p.response);
      assert.equal((await database.query('SELECT count(*)::integer n FROM speaking.authoring_previews WHERE draft_id=$1',[result.draftId])).rows[0].n,1);
    }finally{await one.close();await two.close();await materials.close();}
  });
  await t.test('I8a3 并发审核发布幂等、固定运行包、修订保留和停止语义',async()=>{
    const h=await publicationFixture(f);
    try{
      const c=await h.make();await h.preview(c);
      const submission=h.submission(1),submitted=await Promise.all(Array.from({length:10},()=>h.publication.submit(f.teacher.id,f.alpha.id,c.draft.id,submission)));assert.equal(new Set(submitted.map(r=>r.reviewId)).size,1);
      const home=createWorkspaceHome(database),reservationsBefore=(await database.query('SELECT count(*)::int n FROM speaking.service_reservations')).rows[0].n;
      const overview=await home.read(f.owner.id,{area:'org',tenantId:f.alpha.id});assert.ok(overview.todo.find(x=>x.key==='review').count>=1);assert.ok(overview.todo.find(x=>x.key==='review').items.some(x=>x.href.includes(c.draft.id)));
      const platformHome=await home.read(f.platform.id);assert.equal(JSON.stringify(platformHome).includes(c.draft.id),false);
      assert.equal((await database.query('SELECT count(*)::int n FROM speaking.service_reservations')).rows[0].n,reservationsBefore);
      const reviewId=submitted[0].reviewId;await h.publication.decide(f.owner.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1,reviewId,decision:'approve',note:'合成验收教学审核',confirmed:true});
      const released=await Promise.all(Array.from({length:10},()=>h.publication.publish(f.owner.id,f.alpha.id,c.draft.id,h.publishInput(1,reviewId,f.alpha.id))));assert.equal(new Set(released.map(r=>r.publicationId)).size,1);
      const pub=released[0].publicationId,snapshot=(await database.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[pub])).rows[0].snapshot;
      assert.equal(restorePublishedActivities(snapshot)[0].id,'first');
      await h.publication.createRevision(f.teacher.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1});assert.deepEqual((await database.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[pub])).rows[0].snapshot,snapshot);
      await h.publication.changeState(f.owner.id,f.alpha.id,pub,{requestId:randomUUID(),version:1,action:'stop',reason:'合成验收暂停',confirmed:true});await assert.rejects(database.transaction(tx=>assertPublicationUsable(tx,pub,f.alpha.id)),{code:'CONTENT_UNAVAILABLE'});await database.transaction(tx=>assertPublicationUsable(tx,pub,f.alpha.id,{continuation:true}));
      await assert.rejects(h.publication.published(f.other.id,f.beta.id,pub),{code:'CONTENT_NOT_FOUND'});
      await h.publication.changeState(f.owner.id,f.alpha.id,pub,{requestId:randomUUID(),version:2,action:'restore',reason:'合成验收恢复当前正式版',confirmed:true});
      await h.preview(c);const nextReview=await h.approve(c);
      const replacements=await Promise.all(Array.from({length:10},()=>h.publication.publish(f.owner.id,f.alpha.id,c.draft.id,h.publishInput(2,nextReview.reviewId,f.alpha.id))));
      assert.equal(new Set(replacements.map(r=>r.publicationId)).size,1);
      const retired=await h.publication.published(f.owner.id,f.alpha.id,pub);assert.equal(retired.state,'stopped');assert.equal(retired.isHistorical,true);
      assert.deepEqual((await database.query('SELECT snapshot FROM speaking.course_publications WHERE id=$1',[pub])).rows[0].snapshot,snapshot);
      assert.equal((await database.query("SELECT count(*)::int n FROM speaking.course_publication_state WHERE course_id=$1 AND state='active'",[c.draft.id])).rows[0].n,1);
      await assert.rejects(database.query("UPDATE speaking.course_publication_state SET state='active' WHERE publication_id=$1",[pub]),{code:'23505'});
      await assert.rejects(h.publication.changeState(f.owner.id,f.alpha.id,pub,{requestId:randomUUID(),version:retired.version,action:'restore',reason:'历史版不能直接恢复上线',confirmed:true}),{code:'CONTENT_HISTORICAL_VERSION'});
    }finally{await h.close();}
  });
  await t.test('I8a4 真实事务中固定活动布置、并发开始不重复计次、恢复进度及撤销保护',async()=>{
    await l.grant();const a=await activityFixture(f,{learningSeed:l});
    try{
      const input=a.input(),assigned=await Promise.all(Array.from({length:10},()=>a.catalog.assign(f.teacher.id,f.alpha.id,input)));assert.equal(new Set(assigned.map(r=>r.id)).size,1);const task=assigned[0];
      const requestId=randomUUID(),starts=await Promise.allSettled(Array.from({length:10},()=>a.start(task,'first',requestId))),done=starts.filter(r=>r.status==='fulfilled');assert.ok(done.length);assert.equal(new Set(done.map(r=>r.value.id)).size,1);assert.ok(starts.filter(r=>r.status==='rejected').every(r=>r.reason.code==='SESSION_PENDING'));
      await a.complete(done[0].value);let second=await a.start(task,'activity-2');second=await a.act(second,'submit','The robot is drawing.');assert.equal((await a.start(task,'activity-2')).id,second.id);
      assert.equal((await database.query('SELECT count(*)::int n FROM speaking.learning_sessions WHERE task_id=$1',[task.id])).rows[0].n,2);
      await a.learning.stop(a.principal,second.id);second=await a.complete(await a.start(task,'activity-2'));assert.equal(second.taskProgress.completed,true);assert.equal(summarizeLearningReport(await a.catalog.results(f.teacher.id,f.alpha.id,task.id)).completed,1);
      const before=(await database.query('SELECT assignment_snapshot FROM speaking.learning_tasks WHERE id=$1',[task.id])).rows[0].assignment_snapshot;
      await a.h.publication.changeState(f.owner.id,f.alpha.id,a.release.publicationId,{requestId:randomUUID(),version:1,action:'revoke',reason:'合成验收撤销',confirmed:true});await assert.rejects(a.start(task,'first'),{code:'CONTENT_UNAVAILABLE'});
      assert.deepEqual((await database.query('SELECT assignment_snapshot FROM speaking.learning_tasks WHERE id=$1',[task.id])).rows[0].assignment_snapshot,before);assert.equal((await a.learning.get(a.principal,second.id)).taskProgress.completed,true);
    }finally{await a.h.close();}
  });
  await t.test('I8a5 公共课程问题并发提交/认领、换来源修订发布、机构验证与不可变历史',async()=>{
    const h=await publicationFixture(f),s=createCourseIssues(database,{courseFormat:'task-package-v2',publication:h.publication,materials:h.materials,models:h.models});
    try{
      const course=await h.make({actor:f.platform,tenant:null,shared:true});await h.preview(course);const review=await h.approve(course),original=await h.publication.publish(f.platform.id,null,course.draft.id,h.publishInput(1,review.reviewId,null));
      const input={requestId:randomUUID(),publicationId:original.publicationId,activityId:'first',category:'material',title:'需要核对替换来源',reproduction:'按文字材料进入教室任务，核对引用范围与目标示例，希望替换为有效材料。',privacyConfirmed:true};
      const created=await Promise.all(Array.from({length:10},()=>s.create(f.teacher.id,f.alpha.id,input)));assert.equal(new Set(created.map(r=>r.id)).size,1);const issue=created[0];
      const claim={requestId:randomUUID(),version:1},claimed=await Promise.all(Array.from({length:10},()=>s.claim(f.platform.id,null,issue.id,claim)));assert.equal(new Set(claimed.map(r=>r.version)).size,1);
      const source=await h.materials.get(f.platform.id,null,course.source.id);await h.materials.changeState(f.platform.id,null,source.id,{version:source.version,action:'revoke',confirmed:true});
      const fresh=await h.materials.create(f.platform.id,null,{requestId:randomUUID(),title:'合成验收替换材料',kind:'text',text:'The robot is drawing.',files:[],usageNote:'Synthetic self authored replacement',allowAdapt:true,allowDownload:false});await h.materials.changeState(f.platform.id,null,fresh.id,{version:fresh.version,action:'share',confirmed:true});const selection=await h.materials.select(f.platform.id,null,fresh.id,{requestId:randomUUID(),revision:1,pages:[1]});
      const request={requestId:randomUUID(),version:2,selectionId:selection.id,instructions:'根据有效的新材料重新制作教室对话，保留明确的提问和帮助目标。',confirmed:true};
      const jobs=await Promise.all(Array.from({length:10},()=>s.revision(f.platform.id,null,issue.id,request)));assert.equal(new Set(jobs.map(r=>r.jobId)).size,1);
      for(let i=0;i<3;i++)await h.authoring.runNext();const done=await h.authoring.get(f.platform.id,null,jobs[0].jobId),replacement={actor:f.platform,tenant:null,draft:{id:done.draftId}};await h.preview(replacement);const accepted=await h.approve(replacement),published=await h.publication.publish(f.platform.id,null,done.draftId,h.publishInput(1,accepted.reviewId,null));
      await s.verification(f.platform.id,null,issue.id,{requestId:randomUUID(),version:3,kind:'revision',replacementPublicationId:published.publicationId,note:'新材料已完成课程生成、有限文字预演及审核发布，请按目标核对修订结果。'});
      await s.verify(f.teacher.id,f.alpha.id,issue.id,{requestId:randomUUID(),version:4,accepted:true,confirmed:true,note:'已核对替换材料与课程目标，确认修订结果符合这次问题要求。'});
      assert.equal((await s.detail(f.platform.id,null,issue.id)).state,'resolved');await assert.rejects(s.detail(f.other.id,f.beta.id,issue.id),{code:'ISSUE_NOT_FOUND'});
      assert.equal((await h.publication.published(f.teacher.id,f.alpha.id,original.publicationId)).state,'revoked');assert.equal((await h.publication.published(f.teacher.id,f.alpha.id,published.publicationId)).assignable,true);
    }finally{await h.close();}
  });
  await t.test('上传后等待课程设置：多连接确认只建一份具名方案和预算，不自动分析或生成草稿',async()=>{
    const h=await batchFixture(f,{pages:4}),other=createAuthoringBatches(database,{courseFormat:'task-package-v2',materials:h.materials,models:h.models,authoring:h.authoring,autoRun:false});
    try{
      const bytes=tinyPdf(4),actor=f.owner.id,tenant=f.alpha.id,source=await h.materials.create(actor,tenant,{requestId:randomUUID(),title:'合成自动准备教材',kind:'pdf',files:[{name:'auto.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic local PDF',allowAdapt:true,allowDownload:false,prepareCourses:true});
      await h.materials.upload(actor,tenant,source.id,source.files[0].id,bytes);
      await Promise.all([h.batches.runNext(),other.runNext()]);await h.drain(h.materials);
      await Promise.all([h.batches.runNext(),other.runNext()]);await h.drain();
      const prepared=await h.materials.get(actor,tenant,source.id);assert.equal(prepared.preparation.status,'awaiting_pages');assert.equal(prepared.preparation.planId,null);assert.equal(h.calls.length,0);
      const start={requestId:randomUUID(),title:'显式确认的口语课程',materialId:source.id,revision:prepared.revision,preparationId:prepared.preparation.id};
      const started=await Promise.all([h.batches.createPlan(actor,tenant,start),other.createPlan(actor,tenant,start)]);assert.equal(started[0].id,started[1].id);await h.drain();
      const saved=await h.materials.get(actor,tenant,source.id),plan=await h.batches.getPlan(actor,tenant,saved.preparation.planId);assert.equal(plan.revision,1);assert.equal(plan.source.requestedPages.length,4);
      await Promise.all(Array.from({length:10},()=>h.materials.prepare(actor,tenant,source.id,{version:saved.version})));await h.drain();
      assert.equal((await database.query('SELECT count(*)::int n FROM speaking.authoring_plans WHERE material_id=$1',[source.id])).rows[0].n,1);
      assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan').length,1);assert.equal(plan.budget.used,140);
      assert.equal((await database.query('SELECT count(*)::int n FROM speaking.authoring_batches WHERE plan_id=$1',[plan.id])).rows[0].n,0);
      const held=await h.materials.create(actor,tenant,{requestId:randomUUID(),title:'合成范围确认',kind:'pdf',files:[{name:'scope.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic local PDF',allowAdapt:true,allowDownload:false,prepareCourses:true,reviewPages:true});
      await h.materials.upload(actor,tenant,held.id,held.files[0].id,bytes);await h.drain();await h.drain(h.materials);await Promise.all([h.batches.runNext(),other.runNext()]);await h.drain();
      const ready=await h.materials.get(actor,tenant,held.id);assert.equal(ready.preparation.status,'awaiting_pages');assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan').length,1);
      const scope={version:ready.version,preparationId:ready.preparation.id,excludedPages:[1,4]};await Promise.all(Array.from({length:10},()=>h.materials.confirmScope(actor,tenant,held.id,scope)));
      await Promise.all([h.batches.runNext(),other.runNext()]);await h.drain();const scopedSettings=await h.materials.get(actor,tenant,held.id);assert.equal(scopedSettings.preparation.planId,null);assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan').length,1);
      const scopeStart={requestId:randomUUID(),title:'确认范围后命名的课程',materialId:held.id,revision:scopedSettings.revision,preparationId:scopedSettings.preparation.id,pages:[2,3]};await Promise.all([h.batches.createPlan(actor,tenant,scopeStart),other.createPlan(actor,tenant,scopeStart)]);await h.drain();
      const chosen=await h.materials.get(actor,tenant,held.id),scoped=await h.batches.getPlan(actor,tenant,chosen.preparation.planId);
      assert.deepEqual(scoped.source.requestedPages,[2,3]);assert.equal(scoped.budget.used,140);assert.equal((await database.query('SELECT count(*)::int n FROM speaking.authoring_plans WHERE material_id=$1',[held.id])).rows[0].n,1);
      const unfinished=await h.batches.createPlan(actor,tenant,h.planInput());await h.batches.runNext();let progress=await h.batches.getPlan(actor,tenant,unfinished.id);const originalBudget=progress.budget.id;
      const replacement=await h.models.save(f.platform.id,{name:'Synthetic replacement',protocol:'openai-compatible',baseURL:'https://example.com',model:'replacement',vision:false,apiKey:'synthetic-replacement-only'});
      for(const purpose of ['understand','generate','review']){await h.models.certifyFixture(f.platform.id,replacement.id,purpose,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await h.models.activate(f.platform.id,replacement.id,purpose);}await h.models.revoke(f.platform.id,h.connection.id);
      await h.batches.runNext();progress=await h.batches.getPlan(actor,tenant,unfinished.id);assert.equal(progress.jobs[0].status,'waiting_service');assert.equal(progress.models.currentAvailable,true);
      const resume={requestId:randomUUID(),useCurrentModels:true};await Promise.all([h.batches.jobAction(actor,tenant,unfinished.id,progress.jobs[0].id,resume,'resume'),other.jobAction(actor,tenant,unfinished.id,progress.jobs[0].id,resume,'resume')]);await h.drain();progress=await h.batches.getPlan(actor,tenant,unfinished.id);
      assert.equal(progress.revision,1);assert.equal(progress.budget.id,originalBudget);assert.equal(progress.budget.used,140);assert.equal((await database.query('SELECT count(*)::int n FROM speaking.authoring_calls WHERE plan_job_id=$1',[progress.jobs[0].id])).rows[0].n,2);
    }finally{await other.close();await h.close();}
  });
  await t.test('I8a6 多连接拆课/批次幂等、并发限额、独立草稿和范围恢复',async()=>{
    let release,entered,block=false;const started=new Promise(r=>entered=r),hold=new Promise(r=>release=r);const h=await batchFixture(f,{pages:4,invoke:async args=>{if(block&&args.purpose==='understand'&&args.input.requirements?.coursePlan){block=false;entered();await hold;}}});
    const other=createAuthoringBatches(database,{courseFormat:'task-package-v2',materials:h.materials,models:h.models,authoring:h.authoring,autoRun:false}),worker=createCourseAuthoring(database,{courseFormat:'task-package-v2',materials:h.materials,models:h.models,publication:h.publication,autoRun:false});
    try{const input=h.planInput(),plans=await Promise.all(Array.from({length:10},()=>h.batches.createPlan(f.owner.id,f.alpha.id,input)));assert.equal(new Set(plans.map(p=>p.id)).size,1);const p=plans[0];await Promise.all([h.batches.runNext(),other.runNext()]);await h.drain();assert.equal((await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).revision,1);assert.equal(h.calls.filter(c=>c.input.workflow==='batch-scan').length,1);
      const policy=(await h.models.list(f.platform.id)).policy;await h.models.updatePolicy(f.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000,batchConcurrency:1});const req={requestId:randomUUID(),revision:1,lessonIds:['lesson-1','lesson-2']},created=await Promise.all(Array.from({length:10},()=>h.batches.createBatch(f.owner.id,f.alpha.id,p.id,req)));assert.equal(new Set(created.map(b=>b.id)).size,1);const batch=created[0];block=true;const active=h.authoring.runNext();await started;const before=h.calls.length;assert.equal(await worker.runNext(),false);assert.equal(h.calls.length,before);assert.equal((await database.query("SELECT count(*)::int AS n FROM speaking.authoring_calls WHERE batch_id=$1 AND status='running'",[batch.id])).rows[0].n,1);release();await active;await h.drain(h.authoring);const result=await h.batches.getBatch(f.owner.id,f.alpha.id,batch.id);assert.equal(result.completed,2);assert.ok(result.courses.every(c=>c.approval==='unreviewed'));await assert.rejects(other.getBatch(f.other.id,f.beta.id,batch.id),{code:'BATCH_NOT_FOUND'});const copied=await other.getBatch(f.owner.id,f.alpha.id,batch.id);assert.deepEqual(copied.courses,result.courses);assert.equal((await database.query('SELECT count(*)::int AS n FROM speaking.authoring_calls WHERE batch_id=$1',[batch.id])).rows[0].n,6);
    }finally{release();await worker.close();await other.close();await h.close();}
  });
  await t.test('同课 token 预算行锁阻止并发修订绕过，追加预算保留已用量',async()=>{
    const h=await batchFixture(f,{pages:2});
    try{
      const selection=await h.materials.select(f.owner.id,f.alpha.id,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
      const j=await h.authoring.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id});
      const request=()=>database.transaction(tx=>h.models.beginCall(tx,{id:randomUUID(),connectionId:h.connection.id,purpose:'understand',jobId:j.id,tenant:f.alpha.id,actor:f.owner.id}));
      const results=await Promise.allSettled(Array.from({length:10},request));
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.ok(results.filter(r=>r.status==='rejected').every(r=>r.reason.code==='AUTHORING_BATCH_BUSY'));
      const call=(await database.query('SELECT id FROM speaking.authoring_calls WHERE job_id=$1',[j.id])).rows[0];
      await h.models.finishCall(call.id,'succeeded',{input:40,output:30});
      const budget=(await h.authoring.get(f.owner.id,f.alpha.id,j.id)).budget;
      await h.authoring.updateBudget(f.owner.id,f.alpha.id,j.id,{limit:70,version:budget.version});
      await assert.rejects(request(),{code:'AUTHORING_LIMIT'});
      await h.authoring.updateBudget(f.owner.id,f.alpha.id,j.id,{limit:140,version:budget.version+1});
      await request();const current=(await h.authoring.get(f.owner.id,f.alpha.id,j.id)).budget;
      assert.equal(current.used,70);assert.equal(current.running,1);
      const pending=(await database.query("SELECT id FROM speaking.authoring_calls WHERE job_id=$1 AND status='running'",[j.id])).rows[0];await h.models.finishCall(pending.id,'succeeded',{input:40,output:30});await h.authoring.cancel(f.owner.id,f.alpha.id,j.id);
    }finally{await h.close();}
  });
  await t.test('同一拆课方案不同请求并发建批次，只创建一份未完成制作',async()=>{
    const h=await batchFixture(f,{pages:2});
    const other=createAuthoringBatches(database,{courseFormat:'task-package-v2',materials:h.materials,models:h.models,authoring:h.authoring,autoRun:false});
    try{
      const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.drain();
      const attempts=await Promise.allSettled(Array.from({length:6},(_,i)=>(i%2?other:h.batches).createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']})));
      assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
      assert.ok(attempts.filter(x=>x.status==='rejected').every(x=>x.reason.code==='BATCH_LESSON_IN_PROGRESS'));
      const saved=(await database.query('SELECT count(*)::int AS n FROM speaking.authoring_batch_courses c JOIN speaking.authoring_batches b ON b.id=c.batch_id WHERE b.plan_id=$1',[p.id])).rows[0];
      assert.equal(saved.n,1);await h.drain(h.authoring);
      const batch=attempts.find(x=>x.status==='fulfilled').value;
      assert.equal((await h.batches.getBatch(f.owner.id,f.alpha.id,batch.id)).completed,1);
      assert.equal((await database.query('SELECT count(*)::int AS n FROM speaking.authoring_calls WHERE batch_id=$1',[batch.id])).rows[0].n,3);
    }finally{await other.close();await h.close();}
  });
  t.diagnostic('仅使用合成账号和模拟语音，具体通过与失败以子测试结果为准；不证明麦克风或供应商效果。测试库保留供独立恢复核查。');
});
