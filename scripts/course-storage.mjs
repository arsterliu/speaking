import {uploadBackup,downloadBackup,backupBucket} from './course-backup-bucket.mjs';
import {mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createPostgresDatabase} from '../server/database.mjs';
import {courseBucket,createCourseResources} from '../server/course-resources.mjs';
import {cosBucket,storageProvider} from '../server/cos-storage.mjs';
import {backupDatabase,assertEmptyRestoreTarget,runTool} from './pg-operations.mjs';
import {inventory,backupAssets,verifyBundle,checkSnapshot,migrateAssets,restoreAssets} from './course-resource-operations.mjs';

const env=process.env;
const [operation,path,flag,...extra]=process.argv.slice(2);
let db;
try{
  if(extra.length || !['plan','backup','verify','push','pull','migrate','restore-drill'].includes(operation))throw Error();
  if(operation==='plan' ? !!path : !path)throw Error();
  const dir=path&&resolve(path);
  const dump=dir&&join(dir,'database.dump');
  if(operation==='push'||operation==='pull'){
    if(flag!=='--confirm-backup-bucket'||!/^[0-9a-f]{64}$/.test(env.SPEAKING_BUNDLE_SHA256))throw Error();
    const transfer=operation==='push'?uploadBackup:downloadBackup;
    await transfer(dir,env.SPEAKING_BUNDLE_SHA256,await backupBucket(env));
    console.log('独立备份桶传输及摘要核对完成。');
  }else if(operation==='verify'){
    if(flag)throw Error();
    await verifyBundle(dir,env.SPEAKING_BUNDLE_SHA256);
    console.log('清单、数据库归档与外部文件摘要一致。');
  }else if(operation==='restore-drill'){
    if(flag!=='--confirm-test-restore'||!env.SPEAKING_RESTORE_ART_DIR)throw Error();
    const bundle=await verifyBundle(dir,env.SPEAKING_BUNDLE_SHA256);
    let target;
    if(bundle.snapshot.objects.length && storageProvider(env)==='cos'){
      target=cosBucket(env,'RESTORE');
      await target.verify();
    }else if(bundle.snapshot.objects.length){
      const bucket=env.SPEAKING_RESTORE_OSS_BUCKET;
      if(!bucket||!env.SPEAKING_ASSETS_OSS_BUCKET||!bucket.startsWith('speaking-restore-')||[env.SPEAKING_ASSETS_OSS_BUCKET,env.SPEAKING_BACKUP_OSS_BUCKET].includes(bucket))throw Error();
      target=await courseBucket({...env,SPEAKING_ASSETS_OSS_BUCKET:bucket,
        SPEAKING_ASSETS_OSS_REGION:env.SPEAKING_RESTORE_OSS_REGION,
        SPEAKING_ASSETS_OSS_ACCESS_KEY_ID:env.SPEAKING_RESTORE_OSS_ACCESS_KEY_ID,
        SPEAKING_ASSETS_OSS_ACCESS_KEY_SECRET:env.SPEAKING_RESTORE_OSS_ACCESS_KEY_SECRET});
    }
    db=createPostgresDatabase({connectionString:env.SPEAKING_RESTORE_DATABASE_URL});
    const pg=await assertEmptyRestoreTarget(db,env.SPEAKING_RESTORE_DATABASE_URL,env.SPEAKING_DATABASE_URL);
    await runTool('pg_restore',['--no-password','--exit-on-error','--single-transaction','--no-owner','--no-privileges','--dbname',pg.database,dump],{env:pg.env});
    await restoreAssets(db,dir,bundle,resolve(env.SPEAKING_RESTORE_ART_DIR),target);
    console.log('隔离库和资源已恢复并核对。未切换连接，未重放历史删除与授权撤回记录。');
  }else{
    db=createPostgresDatabase({connectionString:env.SPEAKING_DATABASE_URL});
    const snapshot=await inventory(db);
    if(operation==='plan'){
      console.log(JSON.stringify({version:snapshot.version,legacyCount:snapshot.legacy.length,
        legacyBytes:snapshot.legacy.reduce((s,r)=>s+r.size,0),remoteCount:snapshot.objects.length}));
    }else{
      if(flag!=='--confirm-stopped')throw Error();
      const bucket=await courseBucket();
      if(bucket)db.resources=createCourseResources(db,bucket);
      if(operation==='backup'){
        await mkdir(dir,{mode:0o700});
        const {sha256}=await backupDatabase(env.SPEAKING_DATABASE_URL,dump);
        const hash=await backupAssets(db,dir,sha256);
        await verifyBundle(dir,hash);
        console.log('成套备份已校验。请独立保存 SPEAKING_BUNDLE_SHA256='+hash);
      }else{
        const bundle=await verifyBundle(dir,env.SPEAKING_BUNDLE_SHA256);
        await checkSnapshot(db,bundle);
        const n=await migrateAssets(db,bundle.snapshot);
        console.log('已迁移并核对 '+n+' 份课程资源。请保留原备份和旧配图供回退。');
      }
    }
  }
}catch{
  console.error('资源操作未完成。请核对操作参数、迁移版本、私有桶权限、备份摘要和隔离目标。失败目录应独立保留，重试请用新目录。');
  process.exitCode=1;
}finally{await db?.close();}
