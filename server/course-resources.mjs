import { createHash, randomUUID } from 'node:crypto';
import { fault, requireValue } from './errors.mjs';
import { cosBucket, storageProvider } from './cos-storage.mjs';

export const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const unavailable = () => fault('COURSE_STORAGE_UNAVAILABLE', '课程资源暂时无法访问，请检查存储配置或稍后重试。', 503);
const keyPattern = /^courses\/(?:platform|[a-f0-9-]{36})\/(?:original|preview|avatar|background|speech)\/[a-f0-9-]{36}$/u;

export async function courseBucket(env = process.env, client) {
  if (storageProvider(env)==='cos') {
    const bucket=cosBucket(env,'ASSETS',client);
    await bucket?.verify();
    return bucket;
  }
  const bucket = env.SPEAKING_ASSETS_OSS_BUCKET;
  const accessKeyId = env.SPEAKING_ASSETS_OSS_ACCESS_KEY_ID;
  const accessKeySecret = env.SPEAKING_ASSETS_OSS_ACCESS_KEY_SECRET;
  const region = env.SPEAKING_ASSETS_OSS_REGION || 'oss-cn-guangzhou';
  if (!bucket && !accessKeyId && !accessKeySecret && env.SPEAKING_ASSETS_REQUIRED!=='true') return null;
  requireValue(bucket && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
    && bucket !== env.SPEAKING_RECORDINGS_OSS_BUCKET && bucket !== env.SPEAKING_BACKUP_OSS_BUCKET && accessKeyId && accessKeySecret
    && /^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region),
    'COURSE_STORAGE_CONFIG', '请配置独立的课程资源桶、地域和凭据，不能与录音桶共用。', 503);
  const oss = client ?? new (await import('ali-oss')).default({
    bucket, region, accessKeyId, accessKeySecret, secure:true, authorizationV4:true, timeout:30000
  });
  const acl = await oss.getBucketACL(bucket);
  requireValue(acl.acl === 'private', 'COURSE_STORAGE_PRIVATE', '课程资源桶必须为私有。', 503);
  return {
    async put(key, bytes, mime) {
      await oss.put(key, bytes, {mime, headers:{'x-oss-forbid-overwrite':'true'}});
    },
    async read(key) { return (await oss.get(key)).content; },
    async remove(key) { await oss.delete(key); }
  };
}

export function verifyResource(row, bytes) {
  requireValue(Buffer.isBuffer(bytes) && bytes.length === row.byte_length && checksum(bytes) === row.sha256,
    'COURSE_RESOURCE_DAMAGED', '课程资源内容校验失败。', 503);
  return bytes;
}

export function resourceKey(row) {
  const key = 'courses/' + (row.owner_tenant_id ?? 'platform') + '/' + row.kind + '/' + row.id;
  requireValue(keyPattern.test(key) && key === row.object_key, 'COURSE_RESOURCE_INVALID', '课程资源标识无效。', 503);
  return key;
}

// Upload without holding business locks. A later transaction must both claim
// the pending object and write its business reference, or neither will commit.
export function createCourseResources(database, objects) {
  async function fetch(row) {
    const key = resourceKey(row);
    let bytes;
    try { bytes = await objects.read(key); } catch { throw unavailable(); }
    return verifyResource(row, bytes);
  }

  async function stage(tenant, kind, bytes, mime, speechKey = null) {
    const id = randomUUID();
    const key = 'courses/' + (tenant ?? 'platform') + '/' + kind + '/' + id;
    const row = (await database.query(`INSERT INTO speaking.course_resources
      (id,owner_tenant_id,kind,object_key,mime_type,byte_length,sha256,speech_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [id,tenant,kind,key,mime,bytes.length,checksum(bytes),speechKey])).rows[0];
    try { await objects.put(resourceKey(row), bytes, mime); } catch { throw unavailable(); }
    await fetch(row);
    return row;
  }

  async function read(tx, id) {
    const row = (await tx.query("SELECT * FROM speaking.course_resources WHERE id=$1 AND state='ready'",[id])).rows[0];
    if (!row) throw unavailable();
    return fetch(row);
  }

  async function sweep() {
    // Row locks serialize claims with cleanup. Do not delete on ambiguous
    // commit errors. Only a later, independent sweep can reclaim a staged key.
    const rows = (await database.query(`UPDATE speaking.course_resources SET state='deleting' WHERE id IN (
      SELECT r.id FROM speaking.course_resources r WHERE
        (r.state='pending' AND r.created_at < now()-interval '24 hours')
        OR r.state='deleting'
        OR (r.state='ready' AND r.kind<>'speech'
          AND NOT EXISTS (SELECT 1 FROM speaking.material_files WHERE resource_id=r.id)
          AND NOT EXISTS (SELECT 1 FROM speaking.material_previews WHERE resource_id=r.id)
          AND NOT EXISTS (SELECT 1 FROM speaking.course_art_assets WHERE resource_id=r.id))
      ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows;
    let failed=0;
    for (const row of rows) {
      try {
        await objects.remove(resourceKey(row));
        await database.query("DELETE FROM speaking.course_resources WHERE id=$1 AND state='deleting'",[row.id]);
      } catch { failed++; }
    }
    return {failed};
  }

  const speech = {
    async read(key) {
      const row=(await database.query("SELECT * FROM speaking.course_resources WHERE speech_key=$1 AND state='ready'",[key])).rows[0];
      return row ? fetch(row) : null;
    },
    async save(key, bytes, scope) {
      const publication = scope.split(':')[1];
      const owner=(await database.query('SELECT owner_tenant_id FROM speaking.course_publications WHERE id=$1',[publication])).rows[0];
      if (!owner) throw unavailable();
      const row=await stage(owner.owner_tenant_id,'speech',bytes,'audio/wav',key);
      try { await claimResource(database,row); }
      catch (error) {
        if (error.code!=='23505') throw error;
        const winner=await speech.read(key);
        if (!winner) throw unavailable();
        return winner;
      }
      return bytes;
    }
  };
  return {stage, read, sweep, speech, fetch};
}

export async function claimResource(tx, row) {
  const result = await tx.query("UPDATE speaking.course_resources SET state='ready' WHERE id=$1 AND state IN ('pending','ready') RETURNING id",[row.id]);
  if (!result.rows.length) throw unavailable();
  return row.id;
}

export async function materialBytes(tx, row) {
  if (row.resource_id) {
    if (!tx.resources) throw unavailable();
    return tx.resources.read(tx,row.resource_id);
  }
  return Buffer.from(row.bytes);
}

export async function insertPreview(tx, id, material, bytes, stage) {
  requireValue(bytes.length>0 && bytes.length<=5242880, 'INVALID_PREVIEW', '教材预览图大小不符。', 422);
  if (!stage) return tx.query('INSERT INTO speaking.material_previews(id,material_id,bytes) VALUES($1,$2,$3)', [id,material,bytes]);
  const ref=await claimResource(tx,stage);
  await tx.query('INSERT INTO speaking.material_previews(id,material_id,resource_id) VALUES($1,$2,$3)', [id,material,ref]);
}

export async function artBytes(tx, store, row) {
  return row.resource_id ? materialBytes(tx,row) : store.read(row.storage_key);
}
