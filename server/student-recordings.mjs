import { randomUUID } from 'node:crypto';
import { requireValue, fault } from './errors.mjs';
import { learningId, within } from './learning-context.mjs';
import { createGuardianLinks } from './guardian-links.mjs';
import { createTeachingService, recordingNoticeVersion } from './teaching-service.mjs';
import { createStudentRecordingStore, maxRecordingDays } from './student-recording-store.mjs';

const day = 86400000, minute = 60000;
const mimeTypes = new Set(['audio/webm','audio/mp4','audio/ogg','audio/wav']);
const authorizedFor = (grant='NULL') => `EXISTS (
  SELECT 1 FROM speaking.recording_authorizations a
  WHERE a.tenant_id=s.tenant_id AND a.student_membership_id=s.student_id
    AND (${grant}::uuid IS NULL OR a.id=${grant}::uuid)
    AND a.notice_version=$2 AND a.status='active' AND a.expires_at>$3
) AND NOT EXISTS (
  SELECT 1 FROM speaking.recording_authorizations a
  WHERE a.tenant_id=s.tenant_id AND a.student_membership_id=s.student_id AND a.revoked_at>=r.created_at
)`;
const authorized=authorizedFor();
const joined = `FROM speaking.student_recordings r
  JOIN speaking.learning_sessions s ON s.tenant_id=r.tenant_id AND s.id=r.session_id`;
const available = `r.tenant_id=$1 AND r.expires_at>$3 AND r.status='ready'
  AND s.content_deleted_at IS NULL AND ${authorized}`;
const date = value => new Date(value).toISOString();
const dto = row => ({id:row.id, createdAt:date(row.created_at), expiresAt:date(row.expires_at)});

export async function readyStudentRecordings(tx, tenant, {sessionId=null, taskId=null, studentId=null, now=Date.now()}={}) {
  return (await tx.query(`SELECT r.id,r.session_id,r.created_at,r.expires_at,t.title
    ${joined} JOIN speaking.learning_tasks t ON t.tenant_id=s.tenant_id AND t.id=s.task_id
    WHERE ${available} AND ($4::uuid IS NULL OR s.id=$4)
      AND ($5::uuid IS NULL OR s.task_id=$5) AND ($6::uuid IS NULL OR s.student_id=$6)
    ORDER BY r.created_at DESC,r.id`,[tenant,recordingNoticeVersion,new Date(now),sessionId,taskId,studentId])).rows;
}

export const studentRecordingDto = dto;

export function createStudentRecordings(database, {storage=createStudentRecordingStore(),now=Date.now}={}) {
  const links = createGuardianLinks(database,{now});
  const teaching = tx => createTeachingService(within(tx),{now});
  const lock = (tx, tenant) => tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE',[tenant]);

  async function policy(tx=database) {
    const row = (await tx.query('SELECT retention_days FROM speaking.student_recording_policy WHERE singleton')).rows[0];
    return {days:row.retention_days,maxDays:maxRecordingDays,available:Boolean(storage)};
  }
  async function authorizePlayback(tenant, actor, id, {guardianLink,teacher=false}={}) {
    learningId(tenant); learningId(id);
    const query = async (tx, studentId) => {
      const row = (await tx.query(`SELECT r.*,s.class_id
        ${joined} WHERE ${available} AND r.id=$4 AND ($5::uuid IS NULL OR s.student_id=$5)`,
      [tenant,recordingNoticeVersion,new Date(now()),id,studentId])).rows[0];
      requireValue(row,'RECORDING_UNAVAILABLE','录音已到期或当前无权播放。',404);
      if (teacher) await teaching(tx).getClass(actor,tenant,row.class_id,'teach');
      return row;
    };
    if (guardianLink) return links.withChildAccess(actor,tenant,guardianLink,null,(tx, scope) => query(tx,scope.studentId));
    return database.transaction(async tx => {
      await lock(tx,tenant);
      if (teacher) return query(tx,null);
      const self = await teaching(tx).myLearning(actor,tenant);
      return query(tx,self.student.id);
    });
  }
  async function markForCleanup(recording) {
    await database.query(`UPDATE speaking.student_recordings SET status='deleting',cleanup_at=$2
      WHERE id=$1 AND status='pending'`,[recording.id,new Date(now())]);
  }
  return {
    enabled:Boolean(storage),
    verify:() => storage?.verify?.(),
    policy,
    async setPolicy(input) {
      requireValue(Number.isInteger(input.days) && input.days>=1 && input.days<=maxRecordingDays &&
        Object.keys(input).length===1,'RECORDING_RETENTION_INVALID',`请输入 1～${maxRecordingDays} 天的整数。`);
      await database.query('UPDATE speaking.student_recording_policy SET retention_days=$1 WHERE singleton',[input.days]);
      return policy();
    },
    async save(tenant, session, revision, attempt, audio, authorizationId=null) {
      if (!storage || !attempt || attempt.technicalError || !attempt.inputAudioHash || !audio) return;
      const mime = audio.mimeType.split(';',1)[0];
      const bytes = Buffer.from(audio.base64,'base64');
      if (!mimeTypes.has(mime) || bytes.length<1 || bytes.length>8*1024*1024) return;
      const recording = await database.transaction(async tx => {
        await lock(tx,tenant);
        const {days} = await policy(tx), created = now();
        return (await tx.query(`INSERT INTO speaking.student_recordings
          (id,tenant_id,session_id,attempt_id,turn_revision,mime_type,byte_length,retention_days,created_at,expires_at,status,cleanup_at)
          SELECT $4,s.tenant_id,s.id,$6,$12,$7,$8,$9,r.created_at,$10,'pending',$11
          FROM speaking.learning_sessions s JOIN speaking.learning_tasks t ON t.tenant_id=s.tenant_id AND t.id=s.task_id
          CROSS JOIN (SELECT $3::timestamptz AS created_at) r
          WHERE s.tenant_id=$1 AND s.id=$5 AND t.retain_recordings AND t.status='active'
            AND s.content_deleted_at IS NULL AND ${authorizedFor('$13')}
          ON CONFLICT (session_id,attempt_id) DO NOTHING RETURNING *`,
        [tenant,recordingNoticeVersion,new Date(created),randomUUID(),session,attempt.id,mime,bytes.length,days,
          new Date(created+days*day),new Date(created+15*minute),revision,authorizationId])).rows[0];
      });
      if (!recording) return;
      try {
        await storage.put(recording,bytes);
        await database.transaction(async tx => {
          await lock(tx,tenant);
          const time = new Date(now());
          const ok = (await tx.query(`SELECT r.id ${joined} WHERE r.tenant_id=$1 AND r.id=$4 AND r.status='pending'
            AND r.expires_at>$3 AND s.content_deleted_at IS NULL AND ${authorizedFor('$5')}
            AND NOT EXISTS (SELECT 1 FROM speaking.student_recordings newer
              WHERE newer.session_id=r.session_id AND newer.status='ready' AND newer.turn_revision>r.turn_revision)
            FOR UPDATE OF r`,[tenant,recordingNoticeVersion,time,recording.id,authorizationId])).rows.length;
          if (!ok) return;
          await tx.query(`UPDATE speaking.student_recordings SET status='deleting',cleanup_at=$2
            WHERE session_id=$1 AND status='ready'`,[session,time]);
          await tx.query("UPDATE speaking.student_recordings SET status='ready',cleanup_at=NULL WHERE id=$1",[recording.id]);
        });
      } finally {
        await markForCleanup(recording);
      }
    },
    familyList(actor, tenant, link) {
      return links.withChildAccess(actor,tenant,link,null,async(tx, scope) => {
        const rows = await readyStudentRecordings(tx,tenant,{studentId:scope.studentId,now:now()});
        return rows.map(row => ({...dto(row),title:row.title}));
      });
    },
    async read(tenant, actor, id, audience) {
      requireValue(storage,'RECORDING_STORAGE_UNAVAILABLE','录音暂不可播放。',503);
      const row = await authorizePlayback(tenant,actor,id,audience);
      let bytes;
      try { bytes = await storage.read(row); }
      catch (error) {
        if (error.code==='ENOENT'||error.code==='NoSuchKey') throw fault('RECORDING_UNAVAILABLE','录音已到期或清理。',404);
        throw fault('RECORDING_STORAGE_UNAVAILABLE','录音暂不可播放，请稍后重试。',503);
      }
      await authorizePlayback(tenant,actor,id,audience);
      requireValue(Buffer.isBuffer(bytes)&&bytes.length===row.byte_length,'RECORDING_STORAGE_UNAVAILABLE','录音暂不可播放。',503);
      return {bytes,mimeType:row.mime_type};
    },
    async sweep() {
      if (!storage) return {failed:0};
      const time = new Date(now());
      const rows = (await database.query(`UPDATE speaking.student_recordings recordings
        SET status='deleting',cleanup_at=$1 WHERE id IN (
          SELECT r.id ${joined} WHERE
          (r.status IN ('deleting','pending') AND r.cleanup_at<=$3)
          OR (r.status='ready' AND (r.expires_at<=$3 OR s.content_deleted_at IS NOT NULL OR NOT (${authorized})))
          ORDER BY COALESCE(r.cleanup_at,r.expires_at),r.id LIMIT 20 FOR UPDATE OF r SKIP LOCKED
        ) RETURNING recordings.*`,[new Date(now()+2*minute),recordingNoticeVersion,time])).rows;
      const results = await Promise.allSettled(rows.map(async row => {
        await storage.remove(row);
        await database.query("UPDATE speaking.student_recordings SET status='deleted',deleted_at=$2,cleanup_at=NULL WHERE id=$1",
          [row.id,new Date(now())]);
      }));
      return {failed:results.filter(result => result.status==='rejected').length};
    },
  };
}
