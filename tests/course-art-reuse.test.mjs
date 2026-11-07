import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {courseArtSlots,courseArtStyle} from '../server/course-art-description.mjs';
import {codexArtPrompt} from '../server/course-art-codex.mjs';
import {createCourseArt} from '../server/course-art.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';

function proposal() {
  const pkg=visitingScene();
  pkg.facts=[{id:'tea',phase:'drinks',textEn:'A red teapot is on the table.',certainty:'explicit',sourceIds:['page-1']}];
  const first={id:'first',title:'第一次做客',package:pkg};
  return {title:'朋友来做客',activities:[first,{...structuredClone(first),id:'second',title:'再次做客'}]};
}
const memoryStore=()=>{const files=new Map();return{put:async bytes=>{const id=randomUUID();files.set(id,bytes);return id;},read:async id=>files.get(id),remove:async id=>files.delete(id)};};
const image=()=>sharp({create:{width:384,height:384,channels:3,background:'#5a8966'}}).png().toBuffer();

test('固定画风带入阶段、事实、对话及词汇；相同角色和场景共用描述，避免只按同名合并',()=>{
  const p=proposal(),slots=courseArtSlots(p),first=slots.find(s=>s.activityId==='first'&&s.roleId==='guest');
  const second=slots.find(s=>s.activityId==='second'&&s.roleId==='guest');
  assert.equal(first.fingerprint,second.fingerprint);assert.equal(first.reuseCount,2);
  const prompt=codexArtPrompt(first);
  assert.match(prompt,/warm-storybook-v1/u);assert.match(prompt,/sage green/u);
  assert.match(prompt,/red teapot/u);assert.match(prompt,/A cup of tea, please/u);assert.match(prompt,/客人来到主人家/u);
  assert.equal(first.description.scenes.length,1,'重复课程上下文只传一份');
  const backgrounds=slots.filter(s=>s.kind==='background');assert.equal(backgrounds[0].fingerprint,backgrounds[1].fingerprint);
  const different=structuredClone(p.activities[0]);different.id='third';different.package.description='客人在学校食堂参加茶话会。';different.package.sceneId='school-cafe';
  different.package.roles.find(r=>r.id==='guest').relationshipZh='另一位来学校食堂参观的访客。';p.activities.push(different);
  const changed=courseArtSlots(p),third=changed.find(s=>s.activityId==='third'&&s.roleId==='guest');
  assert.notEqual(third.fingerprint,changed.find(s=>s.activityId==='first'&&s.roleId==='guest').fingerprint);
  assert.equal(third.reuseCount,1);assert.equal(changed.find(s=>s.activityId==='third'&&s.kind==='background').reuseCount,1);
  assert.equal(changed.find(s=>s.activityId==='first'&&s.roleId==='host').reuseCount,3,'同一人物可以出现在不同情境中');
});

test('相同配图只排一个任务；一次采用绑定多个小节；共享变更检查并发及旧候选',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const c=await h.make(),id=c.draft.id,actor=c.actor.id,tenant=c.tenant;
  const p={...c.draft.proposal,...proposal()};
  await f.database.query('UPDATE speaking.authoring_revisions SET proposal=$2::jsonb WHERE draft_id=$1 AND revision=1',[id,JSON.stringify(p)]);
  let calls=0,lastSlot;
  const art=createCourseArt(f.database,{publication:h.publication,store:memoryStore(),autoRun:false,generate:async slot=>{calls++;lastSlot=slot;return image();}});t.after(()=>art.close());
  let view=await art.get(actor,tenant,id);assert.equal(view.style.id,courseArtStyle.id);
  const first=view.slots.find(s=>s.activityId==='first'&&s.roleId==='guest'),second=view.slots.find(s=>s.activityId==='second'&&s.roleId==='guest');
  const create=slotKey=>({action:'generate',revision:1,slotKey,requestId:randomUUID()});
  await art.action(actor,tenant,id,create(first.key));await assert.rejects(art.action(actor,tenant,id,create(second.key)),{code:'ART_BUSY'});view=await art.get(actor,tenant,id);
  assert.equal((await f.database.query('SELECT count(*)::int n FROM speaking.course_art_jobs WHERE draft_id=$1',[id])).rows[0].n,1);
  assert.equal(view.slots.find(s=>s.key===second.key).jobs[0].status,'queued');
  await art.tick();assert.equal(calls,1);assert.match(JSON.stringify(lastSlot.description),/red teapot/u);
  assert.equal(lastSlot.generationContext.target.character.id,'guest');assert.equal(lastSlot.generationContext.cast.length,3);
  assert.ok((await art.get(actor,tenant,id)).slots.every(s=>!Object.hasOwn(s,'generationContext')),'内部人物配图指导不进入页面接口');
  view=await art.get(actor,tenant,id);const a=view.slots.find(s=>s.key===first.key),b=view.slots.find(s=>s.key===second.key),asset=a.candidates[0];
  assert.equal(b.candidates[0].id,asset.id);assert.deepEqual(view.manifest.activities,{});
  const adopt={action:'adopt',revision:1,slotKey:second.key,assetId:asset.id,expectedAssetId:null,groupState:b.groupState};
  await assert.rejects(art.action(actor,tenant,id,{...adopt,groupState:undefined}),{code:'ART_CHANGED'});
  view=await art.action(actor,tenant,id,adopt);
  assert.equal(view.manifest.activities.first.avatars.guest.id,asset.id);
  assert.equal(view.manifest.activities.second.avatars.guest.id,asset.id);
  const current=view.slots.find(s=>s.key===first.key);
  await assert.rejects(art.action(actor,tenant,id,{action:'skip',revision:1,slotKey:first.key,expectedAssetId:asset.id,groupState:a.groupState}),{code:'ART_CHANGED'});
  const host=view.slots.find(s=>s.roleId==='host');
  await assert.rejects(art.action(actor,tenant,id,{...adopt,slotKey:host.key,groupState:host.groupState}),{code:'ART_LIMIT_CONFLICT'});
  view=await art.action(actor,tenant,id,{action:'skip',revision:1,slotKey:first.key,expectedAssetId:asset.id,groupState:current.groupState});
  assert.deepEqual(view.manifest.activities,{});assert.ok(view.slots.filter(s=>s.roleId==='guest').every(s=>s.skipped));
  const background=view.slots.find(s=>s.kind==='background'),peer=view.slots.find(s=>s.kind==='background'&&s.key!==background.key);
  await art.action(actor,tenant,id,create(background.key));await art.action(actor,tenant,id,{action:'cancel',revision:1,slotKey:peer.key});
  await art.tick();assert.equal(calls,1,'从共用位置停止也能取消唯一的后台任务');
  p.activities[0].package.turns[0].text='Come into our kitchen.';
  await f.database.query('UPDATE speaking.authoring_revisions SET proposal=$2::jsonb WHERE draft_id=$1 AND revision=1',[id,JSON.stringify(p)]);
  const revised=(await art.get(actor,tenant,id)).slots.find(s=>s.key===first.key);
  await assert.rejects(art.action(actor,tenant,id,{...adopt,slotKey:first.key,groupState:revised.groupState}),{code:'ART_LIMIT_CONFLICT'});
});

test('升级描述和复用逻辑保留原有已采用图片，可明确统一为整课共用图片',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const c=await h.make(),id=c.draft.id,actor=c.actor.id,tenant=c.tenant,p={...c.draft.proposal,...proposal()};
  await f.database.query('UPDATE speaking.authoring_revisions SET proposal=$2::jsonb WHERE draft_id=$1 AND revision=1',[id,JSON.stringify(p)]);
  const art=createCourseArt(f.database,{publication:h.publication,store:memoryStore(),autoRun:false});t.after(()=>art.close());
  const slot=courseArtSlots(p).find(s=>s.roleId==='guest'),assetId=randomUUID();
  await f.database.query("INSERT INTO speaking.course_art_assets(id,draft_id,slot_key,fingerprint,storage_key,bytes,width,height,kind,origin) VALUES($1,$2,$3,$4,$5,1000,128,128,'avatar','upload')",[assetId,id,slot.key,slot.legacyFingerprint,randomUUID()+'.webp']);
  await f.database.query('INSERT INTO speaking.course_art_slots(draft_id,slot_key,fingerprint,asset_id) VALUES($1,$2,$3,$4)',[id,slot.key,slot.legacyFingerprint,assetId]);
  let view=await art.get(actor,tenant,id);
  assert.equal(view.manifest.activities.first.avatars.guest.id,assetId);assert.equal(view.manifest.activities.second,undefined);
  const peer=view.slots.find(s=>s.activityId==='second'&&s.roleId==='guest');assert.equal(peer.candidates[0].id,assetId);
  view=await art.action(actor,tenant,id,{action:'adopt',revision:1,slotKey:peer.key,assetId,expectedAssetId:null,groupState:peer.groupState});
  assert.equal(view.manifest.activities.first.avatars.guest.id,assetId);assert.equal(view.manifest.activities.second.avatars.guest.id,assetId);
});
