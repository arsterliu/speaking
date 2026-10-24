import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensurePrivateDirectory } from './evaluate.mjs';

export function validatePilotId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(value)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(value)) throw new Error('实验编号或样本编号无效。');
  return value;
}

export function createPilotStorage(root) {
  root = path.resolve(root);
  const base = path.join(root, 'artifacts/private/pronunciation-pilot');
  async function directory(id, create = false) {
    validatePilotId(id);
    const target = path.join(base, id);
    if (!create) {
      const information = await filesystem.lstat(target).catch(error => {
        if (error.code === 'ENOENT') throw new Error('实验不存在，可能已过期清理。');
        throw error;
      });
      if (information.isSymbolicLink() || !information.isDirectory()) throw new Error('实验路径不能包含链接或非目录。');
    }
    await ensurePrivateDirectory(target, root);
    return target;
  }
  async function checkedFile(id, name) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/u.test(name) || /[. ]$/u.test(name)) throw new Error('私有文件名无效。');
    const target = path.join(await directory(id), name);
    const information = await filesystem.lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (information && (information.isSymbolicLink() || !information.isFile())) throw new Error('私有文件不能是链接或目录。');
    return target;
  }
  async function write(id, name, bytes) {
    const target = await checkedFile(id, name);
    const temporary = await checkedFile(id, `tmp-${randomUUID()}`);
    await filesystem.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    try {
      await checkedFile(id, name);
      await filesystem.rename(temporary, target);
    } finally {
      await filesystem.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  async function lock(id, action) {
    const target = await directory(id);
    const filename = path.join(target, '.lock');
    const handle = await filesystem.open(filename, 'wx', 0o600).catch(error => {
      if (error.code === 'EEXIST') throw new Error('实验正在使用；不要并发评测或清理。异常退出后的锁须人工确认没有运行进程再移除。');
      throw error;
    });
    try { return await action(target); }
    finally { await handle.close(); await filesystem.unlink(filename); }
  }
  async function remove(id) {
    const target = await directory(id);
    await lock(id, async () => {
      for (const name of await filesystem.readdir(target)) {
        if (name === '.lock') continue;
        await checkedFile(id, name);
      }
      for (const name of await filesystem.readdir(target)) {
        if (name !== '.lock') await filesystem.unlink(await checkedFile(id, name));
      }
    });
    await directory(id);
    await filesystem.rmdir(target);
  }
  async function read(id, name) { return filesystem.readFile(await checkedFile(id, name)); }
  async function list() {
    const information = await filesystem.lstat(base).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!information) return [];
    await ensurePrivateDirectory(base, root);
    return filesystem.readdir(base);
  }
  return { base, directory, write, read, lock, remove, list };
}
