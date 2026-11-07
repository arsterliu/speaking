import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {createCourseArt} from '../server/course-art.mjs';
import {freezeDraftArtSettings} from '../server/curriculum-art-settings.mjs';

const settings=(enabled=true)=>({enabled,styleId:'clean-cartoon-v1',limits:{avatarKB:15,backgroundKB:200}});
async function setup(t,{enabled=true,generate,revise}={}){
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4,invoke:async args=>{if(args.purpose==='generate'&&args.input.existing&&revise){const data=structuredClone(args.input.existing);revise(data);return{data,tokens:{input:40,output:30}};}}});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput({artSettings:settings(enabled)}));await h.drain();
  const batch=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1','lesson-2']});await h.drain(h.authoring);
  const d=await h.batches.getBatch(f.owner.id,f.alpha.id,batch.id),saved=new Map(),calls=[];
  const image=await sharp({create:{width:128,height:128,channels:3,background:'#83a8ac'}}).png().toBuffer();
  const art=createCourseArt(f.database,{publication:h.publication,autoRun:false,store:{put:async bytes=>{const id=randomUUID();saved.set(id,bytes);return id;},read:async id=>saved.get(id),remove:async id=>saved.delete(id)},generate:async slot=>{calls.push(slot);return generate?generate(slot,image):image;}});t.after(()=>art.close());
  return{f,h,p,art,calls,drafts:d.courses.map(c=>c.draftId),update:async changes=>{const before=(await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).artSettings;return h.batches.updateArtSettings(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),version:before.version,enabled:before.enabled,styleId:before.styleId,limits:before.limits,...changes});}};
}

test('课程统一保存画风和大小，已有工作稿继承，自动配图只生成候选并按实际字节压缩',async t=>{
  const x=await setup(t),{f,h,p,art,calls,drafts}=x;
  const plan=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);assert.equal(plan.artSettings.styleId,'clean-cartoon-v1');assert.equal(plan.artSettings.enabled,true);
  const expected=new Set();
  for(const id of drafts){const d=await art.get(f.owner.id,f.alpha.id,id);assert.equal(d.curriculum.id,plan.curriculumId);assert.equal(d.style.id,'clean-cartoon-v1');assert.deepEqual(d.limits,{avatarKB:15,backgroundKB:200});for(const s of d.slots)expected.add(`${id}:${s.fingerprint}`);}
  for(let i=0;i<expected.size+2;i++)await art.tick();
  assert.equal(calls.length,expected.size);assert.ok(calls.every(s=>s.styleId==='clean-cartoon-v1'));
  const rows=(await f.database.query('SELECT a.*,j.automatic FROM speaking.course_art_assets a JOIN speaking.course_art_jobs j ON j.asset_id=a.id')).rows;assert.equal(rows.length,expected.size);assert.ok(rows.every(r=>r.automatic&&r.bytes<=(r.kind==='avatar'?15:200)*1024));
  for(const id of drafts){const d=await art.get(f.owner.id,f.alpha.id,id);assert.ok(d.slots.every(s=>!s.adoptedId&&s.candidates.length));assert.deepEqual(d.manifest.activities,{});}
  await art.tick();assert.equal(calls.length,expected.size,'已完成图片不会自动重复调用');
});

test('旧课程默认关闭自动配图，补设即可接续，未知图片结果不自动重试',async t=>{
  const x=await setup(t,{enabled:false,generate:()=>{throw Error('Synthetic unknown image result');}}),{f,art,calls}=x;
  await art.tick();assert.equal(calls.length,0);
  const before=Number((await f.database.query('SELECT count(*) n FROM speaking.authoring_calls')).rows[0].n);
  await x.update({enabled:true});let slots=0;for(const id of x.drafts)slots+=(await art.get(f.owner.id,f.alpha.id,id)).slots.length;
  for(let i=0;i<slots+2;i++)await art.tick();const total=calls.length;assert.ok(total>0);
  for(let i=0;i<3;i++)await art.tick();assert.equal(calls.length,total);assert.equal(Number((await f.database.query('SELECT count(*) n FROM speaking.authoring_calls')).rows[0].n),before,'不重新拆课或生成正文');
  await x.update({enabled:false});await art.tick();assert.equal(calls.length,total);
});

test('设置修改校验权限和版本，审核中的小节冻结原设置，其他工作稿继承新设置',async t=>{
  const x=await setup(t,{enabled:false}),{f,h,p,art,drafts}=x;
  await f.database.transaction(async tx=>{const d=(await tx.query('SELECT * FROM speaking.authoring_drafts WHERE id=$1',[drafts[0]])).rows[0];await freezeDraftArtSettings(tx,d);await tx.query("UPDATE speaking.authoring_drafts SET approval='pending' WHERE id=$1",[d.id]);});
  const before=(await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).artSettings;
  await x.update({styleId:'soft-watercolor-v1',limits:{avatarKB:10,backgroundKB:100}});
  assert.equal((await art.get(f.owner.id,f.alpha.id,drafts[0])).style.id,'clean-cartoon-v1');assert.equal((await art.get(f.owner.id,f.alpha.id,drafts[0])).editable,false);
  const next=await art.get(f.owner.id,f.alpha.id,drafts[1]);assert.equal(next.style.id,'soft-watercolor-v1');assert.deepEqual(next.limits,{avatarKB:10,backgroundKB:100});
  await assert.rejects(h.batches.updateArtSettings(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),version:before.version,...settings(false)}),{code:'ART_CHANGED'});
  await assert.rejects(h.batches.updateArtSettings(f.other.id,f.beta.id,p.id,{requestId:randomUUID(),version:1,...settings(false)}),{code:'BATCH_NOT_FOUND'});
  await assert.rejects(art.action(f.owner.id,f.alpha.id,drafts[1],{action:'style',revision:next.revision,expectedStyleId:next.style.id,styleId:'warm-storybook-v1'}),{code:'ART_INHERITED'});
});

test('关闭会撤下未发送的自动任务，再次启用可继续；图片未知结果仍不重试',async t=>{
  const x=await setup(t),{f,art,calls}=x;
  await art.tick();assert.equal(calls.length,1);
  const queued=Number((await f.database.query("SELECT count(*) n FROM speaking.course_art_jobs WHERE status='queued'")).rows[0].n);assert.ok(queued>0);
  await x.update({enabled:false});assert.equal(Number((await f.database.query("SELECT count(*) n FROM speaking.course_art_jobs WHERE status='queued'")).rows[0].n),0);
  await art.tick();assert.equal(calls.length,1);
  await x.update({enabled:true});for(let i=0;i<queued+2;i++)await art.tick();assert.equal(calls.length,1+queued);
  const ids=(await f.database.query('SELECT id FROM speaking.course_art_jobs')).rows.map(r=>r.id);assert.equal(new Set(ids).size,1+queued,'恢复尚未发送的原任务，不新增重复生图任务');
});

async function adoptRevision(x,id){
  const{f,h}=x,d=await h.authoring.getDraft(f.owner.id,f.alpha.id,id);
  const job=await h.authoring.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:d.selectionId,draftId:id,revision:d.revision,feedback:'按要求调整课程'});
  await h.drain(h.authoring);await h.authoring.adopt(f.owner.id,f.alpha.id,job.id,{revision:d.revision});
}

test('只修改教学目标保留在途图片，排队任务接续且不重复发送，候选仍须明确采用',async t=>{
  let entered,release;const started=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});
  const x=await setup(t,{revise:data=>{data.objectives=['只调整教学目标，人物场景不变'];},generate:async(_slot,image)=>{entered();await held;return image;}}),{f,h,art,calls,drafts}=x;t.after(()=>release());
  const pending=art.tick();await started;const id=(await f.database.query("SELECT draft_id FROM speaking.course_art_jobs WHERE status='running'")).rows[0].draft_id,before=await art.get(f.owner.id,f.alpha.id,id);
  const original=(await f.database.query('SELECT id FROM speaking.course_art_jobs')).rows.map(j=>j.id).sort();
  try{await adoptRevision(x,id);const next=await art.get(f.owner.id,f.alpha.id,id);assert.equal(next.revision,2);assert.deepEqual(next.slots.map(s=>s.fingerprint),before.slots.map(s=>s.fingerprint));}finally{release();}
  await pending;for(let i=0;i<original.length+2;i++)await art.tick();
  const jobs=(await f.database.query('SELECT id,status FROM speaking.course_art_jobs')).rows;
  assert.deepEqual(jobs.map(j=>j.id).sort(),original);assert.ok(jobs.every(j=>j.status==='ready'));assert.equal(calls.length,original.length);
  const saved=await art.get(f.owner.id,f.alpha.id,id);assert.ok(saved.slots.every(s=>s.candidates.length&&!s.adoptedId));assert.deepEqual(saved.manifest.activities,{});
  assert.deepEqual((await h.authoring.getDraft(f.owner.id,f.alpha.id,id)).proposal.objectives,['只调整教学目标，人物场景不变']);
});

test('历史已失败但未发送的任务复用原编号恢复，未知结果和已发送失败保持暂停',async t=>{
  const x=await setup(t,{revise:data=>{data.objectives=['新的教学目标'];}}),{f,art,calls}=x;await art.tick();
  const queued=(await f.database.query("SELECT id,draft_id FROM speaking.course_art_jobs WHERE status='queued' ORDER BY created_at,id")).rows;assert.ok(queued.length>=3);
  const[unsent,unknown,sent,manual]=queued;assert.ok(manual);
  await f.database.query("UPDATE speaking.course_art_jobs SET status='failed',message='课程已变化，请刷新后操作。' WHERE id=$1",[unsent.id]);
  await f.database.query("UPDATE speaking.course_art_jobs SET status='unknown' WHERE id=$1",[unknown.id]);
  await f.database.query("UPDATE speaking.course_art_jobs SET status='failed',provider_started_at=now() WHERE id=$1",[sent.id]);
  await f.database.query("UPDATE speaking.course_art_jobs SET status='failed',automatic=false WHERE id=$1",[manual.id]);
  await adoptRevision(x,unsent.draft_id);for(let i=0;i<queued.length+2;i++)await art.tick();
  const jobs=(await f.database.query('SELECT * FROM speaking.course_art_jobs')).rows;
  const restored=jobs.find(j=>j.id===unsent.id);assert.equal(restored.status,'ready');assert.equal(restored.revision,2);
  assert.equal(jobs.find(j=>j.id===unknown.id).status,'unknown');assert.equal(jobs.find(j=>j.id===sent.id).status,'failed');
  assert.equal(jobs.find(j=>j.id===manual.id).status,'failed','不自动重试手动任务或升级前发送状态不明的旧任务');
  assert.equal(calls.length,jobs.length-3);assert.equal(jobs.length,queued.length+1,'恢复原任务，不新增重复请求');
});

test('场景真的变化时拒绝旧图片返回，只为新内容准备候选',async t=>{
  let entered,release;const started=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});
  const x=await setup(t,{revise:data=>{data.activities[0].package.description='在新场地的教室交流';},generate:async(_slot,image)=>{entered();await held;return image;}}),{f,art,drafts}=x;t.after(()=>release());
  const pending=art.tick();await started;const id=(await f.database.query("SELECT draft_id FROM speaking.course_art_jobs WHERE status='running'")).rows[0].draft_id,before=await art.get(f.owner.id,f.alpha.id,id);
  try{await adoptRevision(x,id);assert.notEqual((await art.get(f.owner.id,f.alpha.id,id)).slots[0].fingerprint,before.slots[0].fingerprint);}finally{release();}
  await pending;const original=(await f.database.query('SELECT status FROM speaking.course_art_jobs WHERE draft_id=$1 AND fingerprint=$2',[id,before.slots[0].fingerprint])).rows[0];assert.equal(original.status,'failed');
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.course_art_assets WHERE draft_id=$1',[id])).rows[0].n,0);
  for(let i=0;i<20;i++)await art.tick();const after=await art.get(f.owner.id,f.alpha.id,id);assert.ok(after.slots.every(s=>s.candidates.length));
});

test('整课设置入口权限来自实际计划权限，协作编辑小节不会获得整课设置权限',async t=>{
  const x=await setup(t,{enabled:false}),{f,h,p,art,drafts}=x,id=drafts[0];
  assert.equal((await art.get(f.owner.id,f.alpha.id,id)).curriculum.canConfigure,true);
  await h.publication.editors(f.owner.id,f.alpha.id,id,{requestId:randomUUID(),revision:1,membershipIds:[f.teacherMember.id]});
  const shared=await art.get(f.teacher.id,f.alpha.id,id);assert.equal(shared.editable,true);assert.equal(shared.curriculum.canConfigure,false);
  await assert.rejects(h.batches.getPlan(f.teacher.id,f.alpha.id,p.id),{code:'BATCH_NOT_FOUND'});
  await assert.rejects(h.batches.updateArtSettings(f.teacher.id,f.alpha.id,p.id,{requestId:randomUUID(),version:shared.curriculum.version,...settings()}),{code:'BATCH_NOT_FOUND'});
});
