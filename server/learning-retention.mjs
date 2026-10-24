import { createTenantService } from './tenant-service.mjs';
import { within, learningId, learningAudit } from './learning-catalog.mjs';
import { requireValue } from './errors.mjs';

const day = 86400000;
export function retentionDays(value) {
  const days = Number(value);
  requireValue(/^\d+$/u.test(String(value)) && Number.isInteger(days) && days >= 1 && days <= 365,
    'INVALID_RETENTION', '学习内容保存期限须为 1～365 天的整数。', 500);
  return days;
}

export function createLearningRetention(database, { days = 30, now = Date.now } = {}) {
  days = retentionDays(days);
  async function studentScope(tx, actor, tenant, student) {
    learningId(tenant); learningId(student);
    await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE', [tenant]);
    const access = await createTenantService(within(tx), { now }).getAccess(actor, tenant);
    requireValue(access.membership.roles.some(role => ['org_owner', 'org_admin'].includes(role)),
      'RETENTION_FORBIDDEN', '仅本机构负责人或教务可以清除学习内容。', 403);
    requireValue((await tx.query('SELECT membership_id FROM speaking.student_profiles WHERE tenant_id=$1 AND membership_id=$2', [tenant, student])).rows.length,
      'STUDENT_NOT_FOUND', '学生不存在。', 404);
  }
  async function erase(tx, tenant, rows, reason, actor = null) {
    for (const row of rows) {
      // Same tenant lock as learning/assessment commits: late provider results
      // must pass session authorization again and cannot recreate erased content.
      for (const table of ['learning_media', 'learning_assessments', 'learning_requests']) {
        await tx.query(`DELETE FROM speaking.${table} WHERE tenant_id=$1 AND session_id=$2`, [tenant, row.id]);
      }
      await tx.query(`UPDATE speaking.learning_sessions SET state=NULL, public_view=NULL,
        status='stopped', lease_id=NULL, lease_until=NULL, content_deleted_at=$3,
        content_delete_reason=$4, revision=revision+1, updated_at=$3 WHERE tenant_id=$1 AND id=$2`,
      [tenant, row.id, new Date(now()), reason]);
      await learningAudit(tx, actor, tenant, 'learning.content_deleted', row.id, { reason });
    }
    return rows.length;
  }
  return {
    days,
    async preview(actor, tenant, student) {
      return database.transaction(async tx => {
        await studentScope(tx, actor, tenant, student);
        const before = new Date(now()).toISOString();
        const count = (await tx.query(`SELECT count(*)::int AS count FROM speaking.learning_sessions
          WHERE tenant_id=$1 AND student_id=$2 AND content_deleted_at IS NULL AND started_at<=$3`, [tenant, student, before])).rows[0].count;
        return { count, before, retentionDays: days };
      });
    },
    async deleteStudent(actor, tenant, student, input) {
      requireValue(input?.confirmed === true && Object.keys(input).every(key => ['confirmed', 'before'].includes(key)),
        'DELETE_CONFIRMATION', '请先核对要清除的学生与学习记录范围。');
      const before = typeof input.before === 'string' ? Date.parse(input.before) : NaN;
      requireValue(Number.isFinite(before) && before <= now() && before >= now() - 15 * 60000,
        'DELETE_PREVIEW_EXPIRED', '清除范围已过期，请重新核对。', 409);
      return database.transaction(async tx => {
        await studentScope(tx, actor, tenant, student);
        const rows = (await tx.query(`SELECT id FROM speaking.learning_sessions WHERE tenant_id=$1 AND student_id=$2
          AND content_deleted_at IS NULL AND started_at<=$3 ORDER BY id`, [tenant, student, new Date(before)])).rows;
        return { deleted: await erase(tx, tenant, rows, 'institution_request', actor) };
      });
    },
    async sweep({ dryRun = false, batchSize = 100 } = {}) {
      requireValue(Number.isInteger(batchSize) && batchSize >= 1 && batchSize <= 1000, 'INVALID_BATCH', '清理批次数量无效。');
      const cutoff = new Date(now() - days * day);
      if (dryRun) return { dryRun: true, days, eligible: (await database.query(`SELECT count(*)::int AS count
        FROM speaking.learning_sessions WHERE content_deleted_at IS NULL AND started_at<$1`, [cutoff])).rows[0].count };
      const candidates = (await database.query(`SELECT tenant_id, id FROM speaking.learning_sessions
        WHERE content_deleted_at IS NULL AND started_at<$1 ORDER BY started_at,id LIMIT $2`, [cutoff, batchSize])).rows;
      let deleted = 0;
      for (const tenant of [...new Set(candidates.map(row => row.tenant_id))].sort()) {
        deleted += await database.transaction(async tx => {
          await tx.query('SELECT id FROM speaking.tenants WHERE id=$1 FOR UPDATE', [tenant]);
          const rows = (await tx.query(`SELECT id FROM speaking.learning_sessions WHERE tenant_id=$1 AND id=ANY($2::uuid[])
            AND content_deleted_at IS NULL AND started_at<$3`, [tenant, candidates.filter(row => row.tenant_id === tenant).map(row => row.id), cutoff])).rows;
          return erase(tx, tenant, rows, 'retention_expired');
        });
      }
      await database.query('DELETE FROM speaking.learning_media WHERE expires_at<=$1', [new Date(now())]);
      return { dryRun: false, days, deleted, batchFull: candidates.length === batchSize };
    },
  };
}
