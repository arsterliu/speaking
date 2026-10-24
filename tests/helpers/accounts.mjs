import { createServer } from 'node:http';
import { once } from 'node:events';
import { testPostgres } from './pglite-pool.mjs';
import { migrateDatabase } from '../../server/database-migrations.mjs';
import { createAccountAuth, passwordIdentityIssuer } from '../../server/account-auth.mjs';
import { createTenantService } from '../../server/tenant-service.mjs';
import { createInvitationService } from '../../server/invitations.mjs';

export const testPassword = 'test-only-correct-password-729';
export async function accountFixture(t, { database: providedDatabase, baseURL: requestedBaseURL,
  secret = 'isolated-auth-test-secret-over-32-characters', password = testPassword, migrationDirectory } = {}) {
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const baseURL = requestedBaseURL ?? `http://127.0.0.1:${reservation.address().port}`;
  await new Promise(resolve => reservation.close(resolve));
  const database = providedDatabase ?? testPostgres(); await migrateDatabase(database, migrationDirectory ? { directory: migrationDirectory } : {});
  t.after(() => database.close());
  let resetToken;
  const auth = createAccountAuth({ pool: database.pool, baseURL, secret, recoverySink: async data => { resetToken = data.token; } });
  const tenants = createTenantService(database); const invites = createInvitationService(database);
  let count = 0;
  async function account(username, platform = false) {
    const result = await auth.register({ username, password, name: username }, new Headers({ 'x-real-ip': `192.0.2.${++count}` }));
    if (!result.ok) throw new Error(`fixture register: ${result.status}`);
    const { user } = await result.json();
    const identity = { issuer: passwordIdentityIssuer, subject: user.id };
    const core = await tenants[platform ? 'bootstrapPlatformAdmin' : 'resolveVerifiedAccount'](identity);
    return { ...core, authId: user.id, username };
  }
  async function signIn(user) {
    const result = await auth.dispatch('/sign-in/username', { username: user.username, password }, new Headers({ 'x-real-ip': `192.0.2.${++count}` }));
    if (!result.ok) throw new Error(`fixture login: ${result.status}`);
    const cookie = result.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
    return { cookie, body: await result.json(), headers: new Headers({ cookie }) };
  }
  const platform = await account('platform_admin', true);
  const owner = await account('owner_alpha');
  const other = await account('owner_beta');
  const teacher = await account('teacher_alpha');
  const student = await account('student_alpha');
  const orgInput = (slug, user) => ({ slug, name: `机构 ${slug}`, ownerUserId: user.id, ownerDisplayName: user.username, status: 'active', serviceUntil: null });
  const alpha = (await tenants.createTenant(platform.id, orgInput('alpha', owner))).tenant;
  const beta = (await tenants.createTenant(platform.id, orgInput('beta', other))).tenant;
  const teacherMember = await tenants.addMember(owner.id, alpha.id, { userId: teacher.id, displayName: '林老师', roles: ['teacher'] });
  const studentMember = await tenants.addMember(owner.id, alpha.id, { userId: student.id, displayName: '小林', roles: ['student'] });
  return { database, auth, tenants, invites, baseURL, secret, account, signIn, platform, owner, other, teacher, student, alpha, beta, teacherMember, studentMember, resetToken: () => resetToken };
}
