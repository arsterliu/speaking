import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createStore } from '../server/store.mjs';

function storageFile(context) {
  const directory = mkdtempSync(join(tmpdir(), 'speaking-store-'));
  context.after(() => {
    assert.equal(dirname(directory), tmpdir());
    rmSync(directory, { recursive: true, force: true });
  });
  return join(directory, 'sessions.json');
}

function session(id, createdAt = 0) {
  return { id, owner: 'owner', createdAt, text: `private text ${id}` };
}

function save(file, sessions) {
  writeFileSync(file, JSON.stringify({ version: 1, sessions }));
}

function onDisk(file) {
  return JSON.parse(readFileSync(file, 'utf8')).sessions;
}

function failingFileSystem() {
  let failedOperation;
  const fsImpl = { ...fs };
  for (const operation of ['mkdirSync', 'readFileSync', 'writeFileSync', 'renameSync', 'rmSync']) {
    fsImpl[operation] = (...args) => {
      if (operation === failedOperation) {
        if (operation === 'writeFileSync') fs.writeFileSync(args[0], 'partial private data', args[2]);
        throw Object.assign(new Error(`Injected ${operation} failure`), { code: 'EACCES' });
      }
      return fs[operation](...args);
    };
  }
  return { fsImpl, fail: operation => { failedOperation = operation; } };
}

test('原子持久化可恢复，删除后当前会话文件不再包含该原文', context => {
  const file = storageFile(context);
  const store = createStore({ file });
  store.set({ id: 'one', owner: 'a', createdAt: Date.now(), text: 'private sample' });
  assert.equal(createStore({ file }).get('one').text, 'private sample');
  store.delete('one');
  assert.equal(readFileSync(file, 'utf8').includes('private sample'), false);
});

test('TTL与容量限制不默默丢弃活跃会话', () => {
  let clock = 0;
  const store = createStore({ ttlMs: 100, maxSessions: 1, now: () => clock });
  store.set({ id: 'one', owner: 'a', createdAt: 0 });
  assert.throws(() => store.set({ id: 'two', owner: 'a', createdAt: 0 }), { code: 'STORE_LIMIT' });
  clock = 101;
  assert.equal(store.get('one'), undefined);
  store.set({ id: 'two', owner: 'a', createdAt: 101 });
  assert.equal(store.get('two').id, 'two');
});

test('加载时把到期会话从当前会话文件清除并保留有效会话', context => {
  const file = storageFile(context);
  const expired = session('expired', 0);
  const boundary = session('boundary', 1);
  const active = session('active', 2);
  save(file, [expired, boundary, active]);
  const store = createStore({ file, ttlMs: 100, now: () => 101 });
  assert.deepEqual(store.all(), [active]);
  assert.deepEqual(onDisk(file), [active]);
  assert.equal(readFileSync(file, 'utf8').includes(expired.text), false);
  assert.equal(readFileSync(file, 'utf8').includes(boundary.text), false);
  assert.deepEqual(createStore({ file, ttlMs: 100, now: () => 101 }).all(), [active]);
});

test('加载的会话全部到期时也持久化空清单', context => {
  const file = storageFile(context);
  save(file, [session('expired')]);
  const store = createStore({ file, ttlMs: 100, now: () => 100 });
  assert.deepEqual(store.all(), []);
  assert.deepEqual(onDisk(file), []);
});

test('默认24小时只在加载、访问或 sweep 时惰性清理，空闲时不自动改写文件', context => {
  const file = storageFile(context);
  let clock = 0;
  const store = createStore({ file, now: () => clock });
  const original = session('one');
  store.set(original);
  clock = 24 * 60 * 60 * 1000 - 1;
  assert.deepEqual(store.get('one'), original);
  clock += 1;
  assert.deepEqual(onDisk(file), [original]);
  assert.equal(typeof store.sweep, 'function');
  assert.equal(store.sweep(), 1);
  assert.deepEqual(onDisk(file), []);
  assert.equal(store.get('one'), undefined);
  assert.equal(store.sweep(), 0);
});

test('sweep 批量清理到期会话，保留活跃会话，返回清除数量', context => {
  const file = storageFile(context);
  let clock = 0;
  const store = createStore({ file, ttlMs: 100, now: () => clock });
  store.set(session('one', 0));
  store.set(session('two', 1));
  const active = session('active', 2);
  store.set(active);
  clock = 101;
  assert.equal(typeof store.sweep, 'function');
  assert.equal(store.sweep(), 2);
  assert.deepEqual(store.all(), [active]);
  assert.deepEqual(onDisk(file), [active]);
});

test('get、all、set、delete 都惰性清理其他已到期记录', context => {
  for (const operation of ['get', 'all', 'set', 'delete']) {
    const file = storageFile(context);
    let clock = 0;
    const store = createStore({ file, ttlMs: 100, now: () => clock });
    store.set(session('expired', 0));
    const active = session('active', 50);
    store.set(active);
    clock = 100;
    const added = session('added', clock);
    if (operation === 'get') assert.equal(store.get('missing'), undefined);
    if (operation === 'all') assert.deepEqual(store.all(), [active]);
    if (operation === 'set') store.set(added);
    if (operation === 'delete') store.delete('missing');
    const expected = operation === 'set' ? [active, added] : [active];
    assert.deepEqual(onDisk(file), expected, operation);
    assert.deepEqual(store.all(), expected, operation);
  }
});

test('加载读取失败必须抛错并保留文件，不能当成空库覆盖', context => {
  const file = storageFile(context);
  save(file, [session('one')]);
  const original = readFileSync(file);
  const failing = failingFileSystem();
  failing.fail('readFileSync');
  assert.throws(() => createStore({ file, now: () => 0, fsImpl: failing.fsImpl }), /Injected readFileSync failure/);
  assert.deepEqual(readFileSync(file), original);
});

test('加载清理无法落盘时失败，不返回只有内存清理的 store', context => {
  for (const operation of ['writeFileSync', 'renameSync']) {
    const file = storageFile(context);
    save(file, [session('expired')]);
    const original = readFileSync(file);
    const failing = failingFileSystem();
    failing.fail(operation);
    assert.throws(() => createStore({ file, ttlMs: 100, now: () => 100, fsImpl: failing.fsImpl }), new RegExp(`Injected ${operation} failure`));
    assert.deepEqual(readFileSync(file), original);
    assert.deepEqual(readdirSync(dirname(file)), ['sessions.json']);
    failing.fail(null);
    assert.deepEqual(createStore({ file, ttlMs: 100, now: () => 100, fsImpl: failing.fsImpl }).all(), []);
    assert.deepEqual(onDisk(file), []);
  }
});

test('各生命周期操作在建目录、部分写入或替换失败后保持内存与原文件一致，并可重试', context => {
  for (const failedOperation of ['mkdirSync', 'writeFileSync', 'renameSync']) {
    for (const operation of ['set-new', 'set-existing', 'delete', 'get', 'all', 'sweep']) {
      const file = storageFile(context);
      const failing = failingFileSystem();
      let clock = 0;
      const store = createStore({ file, ttlMs: 100, now: () => clock, fsImpl: failing.fsImpl });
      const expired = session('expired', 0);
      const active = session('active', 50);
      store.set(expired);
      store.set(active);
      const original = readFileSync(file);
      const changed = { ...active, text: 'changed text' };
      const added = session('added', 100);
      const invoke = () => {
        if (operation === 'set-new') return store.set(added);
        if (operation === 'set-existing') return store.set(changed);
        if (operation === 'delete') return store.delete('active');
        if (operation === 'get') return store.get('expired');
        if (operation === 'all') return store.all();
        assert.equal(typeof store.sweep, 'function');
        return store.sweep();
      };
      clock = 100;
      failing.fail(failedOperation);
      assert.throws(invoke, new RegExp(`Injected ${failedOperation} failure`), `${operation}: ${failedOperation}`);
      assert.deepEqual(readFileSync(file), original);
      assert.deepEqual(readdirSync(dirname(file)), ['sessions.json']);
      clock = 0;
      assert.deepEqual(store.all(), [expired, active], `${operation} 不得提前修改内存`);
      failing.fail(null);
      clock = 100;
      invoke();
      const expected = operation === 'set-new' ? [active, added] : operation === 'set-existing' ? [changed] : operation === 'delete' ? [] : [active];
      assert.deepEqual(onDisk(file), expected);
      assert.deepEqual(store.all(), expected);
    }
  }
});

test('未变化的加载和 sweep 不重写文件，也不依赖写权限', context => {
  const file = storageFile(context);
  const original = session('one');
  save(file, [original]);
  const failing = failingFileSystem();
  failing.fail('writeFileSync');
  const store = createStore({ file, ttlMs: 100, now: () => 1, fsImpl: failing.fsImpl });
  assert.equal(typeof store.sweep, 'function');
  assert.equal(store.sweep(), 0);
  assert.deepEqual(store.get('one'), original);
  assert.deepEqual(store.all(), [original]);
  store.delete('missing');
  assert.deepEqual(onDisk(file), [original]);
});

test('容量或序列化失败不能只从内存清理其他会话', context => {
  for (const kind of ['capacity', 'serialize']) {
    const file = storageFile(context);
    let clock = 0;
    const expired = session('expired', 0);
    const active = session('active', 50);
    const initial = kind === 'capacity' ? [expired, active, session('other', 50)] : [expired, active];
    save(file, initial);
    const store = createStore({ file, ttlMs: 100, maxSessions: 2, now: () => clock });
    const original = readFileSync(file);
    clock = 100;
    if (kind === 'capacity') {
      assert.throws(() => store.set(session('added', 100)), { code: 'STORE_LIMIT' });
    } else {
      assert.throws(() => store.set({ ...session('added', 100), unpersistable: 1n }), /BigInt/);
    }
    assert.deepEqual(readFileSync(file), original);
    clock = 0;
    assert.deepEqual(store.all(), initial);
  }
});

test('文件不存在和纯内存模式都支持 sweep，空清理不创建文件', context => {
  const file = storageFile(context);
  const store = createStore({ file, now: () => 0 });
  assert.equal(typeof store.sweep, 'function');
  assert.equal(store.sweep(), 0);
  assert.deepEqual(store.all(), []);
  assert.equal(fs.existsSync(file), false);
  let clock = 0;
  const memory = createStore({ ttlMs: 100, now: () => clock });
  memory.set(session('expired'));
  clock = 100;
  assert.equal(memory.sweep(), 1);
  assert.deepEqual(memory.all(), []);
});

test('写入失败且临时文件清理也失败时显式报告两种错误，原文件及内存不变', context => {
  const file = storageFile(context);
  const failing = failingFileSystem();
  const store = createStore({ file, now: () => 0, fsImpl: failing.fsImpl });
  const original = session('one');
  store.set(original);
  const before = readFileSync(file);
  failing.fail('writeFileSync');
  failing.fsImpl.rmSync = () => { throw new Error('Injected cleanup failure'); };
  assert.throws(() => store.delete('one'), error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /Injected writeFileSync failure/);
    assert.match(error.errors[1].message, /Injected cleanup failure/);
    return true;
  });
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(store.all(), [original]);
});

test('格式无效或没有有效创建时间的数据显式拒绝，验证完成前不清理原文件', context => {
  const file = storageFile(context);
  for (const invalid of [null, { version: 2, sessions: [] }, { version: 1, sessions: [session('expired'), null] },
    { version: 1, sessions: [session('expired'), { id: 'broken', owner: 'owner' }] },
    { version: 1, sessions: [session('expired'), { ...session('broken'), createdAt: '0' }] }]) {
    writeFileSync(file, JSON.stringify(invalid));
    const original = readFileSync(file);
    assert.throws(() => createStore({ file, ttlMs: 100, now: () => 100 }), { code: 'STORE_INVALID' });
    assert.deepEqual(readFileSync(file), original);
  }
});

test('set 同样拒绝缺少生命周期字段的数据，输入和读取副本保持隔离', context => {
  const file = storageFile(context);
  const store = createStore({ file, now: () => 0 });
  const original = session('one');
  store.set(original);
  original.text = 'mutated input';
  const returned = store.get('one');
  returned.text = 'mutated output';
  assert.equal(store.get('one').text, 'private text one');
  const before = readFileSync(file);
  for (const invalid of [null, { id: 'two', owner: 'owner' }, { ...session('two'), createdAt: NaN }]) {
    assert.throws(() => store.set(invalid), { code: 'STORE_INVALID' });
    assert.deepEqual(readFileSync(file), before);
  }
});
