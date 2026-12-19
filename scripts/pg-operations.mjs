import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { requireValue } from '../server/errors.mjs';

export function postgresTarget(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('invalid database target'); }
  requireValue(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname && url.pathname.length > 1 && !url.hash,
    'INVALID_DATABASE_TARGET', '请配置有效的 PostgreSQL 数据库地址。');
  const allowed = new Map([['sslmode', 'PGSSLMODE'], ['sslrootcert', 'PGSSLROOTCERT'], ['sslcert', 'PGSSLCERT'], ['sslkey', 'PGSSLKEY']]);
  requireValue([...url.searchParams.keys()].every(key => allowed.has(key)), 'UNSUPPORTED_DATABASE_OPTIONS', '备份工具不支持该数据库连接选项。');
  const database = decodeURIComponent(url.pathname.slice(1));
  requireValue(/^[a-zA-Z0-9_-]+$/u.test(database), 'INVALID_DATABASE_TARGET', '数据库名称包含不支持的字符。');
  const env = { PGHOST: url.hostname.replace(/^\[|\]$/gu, ''), PGPORT: url.port || '5432', PGDATABASE: database,
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGCONNECT_TIMEOUT: '5', PGAPPNAME: 'speaking-operations' };
  for (const [key, target] of allowed) if (url.searchParams.has(key)) env[target] = url.searchParams.get(key);
  return { database, env };
}

export function runTool(binary, args, { env = {}, timeout = 120000, output } = {}) {
  // Local portable installations need no machine-wide PATH changes. Only map
  // PostgreSQL backup tools; never redirect Node, ffmpeg or explicit paths.
  const binDirectory = env.SPEAKING_POSTGRES_BIN ?? process.env.SPEAKING_POSTGRES_BIN;
  if (binDirectory && ['pg_dump', 'pg_restore'].includes(binary)) {
    binary = join(resolve(binDirectory), process.platform === 'win32' ? `${binary}.exe` : binary);
  }
  const childEnv = { ...process.env };
  // An inherited libpq service/option must never redirect an explicit target.
  for (const key of Object.keys(childEnv)) if (key.startsWith('PG')) delete childEnv[key];
  return new Promise((resolveRun, reject) => {
    const child = spawn(binary, args, { env: { ...childEnv, ...env }, windowsHide: true, shell: false,
      stdio: ['ignore', output ? 'pipe' : 'ignore', 'ignore'] });
    let finished = false;
    const finish = error => { if (finished) return; finished = true; clearTimeout(timer); error ? reject(error) : resolveRun(); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('operation timeout')); }, timeout);
    child.stdout?.on('data', chunk => output?.(chunk));
    // Native messages may contain private connection details. Ignoring unused
    // pipes also prevents Windows background pg_ctl children holding them open.
    child.on('error', () => finish(new Error('tool unavailable')));
    child.on('close', code => finish(code === 0 ? null : new Error('tool failed')));
  });
}

export async function fileChecksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function backupDatabase(connectionString, file, { run = runTool, snapshot } = {}) {
  const target = postgresTarget(connectionString), path = resolve(file);
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, 'wx', 0o600); await handle.close();
  try {
    await run('pg_dump', ['--no-password', '--format=custom', ...(snapshot ? ['--snapshot='+snapshot] : []), '--file', path], { env: target.env });
    await run('pg_restore', ['--list', path]);
    return { file: path, sha256: await fileChecksum(path) };
  } catch (error) { await unlink(path).catch(() => {}); throw error; }
}

export async function assertEmptyRestoreTarget(database, targetUrl, sourceUrl) {
  const target = postgresTarget(targetUrl), source = postgresTarget(sourceUrl);
  requireValue(/^speaking_restore_[a-z0-9_]+$/u.test(target.database) && target.database !== source.database,
    'RESTORE_TARGET_REJECTED', '恢复演练须使用独立的 speaking_restore_ 开头的空数据库。');
  const row = (await database.query(`SELECT current_database() AS name,
    (SELECT count(*)::int FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%') AS schemas,
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public') AS objects`)).rows[0];
  requireValue(row.name === target.database && row.schemas === 0 && row.objects === 0,
    'RESTORE_TARGET_NOT_EMPTY', '目标数据库不是已确认的空演练库，拒绝恢复。');
  return target;
}
