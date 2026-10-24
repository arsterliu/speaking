import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireValue } from './errors.mjs';

const importRoot = fileURLToPath(new URL('../data/imports/surprise-2026-10-03/', import.meta.url));
const defaultPackages = { 'surprise-party-oral-v1': importRoot, 'surprise-party-draft': importRoot, 'surprise-party-warmup-v1': importRoot };
const validId = value => typeof value === 'string' && /^[a-z0-9-]{1,60}$/u.test(value);

function privateFile(root, name, maximum) {
  const path = realpathSync(resolve(root, name));
  const suffix = relative(realpathSync(root), path);
  requireValue(suffix && !suffix.startsWith('..') && !isAbsolute(suffix), 'NOT_FOUND', '这页课本暂时无法查看。', 404);
  const stat = statSync(path);
  requireValue(stat.isFile() && stat.size > 0 && stat.size <= maximum, 'NOT_FOUND', '这页课本暂时无法查看。', 404);
  return readFileSync(path);
}

export function createTextbookMaterials({ packages = defaultPackages } = {}) {
  const cache = new Map();
  for (const [courseId, root] of Object.entries(packages)) {
    try {
      const source = JSON.parse(privateFile(root, 'source.json', 256 * 1024));
      requireValue(Array.isArray(source.images) && source.images.length > 0 && source.images.length <= 10 && Array.isArray(source.blocks), 'INVALID_MATERIAL', '课本资料无效。');
      const images = new Map();
      for (const item of source.images) {
        requireValue(validId(item.id) && !images.has(item.id) && typeof item.file === 'string' && /^[a-z0-9-]+\.(?:jpg|jpeg|png)$/iu.test(item.file), 'INVALID_MATERIAL', '课本资料无效。');
        const bytes = privateFile(root, item.file, 10 * 1024 * 1024);
        const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
        requireValue(png && /\.png$/iu.test(item.file) || jpeg && /\.jpe?g$/iu.test(item.file), 'INVALID_MATERIAL', '课本图片无效。');
        images.set(item.id, { bytes, mimeType: png ? 'image/png' : 'image/jpeg' });
      }
      const blocks = source.blocks.filter(item => validId(item.id) && images.has(item.image) && typeof item.text === 'string' && item.text.length <= 4000);
      cache.set(courseId, { title: typeof source.title === 'string' ? source.title.slice(0, 100) : '对应课本', images, blocks });
    } catch { cache.delete(courseId); }
  }
  function get(courseId) {
    const material = cache.get(courseId);
    requireValue(material, 'NOT_FOUND', '这节练习还没有可查看的课本。', 404);
    return material;
  }
  return {
    has: courseId => cache.has(courseId),
    list(courseId, sourceIds = []) {
      const material = get(courseId);
      const blocks = material.blocks.filter(item => sourceIds.includes(item.id));
      const selected = new Set(blocks.map(item => item.image));
      return { title: material.title, pages: [...selected].map(id => ({ id, title: `${material.title} · 第 ${[...material.images.keys()].indexOf(id) + 1} 张`, excerpts: blocks.filter(item => item.image === id).map(item => ({ text: item.text, cropped: item.status === 'partially-cropped' })) })) };
    },
    image(courseId, id) {
      const item = get(courseId).images.get(id);
      requireValue(item, 'NOT_FOUND', '没有这页课本。', 404);
      return item;
    }
  };
}
