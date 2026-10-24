// Institution-wide permissions only. Class/student data grants are deliberately
// absent until class assignments and student identity are implemented in I3.
const grants = Object.freeze({
  org_owner: ['org.read', 'members.read', 'members.write', 'admins.write', 'ownership.transfer', 'audit.read', 'subscription.read'],
  org_admin: ['org.read', 'members.read', 'members.write', 'audit.read'],
  teacher: ['org.read'],
  student: ['org.read'],
});
const writePermissions = new Set(['members.write', 'admins.write', 'ownership.transfer']);

export function tenantServiceAvailable(tenant, now = Date.now()) {
  return Boolean(tenant && ['trial', 'active'].includes(tenant.status)
    && (tenant.serviceUntil === null || Number.isFinite(Date.parse(tenant.serviceUntil)) && Date.parse(tenant.serviceUntil) > now)
    && (tenant.status !== 'trial' || tenant.serviceUntil !== null));
}

export function tenantPermissions(roles, tenant, now = Date.now()) {
  const available = tenantServiceAvailable(tenant, now);
  return [...new Set(roles.flatMap(role => Object.hasOwn(grants, role) ? grants[role] : []))]
    .filter(permission => available || !writePermissions.has(permission)).sort();
}
