import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, rename, lstat, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { backupDatabase } from './pg-operations.mjs';
import { backupAssets, verifyBundle } from './course-resource-operations.mjs';
import { backupBucket, uploadBackup } from './course-backup-bucket.mjs';
import { createPostgresDatabase } from '../server/database.mjs';
import { courseBucket, createCourseResources } from '../server/course-resources.mjs';
import { pathToFileURL } from 'node:url';

export async function snapshotBundle(db, url, dir, run) {
  const hash = await db.transaction(async tx => {
    await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const {snapshot} = (await tx.query('SELECT pg_export_snapshot() AS snapshot')).rows[0];
    if (!snapshot) throw Error('Missing exported snapshot');
    const dump = await backupDatabase(url, join(dir,'database.dump'), {run, snapshot});
    // Only immutable, verified objects are archived. Concurrent removal fails this run.
    return backupAssets(tx, dir, dump.sha256);
  });
  await verifyBundle(dir, hash);
  return hash;
}

const folder = /^daily-\d{13}-[a-f0-9-]{36}$/;
async function checked(dir) {
  const marker = join(dir,'scheduled.json');
  if (!(await lstat(marker)).isFile()) throw Error('Invalid marker');
  const {hash, name} = JSON.parse(await readFile(marker,'utf8'));
  if (!folder.test(name) || !dir.endsWith(name) || !/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid marker');
  const manifest = await verifyBundle(dir,hash);
  const names = ['database.dump', 'manifest.json', 'scheduled.json', ...manifest.entries.map(e=>e.name)];
  const actual = await readdir(dir);
  if (actual.length!==names.length || !names.every(n=>actual.includes(n))) throw Error('Unexpected files');
  return names;
}

// Rotate only self-identified, intact daily bundles, never upgrade or manual backups.
export async function rotate(root, keep) {
  if(!Number.isInteger(keep) || keep<1 || keep>30) throw Error('Invalid retention');
  const names = (await readdir(root,{withFileTypes:true})).filter(e=>e.isDirectory() && folder.test(e.name))
    .map(e=>e.name).sort().reverse();
  if (names.length<=keep) return;
  const verified=[];
  for (const name of names) verified.push(await checked(join(root,name)));
  for (let i=keep;i<names.length;i++) {
    const dir=join(root,names[i]);
    for(const file of verified[i]) await unlink(join(dir,file));
    await rmdir(dir);
  }
}

export async function scheduled({root,keep=3,create,remote,log=console.log}) {
  if(!Number.isInteger(keep) || keep<1 || keep>30) throw Error('Invalid retention');
  const name='daily-'+Date.now()+'-'+randomUUID();
  const staging=join(root,'.partial-'+name), target=join(root,name);
  await mkdir(root,{recursive:true,mode:0o700});
  if(!(await lstat(root)).isDirectory()) throw Error('Invalid root');
  await mkdir(staging,{mode:0o700});
  const hash=await create(staging);
  await verifyBundle(staging,hash);
  await writeFile(join(staging,'scheduled.json'),JSON.stringify({name,hash}),{flag:'wx',mode:0o600});
  await rename(staging,target);
  log('本地备份已校验 '+target+' SPEAKING_BUNDLE_SHA256='+hash);
  if(remote) await uploadBackup(target,hash,remote);
  await rotate(root,keep);
  return {name,hash,uploaded:Boolean(remote)};
}

async function main() {
  const env=process.env;
  const mode=process.argv[2];
  if (!['--local','--remote'].includes(mode) || process.argv.length!==3) throw Error('Invalid command');
  const remote=mode==='--remote' ? await backupBucket(env) : null;
  const bucket=await courseBucket(env);
  const db=createPostgresDatabase({connectionString:env.SPEAKING_DATABASE_URL});
  try {
    if(bucket) db.resources=createCourseResources(db,bucket);
    const result=await scheduled({root:'backups/scheduled', keep:Number(env.SPEAKING_DAILY_KEEP||3), remote,
      create:dir=>snapshotBundle(db,env.SPEAKING_DATABASE_URL,dir)});
    console.log('SCHEDULED_RESULT='+JSON.stringify(result));
  } finally { await db.close(); }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{ console.error('定时备份失败，检查数据库、存储、空间及备份目录。'); process.exitCode=1; });
}
