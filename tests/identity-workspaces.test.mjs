import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { accountFixture, testPassword } from './helpers/accounts.mjs';
import { createInvitationService } from '../server/invitations.mjs';
import { createAccountAuth } from '../server/account-auth.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { createApp } from '../server/http.mjs';
import { createStore } from '../server/store.mjs';
import { loadConfig } from '../server/providers.mjs';
import { createHmac } from 'node:crypto';

test('I2 真实密码认证、邀请及工作台隔离', async t => {
  const f = await accountFixture(t);
  const { database: db, auth, tenants, invites, platform, owner, other, teacher, student, alpha, beta } = f;
  const statusCode = code => error => error.code === code;
  await t.test('密码仅保存散列；禁止未经邀请的注册，不返回通用身份映射', async () => {
    const saved = (await db.query('SELECT password FROM speaking.auth_credentials WHERE "userId" = $1', [owner.authId])).rows[0].password;
    assert.notEqual(saved, testPassword); assert.ok(saved.length > 64); assert.ok(!saved.includes(testPassword));
    const denied = await auth.dispatch('/sign-up/email', { username: 'uninvited', email: 'uninvited@accounts.speaking.invalid', name: 'x', password: testPassword });
    assert.equal(denied.status, 403);
    const bad = await auth.dispatch('/sign-in/username', { username: owner.username, password: 'wrong-password-123' }); assert.equal(bad.status, 401);
    const login = await f.signIn(owner); assert.equal((await auth.session(login.headers)).user.id, owner.authId);
    assert.equal(await auth.session(new Headers({ cookie: login.cookie.replace(/session_token=[^;]+/u, 'session_token=X') })), null);
  });
  await t.test('退出撤销服务器会话，复制原 Cookie 也不能重放', async () => {
    const login = await f.signIn(owner);
    assert.equal((await auth.dispatch('/sign-out', {}, login.headers)).status, 200);
    assert.equal(await auth.session(login.headers), null);
  });
  await t.test('过期会话不通过；HTTPS 会话 Cookie 为 Secure/HttpOnly/SameSite=Strict', async () => {
    const login = await f.signIn(other);
    await db.query('UPDATE speaking.auth_sessions SET "expiresAt" = now() - interval \'1 second\' WHERE "userId" = $1', [other.authId]);
    assert.equal(await auth.session(login.headers), null);
    const secureAuth = createAccountAuth({ pool: db.pool, baseURL: 'https://test.speaking.invalid', secret: f.secret });
    const result = await secureAuth.dispatch('/sign-in/username', { username: other.username, password: testPassword });
    const cookies = result.headers.getSetCookie().join(';');
    assert.match(cookies, /Secure/u); assert.match(cookies, /HttpOnly/u); assert.match(cookies, /SameSite=Strict/iu);
  });
  await t.test('邀请只存摘要，绑定目标账号、机构与角色，重复和并发兑换仅一次成功', async () => {
    const user = await f.account('invited_teacher');
    const invite = await invites.createMember(owner.id, alpha.id, { username: user.username, displayName: '受邀教师', roles: ['teacher'] });
    const saved = (await db.query('SELECT token_hash FROM speaking.invitations WHERE id = $1', [invite.id])).rows[0];
    assert.equal(saved.token_hash.length, 64); assert.ok(!JSON.stringify(saved).includes(invite.token));
    await assert.rejects(invites.accept(other.id, other.authId, invite.token), statusCode('INVITATION_ACCOUNT_MISMATCH'));
    const results = await Promise.allSettled([invites.accept(user.id, user.authId, invite.token), invites.accept(user.id, user.authId, invite.token)]);
    assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
    assert.deepEqual((await tenants.getAccess(user.id, alpha.id)).membership.roles, ['teacher']);
    await assert.rejects(invites.preview(invite.token), statusCode('INVITATION_UNAVAILABLE'));
    assert.ok(!(JSON.stringify(await invites.list(owner.id, alpha.id))).includes(invite.token));
  });
  await t.test('撤销、过期、角色提升与跨机构邀请被拒绝', async () => {
    const invite = await invites.createMember(owner.id, alpha.id, { username: 'expired_user', displayName: '邀请', roles: ['student'] });
    const future = createInvitationService(db, { now: () => Date.now() + 73 * 3600_000 });
    await assert.rejects(future.preview(invite.token), statusCode('INVITATION_UNAVAILABLE'));
    await invites.revoke(owner.id, invite.id, alpha.id);
    await assert.rejects(invites.preview(invite.token), statusCode('INVITATION_UNAVAILABLE'));
    await assert.rejects(invites.createMember(teacher.id, alpha.id, { username: 'role_attack', displayName: 'x', roles: ['org_admin'] }), statusCode('TENANT_FORBIDDEN'));
    await assert.rejects(invites.createMember(owner.id, beta.id, { username: 'other_attack', displayName: 'x', roles: ['teacher'] }), statusCode('TENANT_NOT_FOUND'));
    await assert.rejects(invites.createMember(owner.id, alpha.id, { username: 'bad_roles', displayName: 'x', roles: ['teacher', 'student'] }), statusCode('INVALID_ROLES'));
  });
  await t.test('签发人降权后邀请失效，停用机构不能兑换', async () => {
    const admin = await f.account('temporary_admin');
    const member = await tenants.addMember(owner.id, alpha.id, { userId: admin.id, displayName: '教务', roles: ['org_admin'] });
    const invite = await invites.createMember(admin.id, alpha.id, { username: 'pending_student', displayName: '学生', roles: ['student'] });
    await tenants.setMemberRoles(owner.id, alpha.id, member.id, ['teacher']);
    await assert.rejects(invites.preview(invite.token), statusCode('TENANT_FORBIDDEN'));
    await invites.revoke(owner.id, invite.id, alpha.id);
    const suspended = await invites.createMember(owner.id, alpha.id, { username: 'pending_other', displayName: '学生', roles: ['student'] });
    await tenants.setTenantState(platform.id, alpha.id, { status: 'suspended', serviceUntil: null });
    await assert.rejects(invites.preview(suspended.token), statusCode('TENANT_FORBIDDEN'));
    await invites.revoke(owner.id, suspended.id, alpha.id);
    await tenants.setTenantState(platform.id, alpha.id, { status: 'active', serviceUntil: null });
  });
  await t.test('平台开通邀请在接受时原子建立机构和负责人，重放不能创建第二个机构', async () => {
    const user = await f.account('new_institution_owner');
    const invitation = await invites.createOwner(platform.id, { username: user.username, displayName: '负责人', tenant: { slug: 'new-institution', name: '新机构', status: 'trial', serviceUntil: new Date(Date.now() + 7 * 86400_000).toISOString() } });
    assert.ok(!(await tenants.listTenants(platform.id)).some(x => x.slug === 'new-institution'));
    const result = await invites.accept(user.id, user.authId, invitation.token);
    assert.deepEqual((await tenants.getAccess(user.id, result.tenantId)).membership.roles, ['org_owner']);
    await assert.rejects(invites.accept(user.id, user.authId, invitation.token), statusCode('INVITATION_UNAVAILABLE'));
    assert.ok((await invites.list(platform.id)).some(x => x.id === invitation.id && x.status === 'accepted'));
  });
  await t.test('邀请提交中的审计失败回滚成员和兑换状态', async () => {
    const user = await f.account('rollback_member');
    const invite = await invites.createMember(owner.id, alpha.id, { username: user.username, displayName: '测试回滚', roles: ['teacher'] });
    await db.query(`CREATE FUNCTION speaking.reject_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'invitation.accepted' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_acceptance_failure BEFORE INSERT ON speaking.audit_events FOR EACH ROW EXECUTE FUNCTION speaking.reject_acceptance();`);
    try { await assert.rejects(invites.accept(user.id, user.authId, invite.token)); }
    finally { await db.query('DROP TRIGGER test_acceptance_failure ON speaking.audit_events; DROP FUNCTION speaking.reject_acceptance();'); }
    assert.equal((await invites.preview(invite.token)).status, 'pending');
    await assert.rejects(tenants.getAccess(user.id, alpha.id), statusCode('TENANT_NOT_FOUND'));
  });
  // The HTTP tests exercise the actual legacy handler too, without cloud keys.
  const owners = new WeakMap();
  const lab = createApp({ store: createStore(), config: loadConfig({}), expectedOrigin: f.baseURL, resolveOwner: req => owners.get(req) });
  const server = createWorkspaceApp({ database: db, auth, baseURL: f.baseURL, secret: f.secret, legacy: (req, res, login) => {
    owners.set(req, createHmac('sha256', f.secret).update(login.actorId).digest('hex')); lab.emit('request', req, res);
  } });
  await new Promise(resolve => server.listen(Number(new URL(f.baseURL).port), '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); lab.emit('close'); });
  async function request(path, { login, method = 'GET', body, origin = f.baseURL, csrf, tenantId, headers = {} } = {}) {
    const res = await fetch(`${f.baseURL}${path}`, { method, redirect: 'manual', headers: { ...(login ? { Cookie: login.cookie } : {}), ...(method !== 'GET' ? { Origin: origin, 'Content-Type': 'application/json' } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, data, text };
  }
  const pLogin = await f.signIn(platform); const oLogin = await f.signIn(owner); const tLogin = await f.signIn(teacher); const sLogin = await f.signIn(student);
  const context = async login => (await request('/api/workspace/context', { login })).data;
  async function select(login, tenantId) { const c = await context(login); return request('/api/workspace/switch', { login, method: 'POST', body: { tenantId }, csrf: c.csrf }); }
  await t.test('匿名、旧浏览器 Cookie、伪造身份头和原生认证路径都不能获取保护数据', async () => {
    assert.equal((await request('/admin')).headers.get('location'), '/login');
    for (const path of ['/api/platform/tenants', '/api/config', '/api/sessions/11111111-1111-4111-8111-111111111111', '/api/workspace/context']) {
      assert.equal((await request(path, { headers: { Cookie: 'speaking_owner=123.fake', 'X-User-Id': platform.id, 'X-Role': 'platform_admin' } })).status, 401);
    }
    assert.equal((await request('/api/auth/sign-up/email', { method: 'POST', body: {} })).status, 401);
  });
  await t.test('登录响应不泄露 token、内部邮箱和用户 ID；来源检查先于认证', async () => {
    const result = await request('/api/account/login', { method: 'POST', body: { username: owner.username, password: testPassword } });
    assert.equal(result.status, 200); assert.deepEqual(result.data, { ok: true }); assert.ok(result.headers.getSetCookie().length);
    assert.equal((await request('/api/account/login', { method: 'POST', origin: 'https://evil.invalid', body: { username: owner.username, password: testPassword } })).status, 403);
  });
  await t.test('教师学生看不到平台页、旧实验资源或接口；平台不能冒充机构成员', async () => {
    for (const login of [tLogin, sLogin]) {
      await select(login, alpha.id);
      for (const path of ['/admin', '/admin/lab', '/manage', '/app.js', '/api/config', '/api/platform/tenants']) assert.equal((await request(path, { login })).status, 403, path);
      const c = await context(login); assert.ok(!/supplier|cost|models|token|password|auth_subject/iu.test(JSON.stringify(Object.fromEntries(Object.entries(c).filter(([key])=>key!=='mustChangePassword')))));
    }
    assert.equal((await request('/org', { login: tLogin })).status, 403);
    assert.equal((await request('/teach', { login: sLogin })).status, 403);
    assert.equal((await request('/learn', { login: tLogin })).status, 403);
    assert.equal((await request('/teach', { login: tLogin })).status, 200);
    assert.equal((await request('/learn', { login: sLogin })).status, 200);
    assert.equal((await select(pLogin, alpha.id)).status, 404);
    assert.equal((await request('/api/config', { login: pLogin })).status, 200);
  });
  await t.test('机构切换绑定服务端会话；旧标签页、缺失 CSRF 和跨机构标识拒绝', async () => {
    await tenants.addMember(other.id, beta.id, { userId: owner.id, displayName: '兼职老师', roles: ['teacher'] });
    await select(oLogin, alpha.id); const c = await context(oLogin);
    assert.equal((await request(`/api/org/${alpha.id}/members`, { login: oLogin, tenantId: alpha.id })).status, 200);
    assert.equal((await request('/api/workspace/switch', { login: oLogin, method: 'POST', body: { tenantId: beta.id } })).status, 403);
    await select(oLogin, beta.id);
    assert.equal((await request(`/api/org/${alpha.id}/invitations`, { login: oLogin, method: 'POST', csrf: c.csrf, tenantId: alpha.id, body: { username: 'stale_tab', displayName: '过期页面', roles: ['teacher'] } })).status, 409);
    assert.equal((await request(`/api/org/${beta.id}/members`, { login: oLogin, tenantId: beta.id })).status, 403);
    assert.equal((await request(`/api/org/${alpha.id}/members`, { login: oLogin, tenantId: beta.id })).status, 409);
    await select(oLogin, alpha.id);
  });
  await t.test('已有登录会话在成员/账户停用后立即丧失权限', async () => {
    const c = await context(tLogin);
    await tenants.setMemberStatus(owner.id, alpha.id, f.teacherMember.id, 'suspended');
    assert.equal((await request('/teach', { login: tLogin })).status, 404);
    await tenants.setMemberStatus(owner.id, alpha.id, f.teacherMember.id, 'active');
    await db.query("UPDATE speaking.accounts SET status = 'disabled' WHERE id = $1", [teacher.id]);
    assert.equal((await request('/api/workspace/context', { login: tLogin })).status, 403);
    const rejectedLogin = await request('/api/account/login', { method: 'POST', body: { username: teacher.username, password: testPassword } });
    assert.equal(rejectedLogin.status, 400); assert.equal(rejectedLogin.headers.getSetCookie().length, 0);
    assert.equal((await request('/api/account/logout', { login: tLogin, method: 'POST', csrf: c.csrf, body: {} })).status, 200);
    assert.equal(await auth.session(tLogin.headers), null);
    await db.query("UPDATE speaking.accounts SET status = 'active' WHERE id = $1", [teacher.id]);
  });
  await t.test('邀请注册不能覆盖账号密码；真正新账号可完整加入；邀请角色由服务端决定', async () => {
    const invite = await invites.createMember(owner.id, alpha.id, { username: 'http_new_student', displayName: '新学生', roles: ['student'] });
    const registered = await request('/api/invitations/register', { method: 'POST', body: { token: invite.token, password: testPassword, roles: ['org_owner'] } });
    assert.equal(registered.status, 200); assert.deepEqual(registered.data, { ok: true });
    assert.equal((await request('/api/invitations/register', { method: 'POST', body: { token: invite.token, password: 'overwrite-password-123' } })).status, 409);
    const login = await f.signIn({ username: 'http_new_student' }); const c = await context(login);
    const accepted = await request('/api/invitations/accept', { login, method: 'POST', csrf: c.csrf, body: { token: invite.token, role: 'org_owner' } });
    assert.equal(accepted.status, 200);
    const after = await context(login); assert.deepEqual(after.memberships[0].membership.roles, ['student']); assert.equal(after.selectedTenantId, alpha.id);
  });
  await t.test('修改密码需要原密码，并撤销其他会话；HTTP 退出后重放失败', async () => {
    const user = await f.account('password_user'); const first = await f.signIn(user); const second = await f.signIn(user);
    const c = await context(first);
    assert.equal((await request('/api/account/password', { login: first, method: 'POST', csrf: c.csrf, body: { currentPassword: 'bad-password-123', newPassword: 'changed-password-123' } })).status, 400);
    assert.equal((await request('/api/account/password', { login: first, method: 'POST', csrf: c.csrf, body: { currentPassword: testPassword, newPassword: 'changed-password-123' } })).status, 200);
    assert.equal(await auth.session(second.headers), null);
    const before = await context(sLogin);
    assert.equal((await request('/api/account/logout', { login: sLogin, method: 'POST', csrf: before.csrf, body: {} })).status, 200);
    assert.equal((await request('/api/workspace/context', { login: sLogin })).status, 401);
  });
  await t.test('部署恢复令牌一次性使用，重置后撤销原会话', async () => {
    const user = await f.account('recovery_user'); const login = await f.signIn(user);
    await auth.dispatch('/request-password-reset', { email: `${user.username}@accounts.speaking.invalid` });
    const token = f.resetToken(); assert.ok(token);
    assert.equal((await auth.dispatch('/reset-password', { token, newPassword: 'recovered-password-123' })).status, 200);
    assert.equal(await auth.session(login.headers), null);
    assert.equal((await auth.dispatch('/reset-password', { token, newPassword: testPassword })).status, 400);
  });
  await t.test('限流基于可信 socket 地址，伪造转发 IP 不能绕过', async () => {
    let result;
    for (let i = 0; i < 10; i++) result = await request('/api/account/login', { method: 'POST', body: { username: 'missing', password: 'wrong-password-123' }, headers: { 'X-Forwarded-For': `10.0.0.${i}`, 'X-Real-IP': `10.0.0.${i}` } });
    assert.equal(result.status, 429);
  });
  await t.test('共享课堂网络中的不同账号不会共用单账号八次限制', async () => {
    for (let i = 0; i < 10; i++) {
      const user = [platform, owner, other, teacher, student][i % 5];
      const result = await request('/api/account/login', { method: 'POST', body: { username: user.username, password: testPassword } });
      assert.equal(result.status, 200);
    }
  });
  await t.test('无数据库配置时关闭旧入口，只提供配置状态与登录页', async () => {
    // Validate its request handler with a separate port and its own origin.
    const reserve = (await import('node:http')).createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
    const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
    const unconfigured = createWorkspaceApp({ baseURL: `http://127.0.0.1:${port}` });
    await new Promise(resolve => unconfigured.listen(port, '127.0.0.1', resolve));
    try {
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/config`)).status, 503);
      assert.equal((await fetch(`http://127.0.0.1:${port}/login`)).status, 200);
    } finally { unconfigured.closeAllConnections(); await new Promise(resolve => unconfigured.close(resolve)); }
  });
});
