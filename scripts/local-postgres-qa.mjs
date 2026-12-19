import {inventory,verifyBundle,restoreAssets,migrateAssets} from './course-resource-operations.mjs';
import {snapshotBundle} from './scheduled-backup.mjs';
import {createCourseResources} from '../server/course-resources.mjs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, unlink, rm } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { createPostgresDatabase } from '../server/database.mjs';
import { runTool, assertEmptyRestoreTarget } from './pg-operations.mjs';
import { createAccountAuth } from '../server/account-auth.mjs';
import { testPassword } from '../tests/helpers/accounts.mjs';
import { databaseReadiness } from '../server/runtime-operations.mjs';

// A disposable real cluster, bound only to loopback. No installation, no service
// registration, no .env import, and no access to an existing application DB.
let admin, restored, running = false, verified = false, directory, passwordFile, bin;
const native = name => join(bin, process.platform === 'win32' ? `${name}.exe` : name);
try {
  const [flag, value, ...extra] = process.argv.slice(2);
  if (flag !== '--bin' || !value || extra.length) throw new Error('use --bin PATH');
  bin = resolve(value);
  const parent = resolve('artifacts/private'); await mkdir(parent, { recursive: true });
  directory = await mkdtemp(join(parent, 'i6-postgres-run-'));
  const password = randomBytes(32).toString('hex');
  passwordFile = join(directory, 'initial-password'); await writeFile(passwordFile, password, { mode: 0o600 });
  const cluster = join(directory, 'cluster');
  await runTool(native('initdb'), ['-D', cluster, '--username=speaking_qa', '--auth=scram-sha-256', `--pwfile=${passwordFile}`, '--encoding=UTF8', '--locale=C']);
  await unlink(passwordFile); passwordFile = null;
  const portProbe = createServer(); portProbe.listen(0, '127.0.0.1'); await once(portProbe, 'listening');
  const port = portProbe.address().port; await new Promise(resolveClose => portProbe.close(resolveClose));
  running = true;
  await runTool(native('pg_ctl'), ['-D', cluster, '-l', join(directory, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
  const origin = `postgresql://speaking_qa:${password}@127.0.0.1:${port}`;
  admin = createPostgresDatabase({ connectionString: `${origin}/postgres` });
  await admin.query('CREATE DATABASE speaking_i6_acceptance');
  await admin.query('CREATE DATABASE speaking_restore_acceptance');
  const sourceUrl = `${origin}/speaking_i6_acceptance`, restoreUrl = `${origin}/speaking_restore_acceptance`;
  let testOutput = '';
  try {
    await runTool(process.execPath, ['--test', 'tests/integration/postgres.test.mjs'], {
      env: { SPEAKING_I6_TEST_DATABASE_URL: sourceUrl }, output: chunk => { testOutput += chunk; },
    });
  } finally { await writeFile(join(directory, 'acceptance.log'), testOutput, { mode: 0o600 }); }
  // Real pg_dump/restore, synthetic files and two independent in-memory buckets.
  const memoryBucket = () => {
    const files=new Map();
    return {files,async put(k,b){files.set(k,Buffer.from(b));},async read(k){return files.get(k);}};
  };
  const original=memoryBucket(), recovery=memoryBucket();
  const before=createPostgresDatabase({connectionString:sourceUrl});
  const run=(name,args,options)=>runTool(native(name),args,options);
  let resourceCount, bundle;
  try {
    const state=await inventory(before);
    if(!state.legacy.length) throw Error('Missing synthetic materials');
    before.resources=createCourseResources(before,original);
    resourceCount=await migrateAssets(before,state);
    if((await inventory(before)).legacy.length) throw Error('Incomplete resource migration');
  } finally {await before.close();}
  const archiveSource=createPostgresDatabase({connectionString:sourceUrl});
  try {
    archiveSource.resources=createCourseResources(archiveSource,original);
    await archiveSource.query('CREATE TABLE public.qa_snapshot_probe (id integer)');
    const digest=await snapshotBundle(archiveSource,sourceUrl,directory,async (name,args,opts)=>{
      if(name==='pg_dump') await archiveSource.query('INSERT INTO public.qa_snapshot_probe VALUES (1)');
      return run(name,args,opts);
    });
    bundle=await verifyBundle(directory,digest);
  } finally {await archiveSource.close();}
  original.files.clear();
  restored = createPostgresDatabase({ connectionString: restoreUrl });
  const target = await assertEmptyRestoreTarget(restored, restoreUrl, sourceUrl);
  await runTool(native('pg_restore'), ['--no-password', '--exit-on-error', '--single-transaction', '--no-owner', '--no-privileges', '--dbname', target.database, join(directory,'database.dump')], { env: target.env });
  if((await restored.query('SELECT * FROM public.qa_snapshot_probe')).rows.length)throw Error('Snapshot drifted');
  if (!await databaseReadiness(restored)) throw new Error('restored version mismatch');
  await restoreAssets(restored,directory,bundle,join(directory,'restored-art'),recovery);
  if(recovery.files.size!==resourceCount) throw Error('Restored assets mismatch');
  // Compare every table's count plus deterministic content digest; deleted
  // learning contents and retained reservations must survive recovery equally.
  const source = createPostgresDatabase({ connectionString: sourceUrl });
  const tables = [];
  try {
    const names = (await source.query("SELECT tablename FROM pg_tables WHERE schemaname='speaking' ORDER BY tablename")).rows;
    for (const { tablename } of names) {
      if (!/^[a-z_]+$/u.test(tablename)) throw new Error('unexpected table name');
      const sql = `SELECT count(*)::int AS count, md5(COALESCE(string_agg(row_to_json(t)::text, ',' ORDER BY row_to_json(t)::text), '')) AS digest FROM speaking.${tablename} t`;
      const expected = (await source.query(sql)).rows[0], actual = (await restored.query(sql)).rows[0];
      if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('restored content mismatch');
      tables.push({ name: tablename, count: actual.count, matched: true });
    }
  } finally { await source.close(); }
  const auth = createAccountAuth({ pool: restored.pool, baseURL: 'http://127.0.0.1:4173', secret: 'isolated-auth-test-secret-over-32-characters' });
  const login = await auth.dispatch('/sign-in/username', { username: 'owner_alpha', password: testPassword });
  if (!login.ok) throw new Error('restored login failed');
  await login.arrayBuffer();
  const version = (await restored.query('SELECT version() AS version')).rows[0].version;
  const migrationVersion=(await restored.query('SELECT max(version) AS version FROM speaking.schema_migrations')).rows[0].version;
  await writeFile(join(directory, 'evidence.json'), JSON.stringify({ version, migrationVersion, realPostgres: true,
    concurrentAcceptance: true, consistentSnapshot: true, backupRestored: true, restoredLogin: true, tables, backupSha256: bundle.dumpHash,
    resourceCount, resourceStore:'simulated', syntheticDataOnly: true, realAudioTested: false, classroomApproved: false }, null, 2), { mode: 0o600 });
  verified = true;
  process.stdout.write(`真实 PostgreSQL 并发验收、${tables.length} 张表、${resourceCount} 个模拟存储对象恢复核对和恢复后登录均通过。\n证据目录：${directory}\n仅含合成数据，尚未验证真实录音或课堂。\n`);
} catch {
  process.stderr.write('临时 PostgreSQL 验收未完成。请核对 --bin 目录和临时目录日志；不输出数据库密码。\n'); process.exitCode = 1;
} finally {
  await restored?.close(); await admin?.close();
  if (passwordFile) await unlink(passwordFile).catch(() => {});
  if (running) {
    try { await runTool(native('pg_ctl'), ['-D', join(directory, 'cluster'), '-m', 'fast', '-w', 'stop']); running = false; }
    catch { process.stderr.write('临时数据库未确认停止，请检查该次临时目录中的进程记录。\n'); process.exitCode = 1; }
  }
  // Keep the dump and acceptance evidence; only a verified, stopped cluster is disposable.
  if (verified && !running) {
    try {
      if (dirname(directory) !== resolve('artifacts/private')) throw new Error('unexpected temporary directory');
      await rm(join(directory, 'cluster'), { recursive: true, force: true });
    } catch { process.stderr.write('验收已通过，但临时数据库目录清理失败；证据与备份仍保留。\n'); process.exitCode = 1; }
  }
}
