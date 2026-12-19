import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {copyFile,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {migrateDatabase} from '../server/database-migrations.mjs';
import {databaseReadiness} from '../server/runtime-operations.mjs';
import {createLearningRetention} from '../server/learning-retention.mjs';

test('033 增量升级保留原任务和会话，限制重复安排与错版本引用，允许清除学习内容', async t => {
  const directory=await mkdtemp(join(tmpdir(),'speaking-goal-migration-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  for (const name of await readdir('db/migrations')) {
    if (Number(name.slice(0,3))<=32) await copyFile(join('db/migrations',name),join(directory,name));
  }
  const f=await accountFixture(t,{migrationDirectory:directory});
  const db=f.database, l=await seedLearning(f);
  t.after(()=>l.learning.close());
  const tenant=f.alpha.id, student=f.studentMember.id, task=l.task.id;
  const session=randomUUID();
  await db.query(`INSERT INTO speaking.learning_sessions
    (id,tenant_id,task_id,class_id,student_id,version_id,status,start_request,state,public_view)
    VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,'{}','{"taskComplete":true}')`,
  [session,tenant,task,l.group.id,student,l.version.id,randomUUID()]);
  const snapshot=async()=> (await db.query(`SELECT to_jsonb(t) AS task,to_jsonb(s) AS session
    FROM speaking.learning_tasks t JOIN speaking.learning_sessions s ON t.tenant_id=s.tenant_id AND t.id=s.task_id
    WHERE s.id=$1`,[session])).rows;
  const before=await snapshot();
  assert.equal(before.length,1);
  assert.equal(await databaseReadiness(db),false);
  assert.deepEqual(await migrateDatabase(db),{applied:['033_goal_assignments.sql','034_course_packages.sql','035_course_resources.sql'],version:35});
  assert.deepEqual(await migrateDatabase(db),{applied:[],version:35});
  assert.equal(await databaseReadiness(db),true);
  assert.deepEqual(await snapshot(),before);

  const request=randomUUID();
  const insert=({requestId=randomUUID(),recipient=student,version=l.version.id,source=session}={})=>
    db.query(`INSERT INTO speaking.goal_assignments
      (id,tenant_id,task_id,class_id,student_id,version_id,activity_id,role_id,goal_id,source_session_id,created_by,request_id,request_hash)
      VALUES ($1,$2,$3,$4,$5,$6,'legacy','guest','greeting',$7,$8,$9,'test')`,
    [randomUUID(),tenant,task,l.group.id,recipient,version,source,f.teacher.id,requestId]);
  await insert({requestId:request});
  await assert.rejects(insert({requestId:request}),{code:'23505'});
  await assert.rejects(insert({recipient:f.teacherMember.id}),{code:'23503'});
  await assert.rejects(insert({version:randomUUID()}),{code:'23503'});
  await assert.rejects(insert({source:randomUUID()}),{code:'23503'});
  const retention=createLearningRetention(db);
  const {before:cutoff}=await retention.preview(f.owner.id,tenant,student);
  await retention.deleteStudent(f.owner.id,tenant,student,{before:cutoff,confirmed:true});
  const [saved]=await snapshot();
  assert.deepEqual(saved.task,before[0].task);
  assert.ok(saved.session.content_deleted_at);
  assert.equal(saved.session.public_view,null);
  assert.equal(saved.session.state,null);
});
