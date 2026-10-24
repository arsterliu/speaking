import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

async function storage() {
  assert.ok(await readFile(new URL('../scripts/pronunciation-storage.mjs', import.meta.url)).then(() => true, () => false), '必须实现私有验证存储');
  return import('../scripts/pronunciation-storage.mjs');
}

test('实验编号不能指向根目录、Windows特殊路径或穿越目录', async () => {
  const { createPilotStorage } = await storage();
  const root = await mkdtemp(path.join(tmpdir(), 'pilot-store-'));
  const store = createPilotStorage(root);
  for (const id of ['', '.', '..', '../other', 'CON', 'con.txt', 'a:b', 'trailing.', 'trailing ', 'a/b', '\\server\share']) await assert.rejects(store.directory(id));
});

test('清理拒绝目录联接或内部链接，不触碰外部文件', async () => {
  const { createPilotStorage } = await storage();
  const root = await mkdtemp(path.join(tmpdir(), 'pilot-store-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'pilot-outside-'));
  await writeFile(path.join(outside, 'keep'), 'keep');
  const store = createPilotStorage(root);
  const directory = await store.directory('batch', true);
  await symlink(outside, path.join(directory, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.remove('batch'), /链接|实际位置/);
  assert.equal(await readFile(path.join(outside, 'keep'), 'utf8'), 'keep');
  const otherRoot = await mkdtemp(path.join(tmpdir(), 'pilot-linked-root-'));
  await mkdir(path.join(otherRoot, 'artifacts'));
  await symlink(outside, path.join(otherRoot, 'artifacts', 'private'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(createPilotStorage(otherRoot).directory('batch', true), /链接|实际位置/);
});

test('批次互斥锁禁止并发读写和清理，释放后才可删除', async () => {
  const { createPilotStorage } = await storage();
  const root = await mkdtemp(path.join(tmpdir(), 'pilot-store-'));
  const store = createPilotStorage(root);
  await store.directory('batch', true);
  await store.lock('batch', async () => {
    await assert.rejects(store.lock('batch', async () => {}), /正在使用/);
    await assert.rejects(store.remove('batch'), /正在使用/);
  });
  await store.remove('batch');
});
