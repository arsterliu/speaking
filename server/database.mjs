import pg from 'pg';
import { requireValue } from './errors.mjs';

// The application and migrations share this interface. Tests use PGlite's
// transaction/query/exec interface without substituting SQL or authorization.
export function createPostgresDatabase({ connectionString, max = 5, Pool = pg.Pool } = {}) {
  requireValue(typeof connectionString === 'string' && /^postgres(?:ql)?:\/\//u.test(connectionString),
    'DATABASE_NOT_CONFIGURED', '请配置 SPEAKING_DATABASE_URL，指向专用 PostgreSQL 数据库。', 503);
  const pool = new Pool({ connectionString, max, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 15000, application_name: 'speaking-tenants' });
  // Do not expose connection strings, server detail or credentials in logs.
  pool.on('error', () => process.stderr.write('机构数据库空闲连接异常，请检查数据库运行状态。\n'));
  const database = {
    pool,
    query: (sql, values) => pool.query(sql, values),
    async transaction(work) {
      const client = await pool.connect();
      let releaseError;
      try {
        await client.query('BEGIN');
        const result = await work({ resources: database.resources, query: (sql, values) => client.query(sql, values), exec: sql => client.query(sql) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); }
        catch (rollbackError) { releaseError = rollbackError; }
        throw error;
      } finally { client.release(releaseError); }
    },
    close: () => pool.end(),
  };
  return database;
}
