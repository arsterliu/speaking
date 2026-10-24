import { createPostgresDatabase } from '../server/database.mjs';
import { backupDatabase, fileChecksum, runTool, assertEmptyRestoreTarget } from './pg-operations.mjs';
import { databaseReadiness } from '../server/runtime-operations.mjs';
import { resolve } from 'node:path';

let database;
try {
  const [command, file, confirmation, ...extra] = process.argv.slice(2);
  if (!file || extra.length) throw new Error('invalid arguments');
  if (command === 'backup' && !confirmation) {
    const result = await backupDatabase(process.env.SPEAKING_DATABASE_URL, file);
    process.stdout.write(`备份文件已生成并可读取。SHA256: ${result.sha256}\n尚未完成恢复演练。\n`);
  } else if (command === 'restore-drill' && confirmation === '--confirm-test-restore') {
    // No --clean, --create or implicit fallback to the application database.
    database = createPostgresDatabase({ connectionString: process.env.SPEAKING_RESTORE_DATABASE_URL });
    const target = await assertEmptyRestoreTarget(database, process.env.SPEAKING_RESTORE_DATABASE_URL, process.env.SPEAKING_DATABASE_URL);
    if (!process.env.SPEAKING_BACKUP_SHA256 || await fileChecksum(file) !== process.env.SPEAKING_BACKUP_SHA256) throw new Error('backup checksum mismatch');
    await runTool('pg_restore', ['--no-password', '--exit-on-error', '--single-transaction', '--no-owner', '--no-privileges', '--dbname', target.database, resolve(file)], { env: target.env });
    if (!await databaseReadiness(database)) throw new Error('restored schema mismatch');
    process.stdout.write('隔离数据库恢复成功，结构版本检查通过。尚须核对业务记录、补放最新删除记录和验证登录；不可直接切换为课堂数据库。\n');
  } else throw new Error('invalid arguments');
} catch (error) {
  process.stderr.write(`${error.status ? error.message : '备份或恢复未完成。请核对命令、客户端工具、文件校验值与专用数据库配置；不输出连接凭据。'}\n`);
  process.exitCode = 1;
} finally { if (database) await database.close(); }
