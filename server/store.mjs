import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fault } from './errors.mjs';

export function createStore({ file, maxSessions = 200, ttlMs = 24 * 60 * 60 * 1000, now = Date.now, fsImpl = fs } = {}) {
  let records = new Map();

  function validateRecord(record) {
    if (!record || typeof record.id !== 'string' || typeof record.owner !== 'string' || !Number.isFinite(record.createdAt)) {
      throw fault('STORE_INVALID', '会话数据或创建时间不完整。', 500);
    }
  }

  function commit(next) {
    if (file) {
      const serialized = JSON.stringify({ version: 1, sessions: [...next.values()] });
      fsImpl.mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      let written = false;
      try {
        fsImpl.writeFileSync(temp, serialized, { mode: 0o600, flag: 'wx' });
        written = true;
        fsImpl.renameSync(temp, file);
      } catch (error) {
        if (written || error.code !== 'EEXIST') {
          try { fsImpl.rmSync(temp, { force: true }); }
          catch (cleanupError) {
            throw new AggregateError([error, cleanupError], '本地持久化失败，临时文件也未能清理，请检查文件权限。');
          }
        }
        throw error;
      }
    }
    records = next;
  }

  function withoutExpired() {
    const timestamp = now();
    return new Map([...records].filter(([, record]) => timestamp - record.createdAt < ttlMs));
  }

  function sweep() {
    const next = withoutExpired();
    const removed = records.size - next.size;
    if (removed) commit(next);
    return removed;
  }

  if (file) {
    let contents;
    try { contents = fsImpl.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (contents !== undefined) {
      let saved;
      try { saved = JSON.parse(contents); }
      catch { throw fault('STORE_INVALID', '本地数据格式不正确，请保留文件并检查。', 500); }
      if (saved?.version !== 1 || !Array.isArray(saved.sessions)) throw fault('STORE_INVALID', '本地数据格式不正确，请保留文件并检查。', 500);
      for (const record of saved.sessions) {
        validateRecord(record);
        records.set(record.id, record);
      }
      sweep();
    }
  }

  return {
    get(id) {
      sweep();
      const record = records.get(id);
      return record ? structuredClone(record) : undefined;
    },
    set(record) {
      validateRecord(record);
      const next = withoutExpired();
      if (!next.has(record.id) && next.size >= maxSessions) throw fault('STORE_LIMIT', '本地会话数量达到上限，请删除旧练习。', 429);
      next.set(record.id, structuredClone(record));
      commit(next);
    },
    delete(id) {
      const next = withoutExpired();
      if (next.delete(id) || next.size !== records.size) commit(next);
    },
    all() { sweep(); return [...records.values()].map(record => structuredClone(record)); },
    sweep,
  };
}
