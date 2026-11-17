import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {createCourseArt} from '../server/course-art.mjs';
import {freezeDraftArtSettings} from '../server/curriculum-art-settings.mjs';

const settings=(enabled=true)=>({enabled,styleId:'clean-cartoon-v1',limits:{avatarKB:15,backgroundKB:200}});
async function generateOne(x,id=x.drafts[0],requestId=randomUUID()){
  const view=await x.art.get(x.f.owner.id,x.f.alpha.id,id),slot=view.slots[0];
  await x.art.action(x.f.owner.id,x.f.alpha.id,id,{action:'generate',revision:view.revision,expectedStyleId:view.style.id,slotKey:slot.key,requestId});
  return requestId;
}
async function setup(t,{enabled=true,generate,revise}={}){
  const f=await accountFixture(t),h=await batchFixture(f,{pages:4,invoke:async args=>{if(args.purpose==='generate'&&args.input.existing&&revise){const data=structuredClone(args.input.existing);revise(data);return{data,tokens:{input:40,output:30}};}}});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput({artSettings:settings(enabled)}));await h.drain();
  const batch=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1','lesson-2']});await h.drain(h.authoring);
  const d=await h.batches.getBatch(f.owner.id,f.alpha.id,batch.id),saved=new Map(),calls=[];
  const image=await sharp({create:{width:128,height:128,channels:3,background:'#83a8ac'}}).png().toBuffer();
  const art=createCourseArt(f.database,{publication:h.publication,autoRun:false,store:{put:async bytes=>{const id=randomUUID();saved.set(id,bytes);return id;},read:async id=>saved.get(id),remove:async id=>saved.delete(id)},generate:async slot=>{calls.push(slot);return generate?generate(slot,image):image;}});t.after(()=>art.close());
  return{f,h,p,art,calls,drafts:d.courses.map(c=>c.draftId),update:async changes=>{const before=(await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).artSettings;return h.batches.updateArtSettings(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),version:before.version,enabled:before.enabled,styleId:before.styleId,limits:before.limits,...changes});}};
}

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

async function adoptRevision(x,id){
  const{f,h}=x,d=await h.authoring.getDraft(f.owner.id,f.alpha.id,id);
  const job=await h.authoring.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:d.selectionId,draftId:id,revision:d.revision,feedback:'按要求调整课程'});
  await h.drain(h.authoring);await h.authoring.adopt(f.owner.id,f.alpha.id,job.id,{revision:d.revision});
}

test('旧开启设置、读取、修改与反复调度均不自动生成，旧客户端也不能重新开启',async t=>{
  const x=await setup(t,{revise:data=>{data.activities[0].package.description='新的活动说明';}}),{f,h,p,art,calls}=x;
  assert.equal((await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).artSettings.enabled,false);
  await f.database.query('UPDATE speaking.curriculum_art_settings SET enabled=true');
  for(const id of x.drafts)assert.equal((await art.get(f.owner.id,f.alpha.id,id)).curriculum.enabled,false);
  await art.tick();await x.update({enabled:true,styleId:'soft-watercolor-v1'});
  assert.equal((await h.batches.getPlan(f.owner.id,f.alpha.id,p.id)).artSettings.enabled,false);
  await adoptRevision(x,x.drafts[0]);await art.tick();await art.tick();
  assert.equal(calls.length,0);assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.course_art_jobs')).rows[0].n,0);
});

test('明确点击才生成，重复请求幂等，候选按统一画风压缩且不自动采用',async t=>{
  const x=await setup(t),{f,art,calls}=x,id=x.drafts[0],requestId=await generateOne(x);
  await generateOne(x,id,requestId);assert.equal(calls.length,0);await art.tick();await art.tick();
  assert.equal(calls.length,1);assert.equal(calls[0].styleId,'clean-cartoon-v1');
  const saved=await art.get(f.owner.id,f.alpha.id,id);assert.ok(saved.slots[0].candidates.length);assert.equal(saved.slots[0].adoptedId,null);
  assert.deepEqual(saved.manifest.activities,{});
  const rows=(await f.database.query('SELECT a.bytes,j.automatic FROM speaking.course_art_assets a JOIN speaking.course_art_jobs j ON j.asset_id=a.id')).rows;
  assert.equal(rows.length,1);assert.equal(rows[0].automatic,false);assert.ok(rows[0].bytes<=200*1024);
});

test('历史自动排队任务停止，失败和未知结果不重试，明确点击可以新建手动任务',async t=>{
  const x=await setup(t),{f,art,calls}=x,oldId=await generateOne(x);
  await f.database.query('UPDATE speaking.course_art_jobs SET automatic=true WHERE id=$1',[oldId]);
  await art.tick();assert.equal(calls.length,0);
  const old=(await f.database.query('SELECT status,provider_started_at FROM speaking.course_art_jobs WHERE id=$1',[oldId])).rows[0];assert.equal(old.status,'failed');assert.equal(old.provider_started_at,null);
  await f.database.query("UPDATE speaking.course_art_jobs SET status='unknown' WHERE id=$1",[oldId]);
  await art.tick();assert.equal(calls.length,0);await generateOne(x);await art.tick();assert.equal(calls.length,1);
});

test('手动生成未知结果不会因设置保存或调度再次调用',async t=>{
  const x=await setup(t,{generate:()=>{throw Error('synthetic unknown');}});await generateOne(x);await x.art.tick();
  await x.update({styleId:'soft-watercolor-v1'});await x.art.tick();await x.art.tick();assert.equal(x.calls.length,1);
});

test('修改目标保留手动在途图片，不自动补齐其他图片',async t=>{
  let entered,release;const started=new Promise(r=>{entered=r;}),held=new Promise(r=>{release=r;});
  const x=await setup(t,{revise:data=>{data.objectives=['只调整目标'];},generate:async(_slot,image)=>{entered();await held;return image;}});t.after(()=>release());
  const id=x.drafts[0];await generateOne(x,id);const running=x.art.tick();await started;
  try{await adoptRevision(x,id);}finally{release();}await running;await x.art.tick();
  assert.equal(x.calls.length,1);assert.equal((await x.art.get(x.f.owner.id,x.f.alpha.id,id)).slots[0].candidates.length,1);
});

test('场景变更使手动在途结果失效，但不会自动重发或补图',async t=>{
  let entered,release;const started=new Promise(r=>{entered=r;}),held=new Promise(r=>{release=r;});
  const x=await setup(t,{revise:data=>{data.activities[0].package.description='新的教室场景';},generate:async(_slot,image)=>{entered();await held;return image;}});t.after(()=>release());
  const id=x.drafts[0],jobId=await generateOne(x,id),running=x.art.tick();await started;
  try{await adoptRevision(x,id);}finally{release();}await running;await x.art.tick();
  assert.equal(x.calls.length,1);assert.equal((await x.f.database.query('SELECT status FROM speaking.course_art_jobs WHERE id=$1',[jobId])).rows[0].status,'failed');
  assert.equal((await x.f.database.query('SELECT count(*)::int n FROM speaking.course_art_assets')).rows[0].n,0);
});

test('整课设置入口权限来自实际计划权限，协作编辑小节不会获得整课设置权限',async t=>{
  const x=await setup(t,{enabled:false}),{f,h,p,art,drafts}=x,id=drafts[0];
  assert.equal((await art.get(f.owner.id,f.alpha.id,id)).curriculum.canConfigure,true);
  await h.publication.editors(f.owner.id,f.alpha.id,id,{requestId:randomUUID(),revision:1,membershipIds:[f.teacherMember.id]});
  const shared=await art.get(f.teacher.id,f.alpha.id,id);assert.equal(shared.editable,true);assert.equal(shared.curriculum.canConfigure,false);
  await assert.rejects(h.batches.getPlan(f.teacher.id,f.alpha.id,p.id),{code:'BATCH_NOT_FOUND'});
  await assert.rejects(h.batches.updateArtSettings(f.teacher.id,f.alpha.id,p.id,{requestId:randomUUID(),version:shared.curriculum.version,...settings()}),{code:'BATCH_NOT_FOUND'});
});
