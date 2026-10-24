import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('课本按来源筛选图片，不返回本地路径，拒绝越界文件和未知课程', async context => {
  const { createTextbookMaterials } = await import('../server/textbook-materials.mjs');
  const root = mkdtempSync(join(tmpdir(), 'speaking-textbook-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'page.jpg'), Buffer.from([255, 216, 255, 217]));
  const source = { title: 'Test', images: [{ id: 'image-1', file: 'page.jpg' }], blocks: [{ id: 's01', image: 'image-1', text: 'Hello!', status: 'readable' }] };
  writeFileSync(join(root, 'source.json'), JSON.stringify(source));
  const materials = createTextbookMaterials({ packages: { lesson: root } });
  assert.equal(materials.has('lesson'), true);
  assert.equal(materials.has('unknown'), false);
  const selected = materials.list('lesson', ['s01']);
  assert.equal(selected.pages[0].id, 'image-1');
  assert.equal(JSON.stringify(selected).includes(root), false);
  assert.equal(materials.list('lesson', ['absent']).pages.length, 0);
  assert.equal(materials.image('lesson', 'image-1').mimeType, 'image/jpeg');
  assert.throws(() => materials.image('lesson', '../page.jpg'));
  source.images[0].file = '../page.jpg';
  writeFileSync(join(root, 'source.json'), JSON.stringify(source));
  assert.equal(createTextbookMaterials({ packages: { lesson: root } }).has('lesson'), false);
});

test('伪装图片内容或指向外部的资源链接不能加载', async context => {
  const { createTextbookMaterials } = await import('../server/textbook-materials.mjs');
  const root = mkdtempSync(join(tmpdir(), 'speaking-textbook-invalid-'));
  const outside = mkdtempSync(join(tmpdir(), 'speaking-textbook-outside-'));
  context.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const source = { images: [{ id: 'page', file: 'page.jpg' }], blocks: [] };
  writeFileSync(join(root, 'source.json'), JSON.stringify(source));
  writeFileSync(join(root, 'page.jpg'), '<script>not an image</script>');
  assert.equal(createTextbookMaterials({ packages: { lesson: root } }).has('lesson'), false);
  rmSync(join(root, 'page.jpg'));
  symlinkSync(outside, join(root, 'page.jpg'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(createTextbookMaterials({ packages: { lesson: root } }).has('lesson'), false);
});
