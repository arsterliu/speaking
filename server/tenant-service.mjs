import { randomUUID } from 'node:crypto';
import { fault, requireValue } from './errors.mjs';
import { tenantPermissions, tenantServiceAvailable } from './tenant-access.mjs';

const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const memberRoles = ['org_admin', 'teacher', 'student'];
function id(value) { requireValue(typeof value === 'string' && uuidPattern.test(value), 'INVALID_ID', '标识无效。'); return value; }
function text(value, maximum = 80) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value),
    'INVALID_INPUT', '请输入有效且长度合适的文本。');
  return value.trim();
}
function shape(value, allowed, required = allowed) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key)) && required.every(key => Object.hasOwn(value, key)),
  'INVALID_INPUT', '字段缺失或包含不允许的字段。');
}
function rolesOf(value, allowOwner = false) {
  const allowed = allowOwner ? [...memberRoles, 'org_owner'] : memberRoles;
  requireValue(Array.isArray(value) && value.length > 0 && value.length <= allowed.length
    && value.every(role => allowed.includes(role)) && new Set(value).size === value.length
    && (!value.includes('student') || value.length === 1), 'INVALID_ROLES', '成员角色无效；学生角色须单独使用，负责人须通过转交流程设置。');
  return [...value].sort();
}
function iso(value) { return value === null ? null : new Date(value).toISOString(); }
function tenantDto(row) {
  return { id: row.id, slug: row.slug, name: row.name, status: row.status, serviceUntil: iso(row.service_until) };
}
function memberDto(row) {
  return { id: row.id, tenantId: row.tenant_id, displayName: row.display_name, status: row.status, roles: [...row.roles].sort() };
}
const memberSelect = `SELECT m.*, ARRAY(SELECT r.role FROM speaking.membership_roles r
  WHERE r.tenant_id = m.tenant_id AND r.membership_id = m.id ORDER BY r.role) AS roles FROM speaking.memberships m`;

// INTERNAL service, not an authentication mechanism. actorId must come from the
// verified server login in I2, never request JSON, headers or the legacy owner cookie.
// All role/state decisions are reloaded inside the current database transaction.
export function createTenantService(database, { now = Date.now } = {}) {
  async function transaction(work) {
    try { return await database.transaction(work); }
    catch (error) {
      if (error.code === '23505') throw fault('RECORD_EXISTS', '机构或成员已存在，请检查现有记录。', 409);
      if (error.code === '23503') throw fault('RELATED_RECORD_INVALID', '关联记录无效，不能跨机构关联。', 409);
      throw error;
    }
  }
  async function account(tx, userId) {
    const row = (await tx.query('SELECT id, status FROM speaking.accounts WHERE id = $1 FOR SHARE', [id(userId)])).rows[0];
    requireValue(row?.status === 'active', 'ACCOUNT_UNAVAILABLE', '账户暂不可用，请重新登录并核对账号状态。', 403);
    return row;
  }
  async function platform(tx, actorId) {
    await account(tx, actorId);
    const row = (await tx.query("SELECT user_id FROM speaking.platform_roles WHERE user_id = $1 AND role = 'platform_admin' FOR SHARE", [actorId])).rows[0];
    requireValue(row, 'PLATFORM_FORBIDDEN', '需要平台管理权限。', 403);
  }
  async function tenant(tx, tenantId, lock = false) {
    const row = (await tx.query(`SELECT * FROM speaking.tenants WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id(tenantId)])).rows[0];
    requireValue(row, 'TENANT_NOT_FOUND', '机构不存在或无权访问。', 404);
    return tenantDto(row);
  }
  async function context(tx, actorId, tenantId, lock = false) {
    await account(tx, actorId);
    // Lock the tenant before loading member roles on writes. Every member/state
    // mutation follows this order, so concurrent revocation cannot use old grants.
    const organization = await tenant(tx, tenantId, lock);
    const member = (await tx.query(`${memberSelect} WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenantId, actorId])).rows[0];
    requireValue(member?.status === 'active', 'TENANT_NOT_FOUND', '机构不存在或无权访问。', 404);
    return { tenant: organization, membership: memberDto(member), permissions: tenantPermissions(member.roles, organization, now()),
      serviceAvailable: tenantServiceAvailable(organization, now()) };
  }
  function permit(access, permission) {
    requireValue(access.permissions.includes(permission), 'TENANT_FORBIDDEN', '当前机构身份没有这项权限，或机构服务暂不可用。', 403);
  }
  async function member(tx, tenantId, membershipId) {
    const row = (await tx.query(`${memberSelect} WHERE m.tenant_id = $1 AND m.id = $2`, [id(tenantId), id(membershipId)])).rows[0];
    requireValue(row, 'MEMBER_NOT_FOUND', '成员不存在或不属于当前机构。', 404);
    return row;
  }
  function manageable(access, previousRoles, nextRoles = []) {
    permit(access, 'members.write');
    requireValue(!previousRoles.includes('org_owner'), 'OWNER_PROTECTED', '请先转交机构负责人，不能直接修改其角色或停用。', 409);
    if ([...previousRoles, ...nextRoles].includes('org_admin')) permit(access, 'admins.write');
  }
  async function audit(tx, actorId, tenantId, action, targetId, details = {}) {
    // Only allowlisted state/role metadata is passed by service methods, never
    // names, auth subjects, credentials, recordings or request payloads.
    await tx.query(`INSERT INTO speaking.audit_events (id, tenant_id, actor_id, action, target_id, details)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb)`, [randomUUID(), tenantId, actorId, action, targetId, JSON.stringify(details)]);
  }
  async function insertRoles(tx, tenantId, membershipId, roles) {
    for (const role of roles) await tx.query(`INSERT INTO speaking.membership_roles (tenant_id, membership_id, role)
      VALUES ($1, $2, $3) ON CONFLICT (tenant_id, membership_id, role) DO NOTHING`, [tenantId, membershipId, role]);
  }
  async function insertMember(tx, tenantId, userId, displayName, roles) {
    await account(tx, userId);
    const membershipId = randomUUID();
    await tx.query('INSERT INTO speaking.memberships (id, tenant_id, user_id, display_name) VALUES ($1, $2, $3, $4)',
      [membershipId, tenantId, userId, displayName]);
    await insertRoles(tx, tenantId, membershipId, roles);
    return memberDto(await member(tx, tenantId, membershipId));
  }
  function identity(input) {
    shape(input, ['issuer', 'subject']);
    // Preserve the exact issuer/subject tuple. Trimming subjects would merge identities.
    const issuer = text(input.issuer, 500);
    const subject = text(input.subject, 255);
    requireValue(issuer === input.issuer && subject === input.subject, 'INVALID_IDENTITY', '认证标识不能包含首尾空白。');
    let url;
    try { url = new URL(issuer); } catch { throw fault('INVALID_IDENTITY', '认证来源须为 HTTPS 地址。'); }
    requireValue(url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search,
      'INVALID_IDENTITY', '认证来源须为不含凭据、查询或片段的 HTTPS 地址。');
    return { issuer, subject };
  }
  async function resolveAccount(tx, verifiedIdentity) {
    const { issuer, subject } = identity(verifiedIdentity);
    // A unique identity maps to one account, with no email-based auto-linking.
    await tx.query(`INSERT INTO speaking.accounts (id, auth_issuer, auth_subject) VALUES ($1, $2, $3)
      ON CONFLICT (auth_issuer, auth_subject) DO NOTHING`, [randomUUID(), issuer, subject]);
    const row = (await tx.query('SELECT id, status FROM speaking.accounts WHERE auth_issuer = $1 AND auth_subject = $2 FOR SHARE', [issuer, subject])).rows[0];
    requireValue(row.status === 'active', 'ACCOUNT_UNAVAILABLE', '账户已停用。', 403);
    return { id: row.id };
  }
  function deadline(value, status) {
    requireValue(value === null || typeof value === 'string' && /Z$|[+-]\d{2}:\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)),
      'INVALID_SERVICE_PERIOD', '服务期限须为带时区的时间或 null。');
    requireValue(status !== 'trial' || value !== null, 'INVALID_SERVICE_PERIOD', '试用机构必须设置到期时间。');
    return iso(value);
  }

  return {
    isPlatformAdmin: actorId => transaction(async tx => {
      await account(tx, actorId);
      return (await tx.query("SELECT user_id FROM speaking.platform_roles WHERE user_id = $1 AND role = 'platform_admin' FOR SHARE", [actorId])).rows.length > 0;
    }),
    // Called only AFTER an identity provider has verified a login/invitation.
    resolveVerifiedAccount: verifiedIdentity => transaction(tx => resolveAccount(tx, verifiedIdentity)),

    // Deployment-only operation: no HTTP route. It is not a password or login.
    bootstrapPlatformAdmin: verifiedIdentity => transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(187031, 2)');
      requireValue((await tx.query('SELECT singleton FROM speaking.platform_initialization')).rows.length === 0
        && (await tx.query('SELECT user_id FROM speaking.platform_roles LIMIT 1')).rows.length === 0,
        'PLATFORM_ALREADY_INITIALIZED', '平台已初始化；不能再次通过初始化命令授予管理员。', 409);
      const user = await resolveAccount(tx, verifiedIdentity);
      await tx.query("INSERT INTO speaking.platform_roles (user_id, role) VALUES ($1, 'platform_admin')", [user.id]);
      await tx.query('INSERT INTO speaking.platform_initialization (admin_user_id) VALUES ($1)', [user.id]);
      await audit(tx, user.id, null, 'platform.bootstrap', user.id);
      return user;
    }),

    listTenants: actorId => transaction(async tx => {
      await platform(tx, actorId);
      const rows=(await tx.query(`SELECT t.*,EXISTS(
        SELECT 1 FROM speaking.service_periods p WHERE p.tenant_id=t.id AND p.enabled
          AND p.starts_at<=$1 AND p.ends_at>$1) AS has_period
        FROM speaking.tenants t ORDER BY t.created_at,t.id`,[new Date(now())])).rows;
      return rows.map(row=>({...tenantDto(row),ownerPhone:row.owner_phone||'',hasCurrentPeriod:row.has_period}));
    }),

    createTenant: (actorId, input) => transaction(async tx => {
      await platform(tx, actorId);
      shape(input, ['slug', 'name', 'ownerUserId', 'ownerDisplayName', 'status', 'serviceUntil']);
      requireValue(typeof input.slug === 'string' && /^[a-z][a-z0-9-]{2,47}$/u.test(input.slug), 'INVALID_SLUG', '机构标识须为 3—48 位小写字母、数字或连字符，并以字母开头。');
      requireValue(['trial', 'active'].includes(input.status), 'INVALID_TENANT_STATE', '新机构须为试用或启用状态。');
      const until = deadline(input.serviceUntil, input.status);
      requireValue(until === null || Date.parse(until) > now(), 'INVALID_SERVICE_PERIOD', '新机构的服务期限须晚于当前时间。');
      const tenantId = randomUUID();
      await tx.query(`INSERT INTO speaking.tenants (id, slug, name, status, service_until) VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, input.slug, text(input.name), input.status, until]);
      const owner = await insertMember(tx, tenantId, id(input.ownerUserId), text(input.ownerDisplayName), ['org_owner']);
      await audit(tx, actorId, tenantId, 'tenant.created', tenantId, { status: input.status, serviceUntil: until, ownerMembershipId: owner.id });
      return { tenant: await tenant(tx, tenantId), owner };
    }),

    setTenantState: (actorId, tenantId, input) => transaction(async tx => {
      await platform(tx, actorId);
      shape(input, ['status', 'serviceUntil']);
      requireValue(['trial', 'active', 'suspended', 'closed'].includes(input.status), 'INVALID_TENANT_STATE', '机构状态无效。');
      const previous = await tenant(tx, tenantId, true);
      requireValue(previous.status !== 'closed', 'TENANT_CLOSED', '机构已关闭，不能通过普通状态变更恢复。', 409);
      const until = deadline(input.serviceUntil, input.status);
      await tx.query('UPDATE speaking.tenants SET status = $2, service_until = $3, updated_at = now() WHERE id = $1', [tenantId, input.status, until]);
      await audit(tx, actorId, tenantId, 'tenant.state_changed', tenantId,
        { before: { status: previous.status, serviceUntil: previous.serviceUntil }, after: { status: input.status, serviceUntil: until } });
      return tenant(tx, tenantId);
    }),

    listMyMemberships: actorId => transaction(async tx => {
      await account(tx, actorId);
      const rows = (await tx.query(`${memberSelect} WHERE m.user_id = $1 AND m.status = 'active' ORDER BY m.created_at, m.id`, [actorId])).rows;
      const result = [];
      for (const row of rows) {
        const organization = await tenant(tx, row.tenant_id);
        result.push({ tenant: organization, membership: memberDto(row), permissions: tenantPermissions(row.roles, organization, now()),
          serviceAvailable: tenantServiceAvailable(organization, now()) });
      }
      return result;
    }),

    getAccess: (actorId, tenantId) => transaction(tx => context(tx, actorId, tenantId)),

    listMembers: (actorId, tenantId) => transaction(async tx => {
      const access = await context(tx, actorId, tenantId);
      permit(access, 'members.read');
      return (await tx.query(`${memberSelect} WHERE m.tenant_id = $1 ORDER BY m.created_at, m.id`, [tenantId])).rows.map(memberDto);
    }),

    // I2 invitation redemption must bind userId/roles to its stored invitation;
    // do not expose this internal method as arbitrary browser user-ID enrollment.
    addMember: (actorId, tenantId, input) => transaction(async tx => {
      const access = await context(tx, actorId, tenantId, true);
      shape(input, ['userId', 'displayName', 'roles']);
      const roles = rolesOf(input.roles);
      manageable(access, [], roles);
      const added = await insertMember(tx, tenantId, id(input.userId), text(input.displayName), roles);
      await audit(tx, actorId, tenantId, 'membership.added', added.id, { roles });
      return added;
    }),

    setMemberRoles: (actorId, tenantId, membershipId, newRoles) => transaction(async tx => {
      const access = await context(tx, actorId, tenantId, true);
      const previous = await member(tx, tenantId, membershipId);
      const isOwner = previous.roles.includes('org_owner');
      const roles = rolesOf(newRoles, isOwner);
      if (isOwner) {
        permit(access, 'ownership.transfer');
        requireValue(roles.includes('org_owner'), 'OWNER_PROTECTED', '不能移除负责人角色，请使用负责人转交。', 409);
      } else manageable(access, previous.roles, roles);
      await tx.query('DELETE FROM speaking.membership_roles WHERE tenant_id = $1 AND membership_id = $2', [tenantId, membershipId]);
      await insertRoles(tx, tenantId, membershipId, roles);
      await tx.query('UPDATE speaking.memberships SET updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenantId, membershipId]);
      await audit(tx, actorId, tenantId, 'membership.roles_changed', membershipId, { before: previous.roles, after: roles });
      return memberDto(await member(tx, tenantId, membershipId));
    }),

    setMemberStatus: (actorId, tenantId, membershipId, status) => transaction(async tx => {
      const access = await context(tx, actorId, tenantId, true);
      const previous = await member(tx, tenantId, membershipId);
      requireValue(['active', 'suspended', 'removed'].includes(status), 'INVALID_MEMBER_STATUS', '成员状态无效。');
      // Revocation remains available to an authorized owner/admin when service is
      // suspended/expired. It must never restore service or reactivate a member.
      if (status !== 'active' && !access.serviceAvailable) {
        requireValue(access.membership.roles.some(role => ['org_owner', 'org_admin'].includes(role)), 'TENANT_FORBIDDEN', '需要机构管理权限。', 403);
        requireValue(!previous.roles.includes('org_owner'), 'OWNER_PROTECTED', '请先转交机构负责人。', 409);
        if (previous.roles.includes('org_admin')) requireValue(access.membership.roles.includes('org_owner'), 'TENANT_FORBIDDEN', '只有负责人可以管理教务管理员。', 403);
      } else manageable(access, previous.roles);
      await tx.query('UPDATE speaking.memberships SET status = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenantId, membershipId, status]);
      await audit(tx, actorId, tenantId, 'membership.status_changed', membershipId, { before: previous.status, after: status });
      return memberDto(await member(tx, tenantId, membershipId));
    }),

    transferOwnership: (actorId, tenantId, newOwnerMembershipId) => transaction(async tx => {
      const access = await context(tx, actorId, tenantId, true);
      permit(access, 'ownership.transfer');
      const next = await member(tx, tenantId, newOwnerMembershipId);
      await account(tx, next.user_id);
      requireValue(next.id !== access.membership.id && next.status === 'active'
        && next.roles.some(role => ['teacher', 'org_admin'].includes(role)) && !next.roles.includes('student'),
      'INVALID_NEW_OWNER', '新负责人须为本机构另一位有效的教师或教务管理员。');
      await tx.query("DELETE FROM speaking.membership_roles WHERE tenant_id = $1 AND membership_id = $2 AND role = 'org_owner'", [tenantId, access.membership.id]);
      await insertRoles(tx, tenantId, access.membership.id, ['org_admin']);
      await insertRoles(tx, tenantId, next.id, ['org_owner']);
      await tx.query(`UPDATE speaking.tenants SET owner_phone=COALESCE(
        (SELECT phone FROM speaking.account_contacts WHERE user_id=$2),'') WHERE id=$1`, [tenantId, next.user_id]);
      await audit(tx, actorId, tenantId, 'tenant.ownership_transferred', next.id, { previousOwnerMembershipId: access.membership.id });
      return memberDto(await member(tx, tenantId, next.id));
    }),

    listAudit: (actorId, tenantId) => transaction(async tx => {
      const access = await context(tx, actorId, tenantId);
      permit(access, 'audit.read');
      return (await tx.query(`SELECT id, action, target_id AS "targetId", details, created_at AS "createdAt"
        FROM speaking.audit_events WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100`, [tenantId])).rows;
    }),
  };
}
