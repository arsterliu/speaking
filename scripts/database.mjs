import { createPostgresDatabase } from '../server/database.mjs';
import { migrateDatabase } from '../server/database-migrations.mjs';

let database;
try {
  const [command, ...args] = process.argv.slice(2);
  if (command !== 'migrate') throw new Error('此命令仅执行迁移。请使用 npm run db:bootstrap -- 账号 初始化真实登录账号。');
  if (args.length) throw new Error('迁移命令不接受额外参数。');
  database = createPostgresDatabase({ connectionString: process.env.SPEAKING_DATABASE_URL });
  const result = await migrateDatabase(database);
  process.stdout.write(`数据库版本 ${result.version}；本次执行 ${result.applied.length} 个迁移。\n`);
} catch (error) {
  // Database errors may contain credentials, private values or SQL detail.
  process.stderr.write(`${error.status ? error.message : '数据库命令失败，请核对参数、数据库连接和已执行迁移；不输出连接凭据。'}\n`);
  process.exitCode = 1;
} finally { if (database) await database.close(); }
