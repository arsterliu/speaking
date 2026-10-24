import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrateDatabase } from '../server/database-migrations.mjs';
import { createTenantService } from '../server/tenant-service.mjs';

test('机构基础：真实 PostgreSQL SQL、角色边界与事务', async t => {
  const database = new PGlite();
  t.after(() => database.close());
  await migrateDatabase(database);
  let timestamp = Date.parse('2026-10-12T00:00:00Z');
  const service = createTenantService(database, { now: () => timestamp });
  const issuer = 'https://identity.example.test';
  const platform = await service.bootstrapPlatformAdmin({ issuer, subject: 'platform' });
  let sequence = 0;
  const account = subject => service.resolveVerifiedAccount({ issuer, subject });
  async function fixture() {
    const prefix = `case-${++sequence}`;
    const ownerA = await account(`${prefix}-owner-a`);
    const ownerB = await account(`${prefix}-owner-b`);
    const teacher = await account(`${prefix}-teacher`);
    const admin = await account(`${prefix}-admin`);
    const student = await account(`${prefix}-student`);
    const outsider = await account(`${prefix}-outsider`);
    const create = (suffix, owner) => service.createTenant(platform.id, { slug: `${prefix}-${suffix}`, name: `${suffix}机构`,
      ownerUserId: owner.id, ownerDisplayName: '机构负责人', status: 'active', serviceUntil: null });
    const a = await create('alpha', ownerA);
    const b = await create('beta', ownerB);
    const teacherA = await service.addMember(ownerA.id, a.tenant.id, { userId: teacher.id, displayName: '甲机构教师', roles: ['teacher'] });
    const teacherB = await service.addMember(ownerB.id, b.tenant.id, { userId: teacher.id, displayName: '乙机构教务', roles: ['org_admin'] });
    const adminA = await service.addMember(ownerA.id, a.tenant.id, { userId: admin.id, displayName: '教务', roles: ['org_admin'] });
    const studentA = await service.addMember(admin.id, a.tenant.id, { userId: student.id, displayName: '学生昵称', roles: ['student'] });
    return { ownerA, ownerB, teacher, admin, student, outsider, a, b, teacherA, teacherB, adminA, studentA };
  }
  const rejects = (promise, code) => assert.rejects(promise, error => error.code === code);

  await t.test('管理员初始化仅一次，失败不新建账户或授予角色', async () => {
    await rejects(service.bootstrapPlatformAdmin({ issuer, subject: 'second-platform' }), 'PLATFORM_ALREADY_INITIALIZED');
    assert.equal((await database.query('SELECT * FROM speaking.platform_roles')).rows.length, 1);
    assert.equal((await database.query('SELECT id FROM speaking.accounts WHERE auth_subject = $1', ['second-platform'])).rows.length, 0);
  });

  await t.test('同一认证身份幂等映射，不同 issuer/大小写 subject 不自动合并', async () => {
    const first = await account('same-subject');
    assert.equal((await account('same-subject')).id, first.id);
    assert.notEqual((await account('Same-subject')).id, first.id);
    assert.notEqual((await service.resolveVerifiedAccount({ issuer: 'https://other.example.test', subject: 'same-subject' })).id, first.id);
    await rejects(service.resolveVerifiedAccount({ issuer, subject: ' same-subject ' }), 'INVALID_IDENTITY');
    await rejects(service.resolveVerifiedAccount({ issuer: 'http://identity.example.test', subject: 'same-subject' }), 'INVALID_IDENTITY');
    await rejects(service.resolveVerifiedAccount({ issuer, subject: 'same-subject', role: 'platform_admin' }), 'INVALID_INPUT');
  });

  await t.test('同一人在两机构不同角色，机构资料及权限分别计算', async () => {
    const f = await fixture();
    const mine = await service.listMyMemberships(f.teacher.id);
    assert.equal(mine.length, 2);
    const a = mine.find(item => item.tenant.id === f.a.tenant.id);
    const b = mine.find(item => item.tenant.id === f.b.tenant.id);
    assert.deepEqual(a.membership.roles, ['teacher']);
    assert.deepEqual(b.membership.roles, ['org_admin']);
    assert.equal(a.membership.displayName, '甲机构教师');
    assert.equal(b.membership.displayName, '乙机构教务');
    assert.equal(a.permissions.includes('members.read'), false);
    assert.equal(b.permissions.includes('members.read'), true);
    assert.equal(JSON.stringify(mine).includes('auth_subject'), false);
    assert.equal(JSON.stringify(mine).includes('auth_issuer'), false);
    assert.equal(JSON.stringify(mine).includes(f.teacher.id), false);
  });

  await t.test('只有平台管理员可以开通或停用机构，平台角色不自动进入机构明细', async () => {
    const f = await fixture();
    await rejects(service.listTenants(f.ownerA.id), 'PLATFORM_FORBIDDEN');
    await rejects(service.createTenant(f.ownerA.id, {}), 'PLATFORM_FORBIDDEN');
    await rejects(service.setTenantState(f.ownerA.id, f.a.tenant.id, { status: 'suspended', serviceUntil: null }), 'PLATFORM_FORBIDDEN');
    await rejects(service.listMembers(platform.id, f.a.tenant.id), 'TENANT_NOT_FOUND');
    assert.equal((await service.listTenants(platform.id)).some(item => item.id === f.a.tenant.id), true);
    assert.equal((await service.listMyMemberships(platform.id)).length, 0);
  });

  await t.test('跨机构猜测成员 ID、机构 ID 或审计接口均无法读取/修改', async () => {
    const f = await fixture();
    await rejects(service.getAccess(f.ownerA.id, f.b.tenant.id), 'TENANT_NOT_FOUND');
    await rejects(service.getAccess(f.ownerA.id, randomUUID()), 'TENANT_NOT_FOUND');
    await rejects(service.listAudit(f.ownerA.id, f.b.tenant.id), 'TENANT_NOT_FOUND');
    await rejects(service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.teacherB.id, ['teacher']), 'MEMBER_NOT_FOUND');
    await rejects(service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.teacherB.id, 'removed'), 'MEMBER_NOT_FOUND');
    const members = await service.listMembers(f.ownerA.id, f.a.tenant.id);
    assert.equal(members.some(item => item.id === f.teacherB.id), false);
    assert.equal(members.every(item => item.tenantId === f.a.tenant.id), true);
  });

  await t.test('教师、学生没有机构全量名单、审计、管理、成本或泛化教学数据权限', async () => {
    const f = await fixture();
    for (const user of [f.teacher, f.student]) {
      assert.deepEqual((await service.getAccess(user.id, f.a.tenant.id)).permissions, ['org.read']);
      await rejects(service.listMembers(user.id, f.a.tenant.id), 'TENANT_FORBIDDEN');
      await rejects(service.listAudit(user.id, f.a.tenant.id), 'TENANT_FORBIDDEN');
      await rejects(service.addMember(user.id, f.a.tenant.id, { userId: f.outsider.id, displayName: '新成员', roles: ['student'] }), 'TENANT_FORBIDDEN');
    }
  });

  await t.test('教务不能提权、任命管理员、修改其他管理员或转交负责人', async () => {
    const f = await fixture();
    await rejects(service.setMemberRoles(f.admin.id, f.a.tenant.id, f.teacherA.id, ['org_admin']), 'TENANT_FORBIDDEN');
    await rejects(service.setMemberRoles(f.admin.id, f.a.tenant.id, f.adminA.id, ['teacher']), 'TENANT_FORBIDDEN');
    await rejects(service.addMember(f.admin.id, f.a.tenant.id, { userId: f.outsider.id, displayName: '新教务', roles: ['org_admin'] }), 'TENANT_FORBIDDEN');
    await rejects(service.setMemberStatus(f.admin.id, f.a.tenant.id, f.adminA.id, 'removed'), 'TENANT_FORBIDDEN');
    await rejects(service.transferOwnership(f.admin.id, f.a.tenant.id, f.teacherA.id), 'TENANT_FORBIDDEN');
    const changed = await service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.teacherA.id, ['org_admin', 'teacher']);
    assert.deepEqual(changed.roles, ['org_admin', 'teacher']);
  });

  await t.test('学生角色不能混入管理身份，未知角色和客户端附加字段被拒', async () => {
    const f = await fixture();
    for (const roles of [['student', 'teacher'], ['student', 'org_admin'], ['platform_admin'], ['org_owner'], ['__proto__'], [], ['teacher', 'teacher']]) {
      await rejects(service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.studentA.id, roles), 'INVALID_ROLES');
    }
    await rejects(service.addMember(f.ownerA.id, f.a.tenant.id, { userId: f.outsider.id, displayName: '成员', roles: ['teacher'], tenantId: f.b.tenant.id }), 'INVALID_INPUT');
    assert.deepEqual((await service.getAccess(f.student.id, f.a.tenant.id)).membership.roles, ['student']);
  });

  await t.test('撤销或停用立即影响下一次访问，不使用旧角色快照，不影响另一机构', async () => {
    const f = await fixture();
    await service.getAccess(f.teacher.id, f.a.tenant.id);
    await service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.teacherA.id, 'removed');
    await rejects(service.getAccess(f.teacher.id, f.a.tenant.id), 'TENANT_NOT_FOUND');
    const remaining = await service.listMyMemberships(f.teacher.id);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].tenant.id, f.b.tenant.id);
    assert.equal((await service.listMembers(f.teacher.id, f.b.tenant.id)).length, 2);
    await service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.teacherA.id, 'active');
    assert.equal((await service.listMyMemberships(f.teacher.id)).length, 2);
    await service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.adminA.id, ['teacher']);
    await rejects(service.listMembers(f.admin.id, f.a.tenant.id), 'TENANT_FORBIDDEN');
  });

  await t.test('账户停用不因再次身份映射而复活，并拒绝所有机构访问', async () => {
    const f = await fixture();
    await database.query("UPDATE speaking.accounts SET status = 'disabled' WHERE id = $1", [f.teacher.id]);
    await rejects(service.getAccess(f.teacher.id, f.b.tenant.id), 'ACCOUNT_UNAVAILABLE');
    await rejects(service.listMyMemberships(f.teacher.id), 'ACCOUNT_UNAVAILABLE');
    await rejects(account(`case-${sequence}-teacher`), 'ACCOUNT_UNAVAILABLE');
  });

  await t.test('暂停/到期阻止扩展服务与新增成员，保留管理读取和撤销权限', async () => {
    const f = await fixture();
    await service.setTenantState(platform.id, f.a.tenant.id, { status: 'suspended', serviceUntil: null });
    assert.equal((await service.getAccess(f.ownerA.id, f.a.tenant.id)).serviceAvailable, false);
    assert.equal((await service.listMembers(f.ownerA.id, f.a.tenant.id)).length, 4);
    await rejects(service.addMember(f.ownerA.id, f.a.tenant.id, { userId: f.outsider.id, displayName: '新生', roles: ['student'] }), 'TENANT_FORBIDDEN');
    await service.setMemberStatus(f.admin.id, f.a.tenant.id, f.teacherA.id, 'suspended');
    await rejects(service.getAccess(f.teacher.id, f.a.tenant.id), 'TENANT_NOT_FOUND');
    await rejects(service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.teacherA.id, 'active'), 'TENANT_FORBIDDEN');
    await rejects(service.setMemberStatus(f.admin.id, f.a.tenant.id, f.adminA.id, 'removed'), 'TENANT_FORBIDDEN');
    await rejects(service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.a.owner.id, 'removed'), 'OWNER_PROTECTED');
    await service.setTenantState(platform.id, f.a.tenant.id, { status: 'trial', serviceUntil: new Date(timestamp + 1000).toISOString() });
    assert.equal((await service.getAccess(f.ownerA.id, f.a.tenant.id)).serviceAvailable, true);
    timestamp += 1000;
    assert.equal((await service.getAccess(f.ownerA.id, f.a.tenant.id)).serviceAvailable, false);
    await rejects(service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.studentA.id, ['teacher']), 'TENANT_FORBIDDEN');
    assert.equal((await service.getAccess(f.ownerB.id, f.b.tenant.id)).serviceAvailable, true);
  });

  await t.test('试用必须有期限，关闭不直接删除数据或允许普通状态恢复', async () => {
    const f = await fixture();
    await rejects(service.setTenantState(platform.id, f.a.tenant.id, { status: 'trial', serviceUntil: null }), 'INVALID_SERVICE_PERIOD');
    await rejects(service.setTenantState(platform.id, f.a.tenant.id, { status: 'active', serviceUntil: '2026-11-01' }), 'INVALID_SERVICE_PERIOD');
    await service.setTenantState(platform.id, f.a.tenant.id, { status: 'closed', serviceUntil: null });
    await rejects(service.setTenantState(platform.id, f.a.tenant.id, { status: 'active', serviceUntil: null }), 'TENANT_CLOSED');
    assert.equal((await service.listMembers(f.ownerA.id, f.a.tenant.id)).length, 4);
    assert.equal((await service.getAccess(f.ownerA.id, f.a.tenant.id)).serviceAvailable, false);
  });

  await t.test('负责人可以兼任教师，但不能直接移除唯一负责人或停用负责人', async () => {
    const f = await fixture();
    await service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.a.owner.id, ['org_owner', 'teacher']);
    assert.deepEqual((await service.getAccess(f.ownerA.id, f.a.tenant.id)).membership.roles, ['org_owner', 'teacher']);
    await rejects(service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.a.owner.id, ['teacher']), 'OWNER_PROTECTED');
    await rejects(service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.a.owner.id, 'removed'), 'OWNER_PROTECTED');
    await rejects(service.setMemberRoles(f.admin.id, f.a.tenant.id, f.a.owner.id, ['org_owner', 'teacher']), 'TENANT_FORBIDDEN');
  });

  await t.test('负责人原子转交给本机构有效职员，旧负责人降为教务且保留兼任角色', async () => {
    const f = await fixture();
    await rejects(service.transferOwnership(f.ownerA.id, f.a.tenant.id, f.studentA.id), 'INVALID_NEW_OWNER');
    await rejects(service.transferOwnership(f.ownerA.id, f.a.tenant.id, f.teacherB.id), 'MEMBER_NOT_FOUND');
    await service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.teacherA.id, 'suspended');
    await rejects(service.transferOwnership(f.ownerA.id, f.a.tenant.id, f.teacherA.id), 'INVALID_NEW_OWNER');
    await service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.teacherA.id, 'active');
    await service.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.a.owner.id, ['org_owner', 'teacher']);
    const newOwner = await service.transferOwnership(f.ownerA.id, f.a.tenant.id, f.teacherA.id);
    assert.deepEqual(newOwner.roles, ['org_owner', 'teacher']);
    assert.deepEqual((await service.getAccess(f.ownerA.id, f.a.tenant.id)).membership.roles, ['org_admin', 'teacher']);
    await rejects(service.transferOwnership(f.ownerA.id, f.a.tenant.id, f.adminA.id), 'TENANT_FORBIDDEN');
    const owners = await database.query("SELECT membership_id FROM speaking.membership_roles WHERE tenant_id = $1 AND role = 'org_owner'", [f.a.tenant.id]);
    assert.deepEqual(owners.rows.map(row => row.membership_id), [f.teacherA.id]);
  });

  await t.test('重复机构/成员和错误负责人不能留下孤立机构或半条审计记录', async () => {
    const f = await fixture();
    const before = (await service.listAudit(f.ownerA.id, f.a.tenant.id)).length;
    await rejects(service.addMember(f.ownerA.id, f.a.tenant.id, { userId: f.teacher.id, displayName: '重复', roles: ['teacher'] }), 'RECORD_EXISTS');
    assert.equal((await service.listAudit(f.ownerA.id, f.a.tenant.id)).length, before);
    const tenantsBefore = (await service.listTenants(platform.id)).length;
    const input = { slug: 'invalid-owner-case', name: '机构', ownerUserId: randomUUID(), ownerDisplayName: '负责人', status: 'active', serviceUntil: null };
    await rejects(service.createTenant(platform.id, input), 'ACCOUNT_UNAVAILABLE');
    assert.equal((await service.listTenants(platform.id)).length, tenantsBefore);
    await rejects(service.createTenant(platform.id, { ...input, slug: f.a.tenant.slug, ownerUserId: f.ownerA.id }), 'RECORD_EXISTS');
  });

  await t.test('审计失败回滚业务写入与负责人转交，不能只改数据未留审计', async () => {
    const f = await fixture();
    const failing = createTenantService({ transaction: work => database.transaction(tx => work({
      query: (sql, values) => {
        if (sql.includes('INSERT INTO speaking.audit_events')) throw new Error('injected audit failure');
        return tx.query(sql, values);
      },
    })) }, { now: () => timestamp });
    await assert.rejects(failing.setMemberRoles(f.ownerA.id, f.a.tenant.id, f.teacherA.id, ['org_admin']), /injected audit failure/u);
    assert.deepEqual((await service.getAccess(f.teacher.id, f.a.tenant.id)).membership.roles, ['teacher']);
    await assert.rejects(failing.transferOwnership(f.ownerA.id, f.a.tenant.id, f.teacherA.id), /injected audit failure/u);
    assert.deepEqual((await service.getAccess(f.ownerA.id, f.a.tenant.id)).membership.roles, ['org_owner']);
    assert.deepEqual((await service.getAccess(f.teacher.id, f.a.tenant.id)).membership.roles, ['teacher']);
  });

  await t.test('数据库自身拒绝角色表跨机构关联、第二负责人、未知角色和重复身份', async () => {
    const f = await fixture();
    await assert.rejects(database.query('INSERT INTO speaking.membership_roles VALUES ($1, $2, $3)', [f.a.tenant.id, f.teacherB.id, 'teacher']), error => error.code === '23503');
    await assert.rejects(database.query('INSERT INTO speaking.membership_roles VALUES ($1, $2, $3)', [f.a.tenant.id, f.teacherA.id, 'org_owner']), error => error.code === '23505');
    await assert.rejects(database.query('INSERT INTO speaking.membership_roles VALUES ($1, $2, $3)', [f.a.tenant.id, f.teacherA.id, 'platform_admin']), error => error.code === '23514');
    await assert.rejects(database.query('INSERT INTO speaking.accounts (id, auth_issuer, auth_subject) VALUES ($1, $2, $3)', [randomUUID(), issuer, 'platform']), error => error.code === '23505');
  });

  await t.test('审计只含机构内允许的变更元数据，不包含认证资料或姓名', async () => {
    const f = await fixture();
    await service.setMemberStatus(f.ownerA.id, f.a.tenant.id, f.studentA.id, 'suspended');
    const audit = await service.listAudit(f.ownerA.id, f.a.tenant.id);
    assert.equal(audit.some(event => event.action === 'membership.status_changed' && event.targetId === f.studentA.id), true);
    const serialized = JSON.stringify(audit);
    for (const privateValue of ['学生昵称', 'auth_subject', 'auth_issuer', f.ownerA.id, f.b.tenant.id, 'API_KEY']) assert.equal(serialized.includes(privateValue), false);
  });
});
