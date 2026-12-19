import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {courseArtSlots,courseArtStyles,resolveArtStyle} from '../server/course-art-description.mjs';
import {codexArtPrompt} from '../server/course-art-codex.mjs';
import {createCourseArt} from '../server/course-art.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {migrateDatabase} from '../server/database-migrations.mjs';

test('画风预设映射到不同提示语和候选标识，课文信息保持一致，未知画风拒绝',()=>{
  const proposal={title:'朋友来做客',activities:[{id:'visit',title:'到朋友家做客',package:visitingScene()}]};
  const fingerprints=new Set();
  for(const style of courseArtStyles){
    const slot=courseArtSlots(proposal,style.id)[0];fingerprints.add(slot.fingerprint);
    const prompt=codexArtPrompt(slot);assert.ok(prompt.includes(style.prompt));assert.match(prompt,/A cup of tea/u);
    assert.equal(slot.styleId,style.id);
  }
  assert.equal(fingerprints.size,3);assert.throws(()=>resolveArtStyle('unknown'),{code:'ART_STYLE_INVALID'});
  assert.throws(()=>codexArtPrompt({kind:'avatar',styleId:'injected',description:{}}),{code:'ART_STYLE_INVALID'});
});

test('画风按课程保存；切换保留已采用图，新画风显式采用；旧页面和生成中切换受保护',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const c=await h.make(),id=c.draft.id,actor=c.actor.id,tenant=c.tenant;
  const bytes=await sharp({create:{width:384,height:384,channels:3,background:'#a4bcda'}}).png().toBuffer(),files=new Map();
  let calls=0,received;
  const art=createCourseArt(f.database,{publication:h.publication,autoRun:false,store:{put:async b=>{const id=randomUUID();files.set(id,b);return id;},read:async id=>files.get(id),remove:async id=>files.delete(id)},generate:async slot=>{calls++;received=slot;return bytes;}});t.after(()=>art.close());
  let v=await art.get(actor,tenant,id);const warm=v.style.id,water='soft-watercolor-v1',cartoon='clean-cartoon-v1',slotKey=v.slots.find(s=>s.roleId==='guest').key;
  assert.equal(v.styles.length,3);assert.ok(v.styles.every(s=>!Object.hasOwn(s,'prompt')));
  const action=body=>art.action(actor,tenant,id,{revision:1,...body});
  v=await action({action:'upload',slotKey,base64:bytes.toString('base64')});const old=v.slots.find(s=>s.key===slotKey).candidates[0];
  v=await action({action:'adopt',slotKey,assetId:old.id});
  v=await action({action:'settings',limits:{avatarKB:18,backgroundKB:250}});
  await assert.rejects(action({action:'style',styleId:'unknown',expectedStyleId:warm}),{code:'ART_STYLE_INVALID'});
  await assert.rejects(action({action:'style',expectedStyleId:warm}),{code:'ART_STYLE_INVALID'});
  v=await action({action:'style',styleId:water,expectedStyleId:warm});
  assert.equal(v.style.id,water);assert.deepEqual(v.limits,{avatarKB:18,backgroundKB:250});
  assert.equal(v.manifest.activities.first.avatars.guest.id,old.id);assert.equal(v.manifest.styleId,water);
  let slot=v.slots.find(s=>s.key===slotKey);assert.equal(slot.needsStyleUpdate,true);assert.equal(slot.candidates.length,0);
  await assert.rejects(action({action:'adopt',slotKey,assetId:old.id,expectedAssetId:old.id,expectedStyleId:water}),{code:'ART_LIMIT_CONFLICT'});
  await assert.rejects(action({action:'generate',slotKey,requestId:randomUUID(),expectedStyleId:warm}),{code:'ART_CHANGED'});
  v=await action({action:'generate',slotKey,requestId:randomUUID(),expectedStyleId:water});
  await assert.rejects(action({action:'style',styleId:cartoon,expectedStyleId:water}),{code:'ART_BUSY'});
  await art.tick();assert.equal(calls,1);assert.equal(received.styleId,water);assert.match(codexArtPrompt(received),/translucent washes/u);
  v=await art.get(actor,tenant,id);slot=v.slots.find(s=>s.key===slotKey);const next=slot.candidates[0];
  assert.equal(slot.adoptedId,old.id,'生图成功仍保留旧图');
  v=await action({action:'adopt',slotKey,assetId:next.id,expectedAssetId:old.id,expectedStyleId:water});
  assert.equal(v.slots.find(s=>s.key===slotKey).needsStyleUpdate,false);
  v=await action({action:'settings',limits:{avatarKB:17,backgroundKB:240},expectedStyleId:water});assert.equal(v.style.id,water);
  v=await action({action:'style',styleId:warm,expectedStyleId:water});slot=v.slots.find(s=>s.key===slotKey);
  assert.equal(slot.adoptedId,next.id);assert.equal(slot.needsStyleUpdate,true);assert.ok(slot.candidates.some(a=>a.id===old.id));
  v=await action({action:'adopt',slotKey,assetId:old.id,expectedAssetId:next.id,expectedStyleId:warm});assert.equal(v.slots.find(s=>s.key===slotKey).needsStyleUpdate,false);
  assert.equal((await art.get(actor,tenant,id)).style.id,warm);
  const another=await h.make();assert.equal((await art.get(actor,tenant,another.draft.id)).style.id,warm,'课程之间独立保存');
});

test('新增画风字段迁移保留原有图片上限，并可重复执行',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());const c=await h.make();
  await f.database.query('INSERT INTO speaking.course_art_settings(draft_id,avatar_kb,background_kb) VALUES($1,15,200)',[c.draft.id]);
  await f.database.transaction(tx=>tx.exec('ALTER TABLE speaking.authoring_curricula DROP COLUMN package_source,DROP COLUMN package_state; ALTER TABLE speaking.course_art_assets DROP COLUMN archived; ALTER TABLE speaking.authoring_connections DROP COLUMN timeout_seconds; ALTER TABLE speaking.authoring_calls DROP COLUMN deadline_at,DROP COLUMN reserved_tokens; DROP TABLE speaking.authoring_image_tests; ALTER TABLE speaking.authoring_connections DROP COLUMN capability; ALTER TABLE speaking.authoring_policy DROP COLUMN image_model_required; ALTER TABLE speaking.course_art_jobs DROP COLUMN connection_id; DROP TABLE speaking.curriculum_art_settings; ALTER TABLE speaking.authoring_drafts DROP COLUMN curriculum_id,DROP COLUMN IF EXISTS art_checked_at; ALTER TABLE speaking.course_art_jobs DROP COLUMN automatic,DROP COLUMN IF EXISTS automatic_disabled,DROP COLUMN provider_started_at; ALTER TABLE speaking.course_art_settings DROP COLUMN style_id; DROP TABLE speaking.speech_preview_requests,speaking.authoring_revision_speech,speaking.platform_speech_settings; DROP FUNCTION speaking.fixed_speech_baseline(); DROP TABLE speaking.course_material_uses; DROP TABLE speaking.student_family_requests,speaking.account_contacts,speaking.teacher_profiles; ALTER TABLE speaking.tenants DROP COLUMN owner_phone; ALTER TABLE speaking.student_profiles DROP COLUMN nickname; DROP TABLE speaking.goal_assignments,speaking.student_recordings,speaking.student_recording_policy; ALTER TABLE speaking.learning_tasks DROP COLUMN note,DROP COLUMN retain_recordings; ALTER TABLE speaking.task_recipients DROP COLUMN active; ALTER TABLE speaking.material_files DROP COLUMN resource_id; ALTER TABLE speaking.material_previews DROP COLUMN resource_id, ALTER COLUMN bytes SET NOT NULL; ALTER TABLE speaking.course_art_assets DROP COLUMN resource_id; DROP TABLE speaking.course_resources; DELETE FROM speaking.schema_migrations WHERE version>=24;'));
  assert.deepEqual(await migrateDatabase(f.database),{applied:['024_course_art_styles.sql','025_curriculum_art.sql','026_authoring_model_services.sql','027_authoring_recovery.sql','028_course_voice_settings.sql','029_course_material_use.sql','030_account_profiles.sql','031_retire_automatic_art.sql','032_student_recordings.sql','033_goal_assignments.sql','034_course_packages.sql','035_course_resources.sql'],version:35});
  const row=(await f.database.query('SELECT * FROM speaking.course_art_settings WHERE draft_id=$1',[c.draft.id])).rows[0];
  assert.equal(row.style_id,'warm-storybook-v1');assert.equal(row.avatar_kb,15);assert.equal(row.background_kb,200);
  assert.deepEqual(await migrateDatabase(f.database),{applied:[],version:35});
});
