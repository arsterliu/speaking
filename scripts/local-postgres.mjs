import { readFile, access } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { runTool } from './pg-operations.mjs';

// A persistent project-local installation. Never controls another PostgreSQL
// service, initializes a cluster, runs migrations or deletes data on startup.
const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, 'data/local-postgres');
const cluster = join(directory, 'cluster');
const binary = join(directory, 'runtime/bin', process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl');
let phase = '数据库操作';
try {
  const [command, ...extra] = process.argv.slice(2);
  if (!['start', 'stop', 'status', 'app'].includes(command) || extra.length) throw new Error('invalid command');
  const config = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'));
  if (config.kind !== 'speaking-local-postgres-v1' || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535
    || (await readFile(join(cluster, 'PG_VERSION'), 'utf8')).trim() !== '17') throw new Error('invalid local installation');
  await access(binary);
  process.chdir(root);
  // Validate the app target before starting any database or application process.
  if (command === 'app') {
    loadEnvFile(join(root, '.env.local'));
    const target = new URL(process.env.SPEAKING_DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(target.protocol) || target.hostname !== '127.0.0.1'
      || Number(target.port || 5432) !== config.port || target.pathname !== '/speaking_local') throw new Error('local target mismatch');
  }
  const running = await runTool(binary, ['-D', cluster, 'status']).then(() => true, () => false);
  if (command === 'stop') {
    if (running) await runTool(binary, ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    process.stdout.write('本机项目数据库已停止，数据保留在 data/local-postgres/cluster。\n');
  } else if (command === 'status') {
    process.stdout.write(`本机项目数据库：${running ? '运行中' : '已停止'}（127.0.0.1:${config.port}）。\n`);
  } else {
    if (!running) await runTool(binary, ['-D', cluster, '-l', join(directory, 'postgres.log'),
      '-o', `-h 127.0.0.1 -p ${config.port}`, '-w', 'start']);
    process.stdout.write(`本机项目数据库已就绪（127.0.0.1:${config.port}）。\n`);
    if (command === 'app') {
      phase = '应用启动';
      process.stdout.write('停止应用后数据库继续运行；需要时执行 npm run db:local:stop。\n');
      await import('../server/index.mjs');
    }
  }
} catch {
  process.stderr.write(`${phase}未完成。请检查 data/local-postgres 的安装配置、postgres.log、端口与 .env.local；不会初始化或删除已有数据库。\n`);
  process.exitCode = 1;
}
