import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { loginName, passwordIdentityIssuer } from './account-auth.mjs';
import { requireValue, fault } from './errors.mjs';

const digest = token => createHash('sha256').update(token).digest('hex');
const scoped = tx => createTenantService({ transaction: work => work(tx) });
function displayName(value) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !/[\u0000-\u001f\u007f]/u.test(value), 'INVALID_NAME', '请输入 1—80 字的姓名。');
  return value.trim();
}
function invitationDto(row, now) {
  return { id: row.id, kind: row.kind, tenantId: row.tenant_id, organization: row.organization ?? row.tenant_input?.name,
    username: row.target_username, displayName: row.display_name, roles: row.roles,
    status: row.status === 'pending' && new Date(row.expires_at).getTime() <= now ? 'expired' : row.status,
    expiresAt: new Date(row.expires_at).toISOString() };
}
export function createInvitationService(database, { now = Date.now } = {}) {
  async function transaction(work) {
    try { return await database.transaction(work); }
    catch (error) { if (error.code === '23505') throw fault('INVITATION_CONFLICT', '已有机构、成员或待处理邀请，请先检查或撤销旧邀请。', 409); throw error; }
  }
  async function audit(tx, actor, row, action) {
    await tx.query('INSERT INTO speaking.audit_events (id, tenant_id, actor_id, action, target_id, details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)',
      [randomUUID(), row.tenant_id, actor, action, row.id, JSON.stringify({ kind: row.kind, roles: row.roles })]);
  }
  async function allowed(tx, actor, row, revoke = false) {
    const tenants = scoped(tx);
    if (row.kind === 'owner') {
      requireValue(await tenants.isPlatformAdmin(actor), 'PLATFORM_FORBIDDEN', '需要平台管理权限。', 403);
    } else {
      // Serialize against member revocation and tenant state changes.
      await tx.query('SELECT id FROM speaking.tenants WHERE id = $1 FOR UPDATE', [row.tenant_id]);
      const access = await tenants.getAccess(actor, row.tenant_id);
      requireValue(revoke ? access.membership.roles.some(role => ['org_owner', 'org_admin'].includes(role))
        : access.permissions.includes('members.write'), 'TENANT_FORBIDDEN', '当前身份不能签发或兑换此邀请。', 403);
      if (row.roles.includes('org_admin')) requireValue(access.membership.roles.includes('org_owner'), 'TENANT_FORBIDDEN', '只有机构负责人可以邀请教务管理员。', 403);
    }
  }
  async function pending(tx, token) {
    requireValue(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(token), 'INVITATION_UNAVAILABLE', '邀请无效、已使用或已过期，请联系邀请人。', 404);
    const row = (await tx.query('SELECT i.*, t.name AS organization FROM speaking.invitations i LEFT JOIN speaking.tenants t ON t.id = i.tenant_id WHERE token_hash = $1 FOR UPDATE OF i', [digest(token)])).rows[0];
    requireValue(row?.status === 'pending' && new Date(row.expires_at).getTime() > now(), 'INVITATION_UNAVAILABLE', '邀请无效、已使用或已过期，请联系邀请人。', 404);
    await allowed(tx, row.issuer_id, row);
    return row;
  }
  async function create(actor, kind, tenantId, input) {
    const username = loginName(input.username);
    const name = displayName(input.displayName);
    const roles = kind === 'owner' ? ['org_owner'] : input.roles;
    requireValue(Array.isArray(roles) && roles.length > 0 && new Set(roles).size === roles.length
      && roles.every(role => (kind === 'owner' ? ['org_owner'] : ['org_admin', 'teacher', 'student']).includes(role))
      && (!roles.includes('student') || roles.length === 1), 'INVALID_ROLES', '邀请角色无效。');
    let tenantInput = null;
    if (kind === 'owner') {
      const { slug, name: orgName, status, serviceUntil } = input.tenant ?? {};
      requireValue(typeof slug === 'string' && /^[a-z][a-z0-9-]{2,47}$/u.test(slug), 'INVALID_SLUG', '机构标识须为 3—48 位小写字母、数字或连字符。');
      requireValue(['trial', 'active'].includes(status) && (serviceUntil === null ? status === 'active' : typeof serviceUntil === 'string' && /Z$|[+-]\d{2}:\d{2}$/u.test(serviceUntil) && Date.parse(serviceUntil) > now()), 'INVALID_SERVICE_PERIOD', '请填写有效的机构状态及未来的服务期限。');
      tenantInput = { slug, name: displayName(orgName), status, serviceUntil };
    }
    const token = randomBytes(32).toString('base64url');
    return transaction(async tx => {
      const row = { id: randomUUID(), kind, tenant_id: tenantId, tenant_input: tenantInput, issuer_id: actor,
        target_username: username, display_name: name, roles, status: 'pending', expires_at: new Date(now() + 72 * 3600_000) };
      await allowed(tx, actor, row);
      if (kind === 'owner') requireValue(!(await tx.query('SELECT id FROM speaking.tenants WHERE slug = $1', [tenantInput.slug])).rows.length, 'TENANT_EXISTS', '机构标识已使用。', 409);
      if (kind === 'member') {
        const existing = await tx.query(`SELECT m.id FROM speaking.memberships m JOIN speaking.accounts a ON a.id = m.user_id
          JOIN speaking.auth_users u ON a.auth_issuer = $3 AND a.auth_subject = u.id WHERE m.tenant_id = $1 AND u.username = $2`, [tenantId, username, passwordIdentityIssuer]);
        requireValue(!existing.rows.length, 'MEMBER_EXISTS', '此账号已有本机构成员记录，请在成员列表管理。', 409);
      }
      // Expired pending records no longer reserve a name; no token can revive them.
      await tx.query("UPDATE speaking.invitations SET status = 'revoked' WHERE status = 'pending' AND expires_at <= $1", [new Date(now())]);
      await tx.query(`INSERT INTO speaking.invitations (id,kind,tenant_id,tenant_input,issuer_id,target_username,display_name,roles,token_hash,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [row.id, kind, tenantId, tenantInput, actor, username, name, roles, digest(token), row.expires_at]);
      await audit(tx, actor, row, 'invitation.created');
      return { ...invitationDto(row, now()), token };
    });
  }
  return {
    createOwner: (actor, input) => create(actor, 'owner', null, input),
    createMember: (actor, tenantId, input) => create(actor, 'member', tenantId, input),
    preview: token => transaction(async tx => {
      const row = await pending(tx, token);
      const existing = (await tx.query('SELECT id FROM speaking.auth_users WHERE username = $1', [row.target_username])).rows.length > 0;
      return { ...invitationDto(row, now()), existingAccount: existing };
    }),
    list: (actor, tenantId = null) => transaction(async tx => {
      await allowed(tx, actor, { kind: tenantId ? 'member' : 'owner', tenant_id: tenantId, roles: [] }, true);
      return (await tx.query(`SELECT i.*, t.name AS organization FROM speaking.invitations i LEFT JOIN speaking.tenants t ON t.id = i.tenant_id
        WHERE ($1::uuid IS NULL AND i.kind = 'owner') OR ($1::uuid IS NOT NULL AND i.tenant_id = $1 AND i.kind = 'member') ORDER BY i.created_at DESC LIMIT 100`, [tenantId])).rows.map(row => invitationDto(row, now()));
    }),
    revoke: (actor, invitationId, tenantId = null) => transaction(async tx => {
      const row = (await tx.query('SELECT * FROM speaking.invitations WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $2 FOR UPDATE', [invitationId, tenantId])).rows[0];
      requireValue(row, 'INVITATION_UNAVAILABLE', '邀请不存在。', 404);
      await allowed(tx, actor, row, true);
      requireValue(row.status === 'pending', 'INVITATION_UNAVAILABLE', '邀请已处理。', 409);
      await tx.query("UPDATE speaking.invitations SET status = 'revoked' WHERE id = $1", [row.id]);
      await audit(tx, actor, row, 'invitation.revoked');
      return { ok: true };
    }),
    accept: (actor, authUserId, token) => transaction(async tx => {
      const row = await pending(tx, token);
      const user = (await tx.query(`SELECT u.username FROM speaking.auth_users u JOIN speaking.accounts a
        ON a.auth_subject = u.id AND a.auth_issuer = $3 WHERE u.id = $1 AND a.id = $2 AND a.status = 'active' FOR SHARE OF a`, [authUserId, actor, passwordIdentityIssuer])).rows[0];
      requireValue(user?.username === row.target_username, 'INVITATION_ACCOUNT_MISMATCH', '请使用邀请指定的账号登录。', 403);
      let tenantId = row.tenant_id;
      const tenants = scoped(tx);
      if (row.kind === 'owner') {
        const result = await tenants.createTenant(row.issuer_id, { ...row.tenant_input, ownerUserId: actor, ownerDisplayName: row.display_name });
        tenantId = result.tenant.id;
      } else await tenants.addMember(row.issuer_id, tenantId, { userId: actor, displayName: row.display_name, roles: row.roles });
      await tx.query("UPDATE speaking.invitations SET status = 'accepted', tenant_id = $2, accepted_by = $3, accepted_at = $4 WHERE id = $1", [row.id, tenantId, actor, new Date(now())]);
      await audit(tx, actor, { ...row, tenant_id: tenantId }, 'invitation.accepted');
      return { tenantId };
    }),
  };
}
