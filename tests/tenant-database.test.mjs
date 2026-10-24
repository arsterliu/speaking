import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresDatabase } from '../server/database.mjs';
import { migrateDatabase } from '../server/database-migrations.mjs';
import { createTenantService } from '../server/tenant-service.mjs';
import { tenantPermissions, tenantServiceAvailable } from '../server/tenant-access.mjs';

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'speaking-tenant-test-'));
  t.after(async () => {
    const absolute = resolve(directory);
    assert.ok(absolute.startsWith(`${resolve(tmpdir())}${sep}speaking-tenant-test-`));
    await rm(absolute, { recursive: true, force: true });
  });
  return directory;
}

test('迁移执行、重复运行、校验和与失败回滚', async t => {
  const directory = await temporaryDirectory(t);
  const database = new PGlite();
  t.after(() => database.close());
  const source = await readFile(new URL('../db/migrations/001_tenant_foundation.sql', import.meta.url), 'utf8');
  const first = join(directory, '001_tenant_foundation.sql');
  await writeFile(first, source);
  assert.deepEqual(await migrateDatabase(database, { directory }), { applied: ['001_tenant_foundation.sql'], version: 1 });
  await writeFile(first, source.replace(/\r?\n/gu, '\r\n'));
  assert.deepEqual(await migrateDatabase(database, { directory }), { applied: [], version: 1 });
  await writeFile(first, `${source}\nSELECT 1;\n`);
  await assert.rejects(migrateDatabase(database, { directory }), error => error.code === 'MIGRATION_CHANGED');
  await writeFile(first, source);
  await writeFile(join(directory, '002_failure.sql'), 'CREATE TABLE speaking.should_rollback (id integer); SELECT * FROM speaking.missing_table;');
  await assert.rejects(migrateDatabase(database, { directory }));
  assert.equal((await database.query("SELECT to_regclass('speaking.should_rollback') AS name")).rows[0].name, null);
  assert.equal((await database.query('SELECT version FROM speaking.schema_migrations')).rows.length, 1);
  await writeFile(join(directory, '002_failure.sql'), 'CREATE TABLE speaking.extension_example (id integer);');
  assert.deepEqual(await migrateDatabase(database, { directory }), { applied: ['002_failure.sql'], version: 2 });
  const isolated = await temporaryDirectory(t);
  await writeFile(join(isolated, '001_tenant_foundation.sql'), source);
  await assert.rejects(migrateDatabase(database, { directory: isolated }), error => error.code === 'MIGRATION_CHANGED');
  await writeFile(join(isolated, '003_gap.sql'), 'SELECT 1;');
  await assert.rejects(migrateDatabase(database, { directory: isolated }), error => error.code === 'MIGRATION_INVALID');
});

test('关系数据持久化后重新打开，机构/成员/审计保持完整且不重复初始化', async t => {
  let database;
  t.after(async () => { if (database && !database.closed) await database.close(); });
  const directory = await temporaryDirectory(t);
  const file = join(directory, 'database');
  database = new PGlite(file);
  t.diagnostic('开始在隔离临时目录初始化 PostgreSQL 测试数据');
  await migrateDatabase(database);
  let service = createTenantService(database);
  const issuer = 'https://identity.example.test';
  const platform = await service.bootstrapPlatformAdmin({ issuer, subject: 'operator' });
  const owner = await service.resolveVerifiedAccount({ issuer, subject: 'owner' });
  const organization = await service.createTenant(platform.id, { slug: 'persistent-org', name: '持久化测试机构', ownerUserId: owner.id,
    ownerDisplayName: '负责人', status: 'active', serviceUntil: null });
  await database.close();
  t.diagnostic('已正常关闭，重新打开相同测试数据目录');
  database = new PGlite(file);
  service = createTenantService(database);
  assert.deepEqual((await migrateDatabase(database)).applied, []);
  assert.equal((await service.getAccess(owner.id, organization.tenant.id)).membership.id, organization.owner.id);
  assert.equal((await service.listAudit(owner.id, organization.tenant.id)).length, 1);
  assert.equal((await service.resolveVerifiedAccount({ issuer, subject: 'owner' })).id, owner.id);
  // Even if a deployment operator has removed a platform role, the first-run
  // command must not become a path to bootstrap a different administrator.
  await database.query('DELETE FROM speaking.platform_roles WHERE user_id = $1', [platform.id]);
  await assert.rejects(service.bootstrapPlatformAdmin({ issuer, subject: 'new-operator' }), error => error.code === 'PLATFORM_ALREADY_INITIALIZED');
  await database.close();
});

test('并行服务请求维持唯一成员/唯一负责人（PGlite 单连接序列化，不代表多连接验收）', async t => {
  const database = new PGlite();
  t.after(() => database.close());
  await migrateDatabase(database);
  const service = createTenantService(database);
  const issuer = 'https://identity.example.test';
  const platform = await service.bootstrapPlatformAdmin({ issuer, subject: 'parallel-admin' });
  const owner = await service.resolveVerifiedAccount({ issuer, subject: 'parallel-owner' });
  const candidate = await service.resolveVerifiedAccount({ issuer, subject: 'parallel-teacher' });
  const { tenant } = await service.createTenant(platform.id, { slug: 'parallel-org', name: '并行测试', ownerUserId: owner.id,
    ownerDisplayName: '负责人', status: 'active', serviceUntil: null });
  const results = await Promise.allSettled([1, 2].map(() => service.addMember(owner.id, tenant.id,
    { userId: candidate.id, displayName: '教师', roles: ['teacher'] })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'RECORD_EXISTS');
  const memberId = results.find(result => result.status === 'fulfilled').value.id;
  const transfers = await Promise.allSettled([1, 2].map(() => service.transferOwnership(owner.id, tenant.id, memberId)));
  assert.equal(transfers.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(transfers.find(result => result.status === 'rejected').reason.code, 'TENANT_FORBIDDEN');
  assert.equal((await database.query("SELECT membership_id FROM speaking.membership_roles WHERE tenant_id = $1 AND role = 'org_owner'", [tenant.id])).rows.length, 1);
});

function recordingPool({ failCommit = false, failRollback = false, failConnect = false } = {}) {
  const events = [];
  class Pool {
    constructor(options) { this.options = options; }
    on() {}
    async connect() {
      if (failConnect) throw new Error('connect failed');
      events.push('connect');
      return {
        async query(sql) {
          events.push(sql);
          if (failCommit && sql === 'COMMIT') throw new Error('commit failed');
          if (failRollback && sql === 'ROLLBACK') throw new Error('rollback failed');
          return { rows: [{ value: 1 }] };
        },
        release(error) { events.push(error ? 'release-broken' : 'release'); },
      };
    }
    async end() { events.push('close'); }
  }
  return { Pool, events };
}

test('pg 事务使用同一连接，成功提交且仅释放一次', async () => {
  const { Pool, events } = recordingPool();
  const database = createPostgresDatabase({ connectionString: 'postgresql://localhost/speaking_test', Pool });
  assert.equal(await database.transaction(async tx => { await tx.query('operation'); await tx.exec('ddl'); return 7; }), 7);
  await database.close();
  assert.deepEqual(events, ['connect', 'BEGIN', 'operation', 'ddl', 'COMMIT', 'release', 'close']);
});

test('pg 操作/提交失败回滚，回滚失败丢弃连接，并保留原始错误', async () => {
  for (const failure of ['operation', 'commit', 'rollback']) {
    const { Pool, events } = recordingPool({ failCommit: failure === 'commit', failRollback: failure === 'rollback' });
    const database = createPostgresDatabase({ connectionString: 'postgresql://localhost/speaking_test', Pool });
    await assert.rejects(database.transaction(async () => {
      if (failure !== 'commit') throw new Error('original failure');
    }), failure === 'commit' ? /commit failed/u : /original failure/u);
    assert.equal(events.includes('ROLLBACK'), true);
    assert.equal(events.at(-1), failure === 'rollback' ? 'release-broken' : 'release');
    await database.close();
  }
  const { Pool, events } = recordingPool({ failConnect: true });
  const database = createPostgresDatabase({ connectionString: 'postgresql://localhost/speaking_test', Pool });
  await assert.rejects(database.transaction(() => {}), /connect failed/u);
  assert.deepEqual(events, []);
  await database.close();
});

test('缺少专用数据库配置即失败，CLI 不继承默认连接或回显凭据', () => {
  for (const value of [undefined, '', 'https://example.test/db']) {
    assert.throws(() => createPostgresDatabase({ connectionString: value }), error => error.code === 'DATABASE_NOT_CONFIGURED');
  }
  const result = spawnSync(process.execPath, ['scripts/database.mjs', 'migrate'], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, SPEAKING_DATABASE_URL: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SPEAKING_DATABASE_URL/u);
  assert.equal(result.stdout, '');
});

test('权限默认拒绝未知角色；到期时刻即不可用，非法期限不能绕过', () => {
  const now = Date.parse('2026-10-12T00:00:00Z');
  const active = { status: 'active', serviceUntil: null };
  assert.deepEqual(tenantPermissions(['platform_admin', '__proto__', 'constructor'], active, now), []);
  assert.equal(tenantPermissions(['org_admin'], active, now).includes('subscription.read'), false);
  assert.equal(tenantPermissions(['org_owner'], active, now).includes('subscription.read'), true);
  for (const tenant of [{ status: 'trial', serviceUntil: null }, { status: 'active', serviceUntil: 'invalid' },
    { status: 'active', serviceUntil: new Date(now).toISOString() }, { status: 'suspended', serviceUntil: null },
    { status: 'closed', serviceUntil: null }, { status: 'unknown', serviceUntil: null }]) {
    assert.equal(tenantServiceAvailable(tenant, now), false);
    assert.equal(tenantPermissions(['org_owner'], tenant, now).includes('members.write'), false);
  }
});
