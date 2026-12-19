import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as requestHttp } from 'node:http';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtimeConfig, requestIp, trustedProxies, databaseReadiness } from '../server/runtime-operations.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { postgresTarget, backupDatabase, assertEmptyRestoreTarget } from '../scripts/pg-operations.mjs';

test('I6 运行配置在真实课堂和部署环境要求数据库、密钥、期限与 HTTPS', () => {
  assert.equal(runtimeConfig({}).classroomEnabled, false);
  assert.equal(runtimeConfig({}).retentionDays, null);
  const ready = { SPEAKING_DATABASE_URL: 'postgresql://user:secret@localhost/speaking', SPEAKING_AUTH_SECRET: 'a'.repeat(32), SPEAKING_LEARNING_RETENTION_DAYS: '30' };
  for (const key of Object.keys(ready)) assert.throws(() => runtimeConfig({ ...ready, [key]: '', SPEAKING_CLASSROOM_ENABLED: 'true' }));
  for (const days of ['0', '-1', '366', '1.5', '1e2']) assert.throws(() => runtimeConfig({ ...ready, SPEAKING_LEARNING_RETENTION_DAYS: days }));
  assert.throws(() => runtimeConfig({ ...ready, NODE_ENV: 'production' }), { code: 'HTTPS_REQUIRED' });
  assert.equal(runtimeConfig({ ...ready, NODE_ENV: 'production', SPEAKING_APP_URL: 'https://school.example.test' }).production, true);
});

test('I6 只信任显式单跳代理，伪造 IP、转发链和 HTTPS 来源无效', () => {
  const req = (peer, forwarded) => ({ socket: { remoteAddress: peer }, headers: { 'x-real-ip': forwarded, 'x-forwarded-for': '192.0.2.250' } });
  assert.equal(requestIp(req('192.0.2.1', '192.0.2.2')), '192.0.2.1');
  const trusted = trustedProxies('127.0.0.1, ::1');
  assert.equal(requestIp(req('::ffff:127.0.0.1', '192.0.2.2'), trusted), '192.0.2.2');
  assert.equal(requestIp(req('127.0.0.1', '192.0.2.2, 192.0.2.3'), trusted), '127.0.0.1');
  assert.equal(requestIp(req('192.0.2.1', '192.0.2.2'), trusted), '192.0.2.1');
  assert.throws(() => trustedProxies('*')); assert.throws(() => trustedProxies('127.0.0.0/8'));
  assert.throws(() => runtimeConfig({ SPEAKING_APP_URL: 'http://192.0.2.1:4173' }));
});

test('I6 健康接口匿名但不泄露配置，数据库故障和旧迁移返回未就绪', async t => {
  assert.equal(await databaseReadiness({ query: async () => { throw new Error('password=secret'); } }), false);
  assert.equal(await databaseReadiness({ query: async () => ({ rows: [{ version: 5 }] }) }), false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:6}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:7}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:8}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:9}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:13}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:22}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:23}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:24}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:28}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:32}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:34}]})}),false);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:35}]})}),true);
  assert.equal(await databaseReadiness({query:async()=>({rows:[{version:10}]})}),false);
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port, url = `http://127.0.0.1:${port}`;
  await new Promise(resolve => reservation.close(resolve));
  const server = createWorkspaceApp({ baseURL: url });
  server.listen(port, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const ready = await fetch(`${url}/health/ready`);
  assert.equal(ready.status, 503); assert.deepEqual(await ready.json(), { ready: false });
  assert.equal(ready.headers.get('cache-control'), 'no-store');
  const live = await fetch(`${url}/health/live`);
  assert.deepEqual(await live.json(), { live: true });
  const device = await fetch(`${url}/device-check`);
  assert.equal(device.status, 200); assert.match(device.headers.get('permissions-policy'), /microphone=\(self\)/u);
  assert.match(device.headers.get('content-security-policy'), /connect-src 'none'/u);
  assert.match(await device.text(), /录音只留在当前页面/u);
  const login = await fetch(`${url}/login`);
  assert.match(login.headers.get('permissions-policy'), /microphone=\(\)/u); await login.arrayBuffer();
  // Authoring simulation shares the student recorder inside the workspace page.
  // Its document policy must permit self before getUserMedia can prompt.
  for(const path of ['/admin?view=authoring&course=sample','/org?view=authoring&draft=sample','/teach?view=authoring&job=sample','/admin?view=courses&draft=sample']) {
    const authoring=await fetch(`${url}${path}`,{redirect:'manual'});
    assert.equal(authoring.headers.get('permissions-policy'),'microphone=(self), camera=(), geolocation=()',path);
    await authoring.arrayBuffer();
  }
  for(const path of ['/admin','/admin?view=models','/org?view=members','/teach','/account','/api/platform/authoring-jobs']) {
    const management=await fetch(`${url}${path}`,{redirect:'manual'});
    assert.equal(management.headers.get('permissions-policy'),'microphone=(), camera=(), geolocation=()',path);
    await management.arrayBuffer();
  }
  const hostile = await new Promise((resolve, reject) => {
    const req = requestHttp(`${url}/health/live`, { headers: { host: 'attacker.invalid' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end();
  });
  assert.equal(hostile, 403);
});

test('I6 备份不覆盖文件，失败不留下伪成功备份，凭据不进入进程参数', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'speaking-backup-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.dump'), url = 'postgresql://backup:private%24pass@127.0.0.1/speaking?sslmode=require';
  const calls = [];
  const run = async (binary, args, options) => { calls.push({ binary, args, options }); if (binary === 'pg_dump') await writeFile(args.at(-1), 'synthetic-archive'); };
  const result = await backupDatabase(url, file, { run });
  assert.equal(result.sha256.length, 64); assert.equal(calls[0].options.env.PGPASSWORD, 'private$pass');
  assert.ok(!JSON.stringify(calls.map(call => call.args)).includes('private'));
  await assert.rejects(backupDatabase(url, file, { run })); assert.equal(await readFile(file, 'utf8'), 'synthetic-archive');
  const broken = join(dir, 'broken.dump');
  await assert.rejects(backupDatabase(url, broken, { run: async () => { throw new Error('failure'); } }));
  await assert.rejects(readFile(broken));
  assert.throws(() => postgresTarget(url + '&options=unsafe'));
});

test('I6 恢复只允许独立命名空库，拒绝原库、已有 schema 或对象', async () => {
  const source = 'postgresql://user:secret@localhost/speaking';
  const target = 'postgresql://user:secret@localhost/speaking_restore_test';
  const db = row => ({ query: async () => ({ rows: [row] }) });
  const empty = { name: 'speaking_restore_test', schemas: 0, objects: 0 };
  await assert.rejects(assertEmptyRestoreTarget(db(empty), source, source));
  await assert.rejects(assertEmptyRestoreTarget(db({ ...empty, schemas: 1 }), target, source));
  await assert.rejects(assertEmptyRestoreTarget(db({ ...empty, objects: 1 }), target, source));
  await assert.rejects(assertEmptyRestoreTarget(db({ ...empty, name: 'speaking' }), target, source));
  assert.equal((await assertEmptyRestoreTarget(db(empty), target, source)).database, 'speaking_restore_test');
});
