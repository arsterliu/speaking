import { PGlite } from '@electric-sql/pglite';
import { createPostgresDatabase } from '../../server/database.mjs';

// A single-connection pg interface used only by tests/QA. Both Better Auth's
// actual PostgreSQL adapter and our services execute SQL against the same engine.
// It serializes connections; this is not a substitute for multi-connection QA.
export function testPostgres({ dataDir } = {}) {
  const engine = new PGlite(dataDir);
  let tail = Promise.resolve();
  const pool = {
    on() {},
    async connect() {
      const previous = tail;
      let release;
      tail = new Promise(resolve => { release = resolve; });
      await previous;
      return {
        async query(input, values) {
          const sql = typeof input === 'string' ? input : input.text;
          const params = values ?? (typeof input === 'object' ? input.values : undefined);
          if (!params?.length && sql.includes(';')) {
            const result = await engine.exec(sql);
            return result.at(-1);
          }
          return engine.query(sql, params);
        },
        release,
      };
    },
    async query(sql, values) {
      const client = await pool.connect();
      try { return await client.query(sql, values); } finally { client.release(); }
    },
    async end() { await tail; if (!engine.closed) await engine.close(); },
  };
  class Pool { constructor() { return pool; } }
  return createPostgresDatabase({ connectionString: 'postgresql://local-test/speaking', Pool });
}
