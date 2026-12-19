import {mkdir,writeFile,readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {checksum,claimResource,resourceKey,verifyResource} from '../server/course-resources.mjs';
import {createCourseArtStore} from '../server/course-art-files.mjs';
import {fileChecksum} from './pg-operations.mjs';

const tables={original:'material_files',preview:'material_previews',art:'course_art_assets'};
function check(value) { if(!value) throw Error('Resource verification failed'); }

export async function inventory(db) {
  const version=(await db.query('SELECT max(version) v FROM speaking.schema_migrations')).rows[0].v;
  check(version===34 || version===35);
  const ref=version===35?'a.resource_id':'NULL::uuid AS resource_id';
  const files=(await db.query(`SELECT a.id,m.owner_tenant_id,a.mime_type,a.expected_size AS size,
    a.sha256,'original' AS kind,${ref}
    FROM speaking.material_files a JOIN speaking.materials m ON m.id=a.material_id
    WHERE a.bytes IS NOT NULL ORDER BY a.id`)).rows;
  const previews=(await db.query(`SELECT a.id,m.owner_tenant_id,'image/png' AS mime_type,
    octet_length(a.bytes) AS size,'preview' AS kind,${ref}
    FROM speaking.material_previews a JOIN speaking.materials m ON m.id=a.material_id
    WHERE a.bytes IS NOT NULL ORDER BY a.id`)).rows;
  const art=(await db.query(`SELECT a.id,d.owner_tenant_id,a.storage_key,a.kind,a.bytes AS size,
    'image/webp' AS mime_type,${ref}
    FROM speaking.course_art_assets a JOIN speaking.authoring_drafts d ON d.id=a.draft_id ORDER BY a.id`)).rows;
  const legacy=[...files,...previews,...art.filter(a=>!a.resource_id)];
  const objects=version===34?[]:(await db.query(`SELECT id,owner_tenant_id,kind,object_key,byte_length,sha256,mime_type,speech_key
    FROM speaking.course_resources WHERE state='ready' ORDER BY id`)).rows;
  const bindings=version===34?[]:(await db.query(`SELECT id,resource_id,'original' AS kind FROM speaking.material_files WHERE resource_id IS NOT NULL
    UNION ALL SELECT id,resource_id,'preview' FROM speaking.material_previews WHERE resource_id IS NOT NULL
    UNION ALL SELECT id,resource_id,kind FROM speaking.course_art_assets WHERE resource_id IS NOT NULL
    ORDER BY kind,id`)).rows;
  const ready=new Map(objects.map(row=>[row.id,row.kind]));
  for(const ref of bindings)check(ready.get(ref.resource_id)===ref.kind);
  return {version,legacy,objects,bindings};
}

async function legacyBytes(db,store,item){
  const bytes=item.storage_key?await store.read(item.storage_key):
    Buffer.from((await db.query('SELECT bytes FROM speaking.'+tables[item.kind]+' WHERE id=$1',[item.id])).rows[0].bytes);
  const expected=item.contentHash??item.sha256;
  check(bytes.length===item.size && (!expected||expected===checksum(bytes)));
  return bytes;
}

// Offline migration. Keep reads on the original sources until every upload
// has been verified. Failed runs leave only pending rows for the sweeper.
export async function migrateAssets(db, snapshot, store=createCourseArtStore()){
  check(db.resources && snapshot.version===35);
  const staged=[];
  for(const item of snapshot.legacy){
    const bytes=await legacyBytes(db,store,item);
    const row=await db.resources.stage(item.owner_tenant_id,item.kind,bytes,item.mime_type);
    staged.push({item,row});
  }
  await db.transaction(async tx=>{
    for(const {item,row} of staged){
      await claimResource(tx,row);
      const table=tables[item.kind]??'course_art_assets';
      const update=item.storage_key?'resource_id=$2':'resource_id=$2,bytes=NULL';
      const test=item.storage_key?'storage_key=$3':'octet_length(bytes)=$3';
      const result=await tx.query('UPDATE speaking.'+table+' SET '+update+
        ' WHERE id=$1 AND resource_id IS NULL AND '+test+' RETURNING id',[item.id,row.id,item.storage_key??item.size]);
      check(result.rows.length===1);
    }
  });
  return staged.length;
}

export async function backupAssets(db,dir,dumpHash,store=createCourseArtStore()){
  const snapshot=await inventory(db);
  const entries=[];
  const save=async(name,bytes)=>{
    await writeFile(join(dir,name),bytes,{flag:'wx',mode:0o600});
    const sha256=checksum(bytes);
    check(await fileChecksum(join(dir,name))===sha256);
    entries.push({name,sha256});
  };
  for(const item of snapshot.legacy){
    const bytes=await legacyBytes(db,store,item);
    if(item.storage_key)await save(item.storage_key,bytes);
    item.contentHash=checksum(bytes);
  }
  for(const row of snapshot.objects)await save(row.id,await db.resources.fetch(row));
  const manifest=Buffer.from(JSON.stringify({format:1,dumpHash,snapshot,entries}));
  await writeFile(join(dir,'manifest.json'),manifest,{flag:'wx',mode:0o600});
  return checksum(manifest);
}

async function checkedFile(dir,name){
  const path=join(dir,name);
  const info=await lstat(path);
  check(info.isFile()&&!info.isSymbolicLink());
  return path;
}

export async function verifyBundle(dir,hash){
  const manifest=await readFile(await checkedFile(dir,'manifest.json'));
  check(checksum(manifest)===hash);
  const data=JSON.parse(manifest);
  check(data.format===1 && await fileChecksum(await checkedFile(dir,'database.dump'))===data.dumpHash);
  const names=[...data.snapshot.legacy.filter(a=>a.storage_key).map(a=>a.storage_key),...data.snapshot.objects.map(r=>r.id)];
  check(names.length===data.entries.length);
  for(const [i,{name,sha256}] of data.entries.entries()){
    check(name===names[i] && /^[0-9a-f-]{36}(?:\.webp)?$/.test(name));
    check(await fileChecksum(await checkedFile(dir,name))===sha256);
  }
  return data;
}

// Never point a drill at the production bucket. The caller supplies fresh
// storage for this drill and does not start workers against the restored DB.
export async function checkSnapshot(db,data){
  const actual=await inventory(db);
  for(const item of actual.legacy){
    item.contentHash=item.storage_key?data.entries.find(e=>e.name===item.storage_key)?.sha256:
      checksum(await legacyBytes(db,null,item));
  }
  check(JSON.stringify(actual)===JSON.stringify(data.snapshot));
}

export async function restoreAssets(db,dir,data,artRoot,target){
  await checkSnapshot(db,data);
  await mkdir(artRoot,{mode:0o700});
  for(const item of data.snapshot.legacy.filter(a=>a.storage_key)){
    const bytes=await readFile(await checkedFile(dir,item.storage_key));
    check(bytes.length===item.size&&checksum(bytes)===data.entries.find(e=>e.name===item.storage_key).sha256);
    await writeFile(join(artRoot,item.storage_key),bytes,{flag:'wx',mode:0o600});
    check(await fileChecksum(join(artRoot,item.storage_key))===checksum(bytes));
  }
  for(const row of data.snapshot.objects){
    const bytes=verifyResource(row,await readFile(await checkedFile(dir,row.id)));
    const key=resourceKey(row);
    await target.put(key,bytes,row.mime_type);
    verifyResource(row,await target.read(key));
  }
}
