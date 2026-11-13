import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {createProvider} from '../server/providers.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {waveFromPcm} from '../server/pronunciation-assessment.mjs';

test('学生 HTTP 接受求助音频，保留权限与幂等，求助不送评',async t=>{
  let assessments=0;
  const f=await accountFixture(t),l=await seedLearning(f,{providerFactory:()=>({...createProvider({mode:'demo'}),transcribe:async()=>({text:'苹果怎么说？'}),answerTutor:async()=>({text:'苹果是 apple。回去试试吧。'})}),pronunciation:{assessorFactory:async()=>({assess:async()=>{assessments++;}})}});
  t.after(()=>l.learning.close());
  const server=createWorkspaceApp({...f,catalog:l.catalog,learning:l.learning});server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const call=(path,body,csrf)=>fetch(f.baseURL+path,{method:body?'POST':'GET',headers:{cookie:l.login.cookie,origin:f.baseURL,'content-type':'application/json','x-tenant-id':f.alpha.id,...(csrf?{'x-csrf-token':csrf}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const ctx=await (await call('/api/workspace/context')).json(),base=`/api/learning/${f.alpha.id}`;
  const before=await l.learning.start(l.principal,{taskId:l.task.id,requestId:randomUUID()}),input={kind:'voice',audio:{mimeType:'audio/wav',base64:waveFromPcm(Buffer.alloc(32000)).toString('base64')},revision:before.revision,requestId:randomUUID()};
  assert.ok(JSON.stringify(input).length>16384,'覆盖旧帮助请求的 16 KB 限制');
  assert.equal((await call(`${base}/sessions/${before.id}/help`,input)).status,403);
  const response=await call(`${base}/sessions/${before.id}/help`,input,ctx.csrf);assert.equal(response.status,200);const after=await response.json();
  assert.equal(after.tutoring,true);assert.equal(after.step,before.step);assert.equal(after.outcome.spoken,0);assert.equal(after.outcome.help,1);assert.equal(assessments,0);
  const repeated=await (await call(`${base}/sessions/${before.id}/help`,input,ctx.csrf)).json();assert.equal(repeated.revision,after.revision);assert.equal(repeated.outcome.help,1);
  assert.equal((await l.learning.get(l.principal,before.id)).tutoring,true);
});

test('管理端语音求助贯通预演持久化，不记作正式语音输入和发音评分',async t=>{
  let spoken='这句话是什么意思？';
  const f=await accountFixture(t),h=await publicationFixture(f,{previewOptions:previewRuntimeOptions({pronunciation:true,asrText:()=>spoken})});t.after(()=>h.close());
  const course=await h.make(),d=course.draft,base={revision:d.revision,activityId:'first',previewMode:'trial'};
  const before=await h.authoring.preview(course.actor.id,course.tenant,d.id,{...base,confirmed:true,requestId:randomUUID()});
  const after=await h.authoring.preview(course.actor.id,course.tenant,d.id,{...base,previewId:before.id,turnRevision:before.turnRevision,action:'help',kind:'voice',audio:syntheticAudio,requestId:randomUUID()});
  assert.equal(after.practiceView.tutoring,true);assert.equal(after.practiceView.step,before.practiceView.step);assert.equal(after.practiceView.outcome.spoken,0);assert.equal(after.practiceView.outcome.help,1);
  assert.equal(after.practiceView.simulation.speechInput,false);await h.authoring.drainPreviews?.();
  assert.equal((await f.database.query('SELECT * FROM speaking.authoring_preview_feedback WHERE preview_id=$1',[before.id])).rows.length,0);
  spoken='The robot is drawing.';
  const answered=await h.authoring.preview(course.actor.id,course.tenant,d.id,{...base,previewId:before.id,turnRevision:after.turnRevision,action:'submit',audio:syntheticAudio,requestId:randomUUID()});
  assert.equal(answered.practiceView.resultVersion,1);
  assert.equal(answered.practiceView.completionEvidence.find(g=>g.id==='draw').result,'assisted');
  const restored=await h.authoring.preview(course.actor.id,course.tenant,d.id,{previewId:before.id});
  assert.deepEqual(restored.practiceView.completionEvidence,answered.practiceView.completionEvidence);
});

test('学生结果写入、刷新和列表回顾使用同一求助与跳过分类',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);t.after(()=>h.close());
  const course=await h.make();await h.preview(course);const review=await h.approve(course);
  const release=await h.publication.publish(f.owner.id,f.alpha.id,course.draft.id,h.publishInput(1,review.reviewId,f.alpha.id));
  const l=await seedLearning(f,{providerFactory:()=>({...createProvider({mode:'demo'}),transcribe:async()=>({text:'The robot is drawing.'})})});t.after(()=>l.learning.close());
  const task=await l.catalog.assign(f.teacher.id,f.alpha.id,{classId:l.group.id,publicationId:release.publicationId,activityIds:['first'],studentIds:null,title:'第二批合成验收',dueAt:null,suitableConfirmed:true,requestId:randomUUID()});
  let view=await l.learning.start(l.principal,{taskId:task.id,activityId:'first',requestId:randomUUID()});
  view=await l.learning.action(l.principal,view.id,'help',{kind:'example',revision:view.revision,requestId:randomUUID()});
  view=await l.learning.action(l.principal,view.id,'submit',{audio:syntheticAudio,revision:view.revision,requestId:randomUUID()});
  assert.equal(view.completionEvidence.find(g=>g.id==='draw').result,'assisted');
  const skipped=view.step;
  view=await l.learning.action(l.principal,view.id,'skip',{revision:view.revision,requestId:randomUUID()});
  assert.equal(view.completionEvidence.find(g=>g.id===skipped).result,'skipped');
  const restored=await l.learning.get(l.principal,view.id);assert.deepEqual(restored.completionEvidence,view.completionEvidence);
  const record=(await l.learning.list(l.principal)).records.find(r=>r.id===view.id);
  assert.equal(record.review.goalResults.assisted,1);assert.equal(record.review.goalResults.skipped,1);
  assert.doesNotMatch(JSON.stringify(restored),/privateAudits|technicalError|diagnostic/);
});
