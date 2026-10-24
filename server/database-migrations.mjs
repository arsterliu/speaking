import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { requireValue } from './errors.mjs';

const defaultDirectory = fileURLToPath(new URL('../db/migrations/', import.meta.url));

export async function migrateDatabase(database, { directory = defaultDirectory } = {}) {
  const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  requireValue(names.length > 0 && names.every(name => /^\d{3}_[a-z0-9_]+\.sql$/u.test(name)),
    'MIGRATION_INVALID', '迁移文件名必须包含三位顺序编号。', 500);
  const migrations = await Promise.all(names.map(async name => {
    const sql = (await readFile(join(directory, name), 'utf8')).replace(/\r\n/gu, '\n');
    return { name, version: Number(name.slice(0, 3)), sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
  requireValue(migrations.every((item, index) => item.version === index + 1),
    'MIGRATION_INVALID', '迁移编号必须从 001 连续递增，不能重复。', 500);
  return database.transaction(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(187031, 1)');
    await tx.exec(`CREATE SCHEMA IF NOT EXISTS speaking;
      CREATE TABLE IF NOT EXISTS speaking.schema_migrations (
        version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );`);
    const saved = (await tx.query('SELECT version, name, checksum FROM speaking.schema_migrations ORDER BY version')).rows;
    requireValue(saved.every((item, index) => item.version === index + 1 && migrations[index]?.name === item.name
      && migrations[index]?.checksum === item.checksum),
    'MIGRATION_CHANGED', '已执行的迁移缺失或内容发生变化，请保留数据库并核查迁移记录。', 500);
    const applied = [];
    for (const migration of migrations.slice(saved.length)) {
      await tx.exec(migration.sql);
      await tx.query('INSERT INTO speaking.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.name, migration.checksum]);
      applied.push(migration.name);
    }
    return { applied, version: migrations.at(-1).version };
  });
}
