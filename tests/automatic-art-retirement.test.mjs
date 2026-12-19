import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readdir,copyFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {migrateDatabase} from '../server/database-migrations.mjs';

test('031 拒绝运行中自动任务并回滚；清退排队任务，完整保留成功记录与手动任务',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'speaking-art-retirement-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const name of await readdir('db/migrations'))if(Number(name.slice(0,3))<=30)await copyFile(join('db/migrations',name),join(directory,name));
  const f=await accountFixture(t,{migrationDirectory:directory}),h=await batchFixture(f,{pages:2});t.after(()=>h.close());
  const plan=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.drain();
  const batch=await h.batches.createBatch(f.owner.id,f.alpha.id,plan.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});await h.drain(h.authoring);
  const draft=(await h.batches.getBatch(f.owner.id,f.alpha.id,batch.id)).courses[0].draftId;
  const ids={};
  for(const [key,status,automatic]of [['running','running',true],['queued','queued',true],['ready','ready',true],['manual','queued',false]]){
    ids[key]=randomUUID();await f.database.query('INSERT INTO speaking.course_art_jobs(id,draft_id,actor_id,revision,slot_key,fingerprint,status,automatic) VALUES($1,$2,$3,1,$4,$4,$5,$6)',[ids[key],draft,f.owner.id,key,status,automatic]);
  }
  const rows=async()=> (await f.database.query('SELECT to_jsonb(j)-\'automatic_disabled\' AS value FROM speaking.course_art_jobs j ORDER BY id')).rows;
  const before=await rows();
  await assert.rejects(migrateDatabase(f.database),e=>e.code==='55006');
  assert.deepEqual(await rows(),before);
  assert.equal((await f.database.query('SELECT max(version) v FROM speaking.schema_migrations')).rows[0].v,30);
  await f.database.query("UPDATE speaking.course_art_jobs SET status='unknown' WHERE id=$1",[ids.running]);
  const stable=(await rows()).filter(r=>r.value.id!==ids.queued);
  assert.deepEqual(await migrateDatabase(f.database),{applied:['031_retire_automatic_art.sql','032_student_recordings.sql','033_goal_assignments.sql','034_course_packages.sql','035_course_resources.sql'],version:35});
  assert.deepEqual((await rows()).filter(r=>r.value.id!==ids.queued),stable);
  assert.equal((await f.database.query('SELECT status FROM speaking.course_art_jobs WHERE id=$1',[ids.queued])).rows[0].status,'failed');
  for(const [table,column]of [['authoring_drafts','art_checked_at'],['curriculum_art_settings','enabled'],['course_art_jobs','automatic_disabled']]){
    assert.equal((await f.database.query("SELECT 1 FROM information_schema.columns WHERE table_schema='speaking' AND table_name=$1 AND column_name=$2",[table,column])).rows.length,0);
  }
  await assert.rejects(f.database.query("UPDATE speaking.course_art_jobs SET status='queued' WHERE id=$1",[ids.ready]),e=>e.code==='23514');
  assert.deepEqual(await migrateDatabase(f.database),{applied:[],version:35});
});
