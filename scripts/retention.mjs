import { createPostgresDatabase } from '../server/database.mjs';
import { createLearningRetention, retentionDays } from '../server/learning-retention.mjs';
let database;
try {
  const [command = 'preview', ...extra] = process.argv.slice(2);
  if (!['preview', 'apply'].includes(command) || extra.length) throw new Error('invalid arguments');
  const days = retentionDays(process.env.SPEAKING_LEARNING_RETENTION_DAYS);
  database = createPostgresDatabase({ connectionString: process.env.SPEAKING_DATABASE_URL });
  const result = await createLearningRetention(database, { days }).sweep({ dryRun: command === 'preview' });
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`${error.status ? error.message : '留存清理未完成，请核对数据库、迁移与保存期限配置。'}\n`); process.exitCode = 1;
} finally { if (database) await database.close(); }
