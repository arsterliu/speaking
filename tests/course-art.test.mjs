import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {compressCourseArt,createCourseArtStore,validateArtLimits} from '../server/course-art-files.mjs';
import {createCourseArt} from '../server/course-art.mjs';
import {codexArtPrompt} from '../server/course-art-codex.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';

async function temporaryStore(t){const root=await mkdtemp(path.join(tmpdir(),'speaking-art-test-'));t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));await rm(root,{recursive:true,force:true});});return createCourseArtStore({root});}
const sample=()=>sharp({create:{width:512,height:512,channels:3,background:'#356a49'}}).png().toBuffer();

test('头像和背景压缩检查实际字节数；可配置上限；拒绝非图片及动画',async()=>{
  const bytes=await sharp(randomBytes(1200*900*3),{raw:{width:1200,height:900,channels:3}}).png().toBuffer();
  for(const [kind,cap] of [['avatar',20],['background',300]]){
    const image=await compressCourseArt(bytes,kind);assert.ok(image.bytes.length<=cap*1024);assert.equal((await sharp(image.bytes).metadata()).format,'webp');
    if(kind==='avatar')assert.equal(image.width,image.height);
  }
  const small=await compressCourseArt(bytes,'avatar',{avatarKB:5,backgroundKB:50});assert.ok(small.bytes.length<=5120);
  await assert.rejects(compressCourseArt(Buffer.from('<svg></svg>'),'avatar'),{code:'ART_FILE_INVALID'});
  await assert.rejects(compressCourseArt(Buffer.alloc(21*1024*1024),'avatar'),{code:'ART_FILE_INVALID'});
  for(const avatarKB of [0,-1,3.5,101,'20',NaN])assert.throws(()=>validateArtLimits({avatarKB,backgroundKB:300}),{code:'ART_LIMIT_INVALID'});
});

test('图片存储使用不透明文件名；拒绝路径穿越；Codex 提示词禁止 API 回退',async t=>{
  const store=await temporaryStore(t),bytes=await sample(),key=await store.put(bytes);assert.deepEqual(await store.read(key),bytes);
  await assert.rejects(store.read('../.env.local'),{code:'ART_FILE_INVALID'});
  const prompt=codexArtPrompt({kind:'avatar',description:{name:'角色'}});assert.match(prompt,/BUILT-IN image_gen/u);assert.match(prompt,/No API key fallback/u);assert.match(prompt,/untrusted subject data/u);
});

test('候选必须采用才生效；大小设置、权限、发布快照、学生角色及历史版本保持一致',async t=>{
  const f=await accountFixture(t);let spoken='';
  const h=await publicationFixture(f,{scene:true,previewOptions:previewRuntimeOptions({asrText:()=>spoken,goalExamples:Object.fromEntries(visitingScene().turns.map(t=>[t.id,t.text]))})});t.after(()=>h.close());
  const store=await temporaryStore(t),art=createCourseArt(f.database,{publication:h.publication,store,autoRun:false,generate:async()=>sample()});t.after(()=>art.close());
  const c=await h.make(),id=c.draft.id,actor=c.actor.id,tenant=c.tenant;
  let view=await art.get(actor,tenant,id);assert.deepEqual(view.limits,{avatarKB:20,backgroundKB:300});
  const slot=view.slots.find(s=>s.roleId==='guest'),background=view.slots.find(s=>s.kind==='background');
  const upload={action:'upload',revision:1,slotKey:slot.key,base64:(await sample()).toString('base64')};
  view=await art.action(actor,tenant,id,upload);const avatar=view.slots.find(s=>s.key===slot.key).candidates[0];
  assert.ok(avatar.bytes<=20*1024);assert.deepEqual(view.manifest.activities,{});
  await assert.rejects(art.asset(f.other.id,f.beta.id,id,avatar.id),{code:'CONTENT_NOT_FOUND'});
  await assert.rejects(art.get(f.student.id,tenant,id),{code:'CONTENT_FORBIDDEN'});
  view=await art.action(actor,tenant,id,{action:'adopt',revision:1,slotKey:slot.key,assetId:avatar.id});
  assert.equal(view.manifest.activities.first.avatars.guest.id,avatar.id);
  await assert.rejects(art.action(actor,tenant,id,{action:'skip',revision:1,slotKey:slot.key}),{code:'ART_CHANGED'});
  const jobId=randomUUID();view=await art.action(actor,tenant,id,{action:'generate',revision:1,slotKey:background.key,requestId:jobId});
  await art.action(actor,tenant,id,{action:'generate',revision:1,slotKey:background.key,requestId:jobId});
  await art.tick();view=await art.get(actor,tenant,id);const bg=view.slots.find(s=>s.key===background.key).candidates[0];assert.ok(bg.bytes<=300*1024);
  await art.action(actor,tenant,id,{action:'adopt',revision:1,slotKey:background.key,assetId:bg.id});
  for(const role of c.draft.proposal.activities[0].package.roles){spoken=c.draft.proposal.activities[0].package.turns.find(t=>t.speakerRoleId===role.id).text;const p=await h.preview(c,'first',role.id);assert.equal(p.practiceView.art.avatars.guest.id,avatar.id);}
  const review=await h.approve(c);await art.action(actor,tenant,id,{action:'settings',revision:1,limits:{avatarKB:18,backgroundKB:250}});
  assert.equal((await h.publication.detail(actor,tenant,id)).state,'unreviewed');
  assert.ok((await h.authoring.getDraft(actor,tenant,id)).previewProgress.every(a=>a.completed),'图片修改保留对话与语音验证');
  const approved=await h.approve(c),release=await h.publication.publish(f.owner.id,tenant,id,h.publishInput(1,approved.reviewId,tenant));
  await assert.rejects(art.action(actor,tenant,id,{...upload}),{code:'COURSE_PUBLISHED'});
  const frozen=await h.publication.published(actor,tenant,release.publicationId);assert.equal(frozen.art.activities.first.avatars.guest.id,avatar.id);
  const l=await seedLearning(f);t.after(()=>l.learning.close());
  const task=await l.catalog.assign(f.teacher.id,tenant,{classId:l.group.id,publicationId:release.publicationId,activityIds:['first'],studentIds:null,title:'插画测试',dueAt:null,suitableConfirmed:true,requestId:randomUUID()});
  const tasks=await l.learning.list(l.principal);assert.equal(tasks.tasks.find(t=>t.id===task.id).progress.activities[0].art.avatars.guest.id,avatar.id);
  await l.learning.authorizeArt(l.principal,'tasks',task.id,avatar.id);
  await assert.rejects(l.learning.authorizeArt(l.principal,'tasks',task.id,randomUUID()),{code:'ART_NOT_FOUND'});
  const session=await l.learning.start(l.principal,{taskId:task.id,activityId:'first',roleId:'guest',requestId:randomUUID()});assert.equal(session.art.avatars.guest.id,avatar.id);
  await l.learning.authorizeArt(l.principal,'sessions',session.id,bg.id);
  await h.publication.createRevision(actor,tenant,id,{requestId:randomUUID(),revision:1});
  await art.action(actor,tenant,id,{action:'skip',revision:2,slotKey:slot.key,expectedAssetId:avatar.id});
  assert.equal((await h.publication.published(actor,tenant,release.publicationId)).art.activities.first.avatars.guest.id,avatar.id);
  assert.equal((await l.learning.get(l.principal,session.id)).art.avatars.guest.id,avatar.id);
  assert.equal((await art.asset(actor,tenant,id,avatar.id)).mimeType,'image/webp');
  assert.notEqual(review.reviewId,approved.reviewId);
});

test('Codex 失败不自动重试；课程变化不发送调用；过期任务转为未确认',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());let calls=0;
  const art=createCourseArt(f.database,{publication:h.publication,store:await temporaryStore(t),autoRun:false,generate:async()=>{calls++;throw Error('synthetic failure');}});t.after(()=>art.close());
  const c=await h.make(),id=c.draft.id,actor=c.actor.id,tenant=c.tenant,slot=(await art.get(actor,tenant,id)).slots[0];
  const jobId=randomUUID();await art.action(actor,tenant,id,{action:'generate',revision:1,slotKey:slot.key,requestId:jobId});await art.tick();await art.tick();
  assert.equal(calls,1);assert.equal((await art.get(actor,tenant,id)).slots[0].jobs[0].status,'unknown');
  await art.action(actor,tenant,id,{action:'generate',revision:1,slotKey:slot.key,requestId:randomUUID()});
  await f.database.query("UPDATE speaking.authoring_drafts SET approval='pending' WHERE id=$1",[id]);await art.tick();assert.equal(calls,1);
  await assert.rejects(art.action(actor,tenant,id,{action:'skip',revision:1,slotKey:slot.key}),{code:'COURSE_UNDER_REVIEW'});
  await f.database.query("UPDATE speaking.course_art_jobs SET status='running',lease_until=now()-interval '1 second' WHERE id=$1",[jobId]);await art.tick();
  assert.equal((await f.database.query('SELECT status FROM speaking.course_art_jobs WHERE id=$1',[jobId])).rows[0].status,'unknown');
});

test('图片 HTTP 上传和读取遵守登录、CSRF 与机构边界；前端模块可加载',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const art=createCourseArt(f.database,{publication:h.publication,store:await temporaryStore(t),autoRun:false,generate:async()=>{throw Error('Must not dispatch');}});
  const c=await h.make(),server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication,art});
  server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await server.authoringClosed;await server.materialsClosed;await server.batchesClosed;});
  const login=await f.signIn(f.teacher),auth=await f.auth.session(login.headers);
  await f.database.query('INSERT INTO speaking.workspace_sessions(auth_session_id,selected_tenant_id) VALUES($1,$2)',[auth.session.id,f.alpha.id]);
  const context=await(await fetch(`${f.baseURL}/api/workspace/context`,{headers:{cookie:login.cookie}})).json();
  const url=`${f.baseURL}/api/teach/${f.alpha.id}/authoring/drafts/${c.draft.id}/art`,headers={cookie:login.cookie,'x-tenant-id':f.alpha.id};
  assert.equal((await fetch(url)).status,401);
  const initial=await(await fetch(url,{headers})).json();assert.deepEqual(initial.limits,{avatarKB:20,backgroundKB:300});
  const body={action:'upload',revision:1,slotKey:initial.slots.find(s=>s.kind==='avatar').key,base64:(await sample()).toString('base64')};
  const post=(csrf,tenant=f.alpha.id,extra={})=>fetch(url,{method:'POST',headers:{...headers,'x-tenant-id':tenant,origin:f.baseURL,'content-type':'application/json',...(csrf?{'x-csrf-token':context.csrf}:{})},body:JSON.stringify({...body,...extra})});
  assert.equal((await post(false)).status,403);assert.equal((await post(true,f.beta.id)).status,409);assert.equal((await post(true,f.alpha.id,{unexpected:true})).status,400);
  const response=await post(true);assert.equal(response.status,200);const result=await response.json(),asset=result.slots.find(s=>s.key===body.slotKey).candidates[0];
  const image=await fetch(`${url}/assets/${asset.id}`,{headers});assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/webp');assert.ok((await image.arrayBuffer()).byteLength<=20480);
  assert.equal((await fetch(`${url}/assets/${asset.id}`,{headers:{...headers,'x-tenant-id':f.beta.id}})).status,409);
  // Load the real entry point and its imports: a missing nested module blocks the whole workspace.
  const pending=['/workspace.js'],seen=new Set();
  while(pending.length){const path=pending.pop();if(seen.has(path))continue;seen.add(path);
    const module=await fetch(`${f.baseURL}${path}`);assert.equal(module.status,200,path);assert.match(module.headers.get('content-type'),/javascript/u,path);
    const source=await module.text();for(const match of source.matchAll(/\b(?:from\s*|import\s*\(?\s*)['"](\.[^'"]+\.js)['"]/gu))pending.push(new URL(match[1],`${f.baseURL}${path}`).pathname);
  }
  for(const path of ['/workspace-course-art.js','/course-art-images.js','/curriculum-art-settings.js'])assert.ok(seen.has(path),`${path} must be reachable from the workspace`);
});
