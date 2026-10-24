import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createApp } from '../server/http.mjs';
import { createStore } from '../server/store.mjs';
import { loadConfig } from '../server/providers.mjs';
import { createPracticeSettingsStore } from '../server/practice-settings.mjs';

async function presentation() {
  const source = new URL('../public/picturebook-view.js', import.meta.url);
  assert.ok(await access(source).then(() => true, () => false), '实现绘本展示模块');
  return import(source.href);
}

test('绘本情境按当前任务切换，不修改会话或误用爸爸电话图', async () => {
  const { picturebookPresentation } = await presentation();
  const session = { id: 'sample', courseId: 'surprise-party-oral-v1', status: 'active', step: 'describe', steps: ['describe', 'phone', 'invite'], taskView: { titleZh: '描述动作' } };
  const original = structuredClone(session);
  const party = { sceneId: 'surprise-party' };
  assert.equal(picturebookPresentation(null).visible, false);
  const first = picturebookPresentation(session, party);
  assert.equal(first.title, '生日派对');
  assert.match(first.image, /party-call\.png$/u);
  assert.equal(first.subtitle, '描述动作');
  assert.equal(first.compactInstruction, true);
  assert.equal(picturebookPresentation({ ...session, step: 'phone' }, party).compactInstruction, false);
  for (const step of ['phone', 'invite']) assert.match(picturebookPresentation({ ...session, step }, party).image, /party-scene\.png$/u);
  assert.match(picturebookPresentation({ ...session, status: 'completed' }, party).image, /party-scene\.png$/u);
  assert.match(picturebookPresentation({ ...session, courseId: 'surprise-party-draft' }, party).image, /party-scene\.png$/u);
  assert.match(picturebookPresentation({ courseId: 'fruit-picnic', status: 'active' }, { sceneId: 'fruit-picnic' }).image, /fruit-scene\.png$/u);
  const unknown = picturebookPresentation({ courseId: 'future-course', status: 'active', taskView: { titleZh: '新任务' } });
  assert.equal(unknown.image, '');
  assert.equal(unknown.subtitle, '新任务');
  assert.deepEqual(session, original);
});

test('绘本素材显式公开，未知文件与私有素材不暴露', async context => {
  const server = createApp({ store: createStore(), config: loadConfig({}), practiceSettingsStore: createPracticeSettingsStore() });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [path, type] of [['picturebook-view.js', 'javascript'], ['picturebook.css', 'text/css']]) {
    const response = await fetch(`${base}/${path}`);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get('content-type').includes(type));
  }
  for (const name of ['party-call', 'party-scene', 'fruit-scene', 'companion']) {
    const response = await fetch(`${base}/assets/picturebook/${name}.png`);
    assert.equal(response.status, 200, name);
    assert.match(response.headers.get('content-type'), /image\/png/u);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(bytes.readUInt32BE(16) >= 800);
  }
  for (const path of ['/assets/picturebook/private.png', '/data/textbook-surprise/manifest.json', '/.env.local']) assert.equal((await fetch(`${base}${path}`)).status, 404);
  for (const name of ['microphone', 'play', 'book-open', 'lightbulb', 'chat-circle', 'caret-right', 'caret-down']) {
    const response = await fetch(`${base}/assets/icons/${name}.svg`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/u);
    assert.match(await response.text(), /^<svg/u);
  }
  assert.equal((await fetch(`${base}/assets/icons/private.svg`)).status, 404);
});
