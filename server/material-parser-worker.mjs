import { materialLimits } from './material-limits.mjs';
import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const fail = (code, message) => { throw Object.assign(new Error(message), { safeCode: code }); };
try {
  const { mimeType, selectedPages = [] } = workerData, data = new Uint8Array(workerData.bytes);
  if (mimeType === 'application/pdf') {
    if (Buffer.from(data.subarray(0, 5)).toString() !== '%PDF-') fail('INVALID_PDF', '文件内容不是可读取的 PDF。');
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const root = new URL('../node_modules/pdfjs-dist/', import.meta.url);
    const factoryPath = name => fileURLToPath(new URL(name, root)).replaceAll('\\', '/');
    const loading = getDocument({ data, isEvalSupported: false, useSystemFonts: false,
      cMapUrl: factoryPath('cmaps/'), cMapPacked: true,
      standardFontDataUrl: factoryPath('standard_fonts/'),
      wasmUrl: factoryPath('wasm/'), verbosity: 0 });
    const doc = await loading.promise;
    try {
      if(doc.numPages>materialLimits.pdfPages)fail('TOO_MANY_PAGES',`PDF 超过 ${materialLimits.pdfPages} 页，请拆分后上传。`);
      if(!Array.isArray(selectedPages)||selectedPages.length>materialLimits.pagesPerBatch||new Set(selectedPages).size!==selectedPages.length||selectedPages.some(n=>!Number.isInteger(n)||n<1))fail('INVALID_PAGE_RANGE','解析批次页码无效。');
      const chosen = selectedPages.length ? selectedPages : Array.from({ length: Math.min(materialLimits.pagesPerBatch, doc.numPages) }, (_, i) => i + 1);
      if (chosen.some(n => n > doc.numPages)) fail('INVALID_PAGE_RANGE', '选择的页码超出了 PDF 范围。');
      const pages = [];
      for (const number of chosen) {
        try {
          const page = await doc.getPage(number), original = page.getViewport({ scale: 1 });
          if (![original.width, original.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('size');
          const viewport = page.getViewport({ scale: Math.min(2, 1400 / Math.max(original.width, original.height)) });
          const canvas = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
          await page.render({ canvasContext: canvas.context, viewport }).promise;
          const preview = canvas.canvas.toBuffer('image/png'); doc.canvasFactory.destroy(canvas);
          const content = await page.getTextContent();
          const text = content.items.map(item => item.str ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '').join('').trim();
          if (text.length > 30000 || preview.length > 5 * 1024 * 1024) throw new Error('page bound');
          pages.push({ number, text, preview, state: 'ready', kind: text ? 'text_image' : 'image', note: text ? null : '此页保留为图片，尚未进行文字识别。' });
          page.cleanup();
        } catch { pages.push({ number, state: 'failed', text: '', note: '此页未能处理，可重试、补充文字或排除此页。' }); }
      }
      parentPort.postMessage({ pageCount: doc.numPages, pages });
    } finally { await loading.destroy(); }
  } else {
    const bytes = Buffer.from(data);
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!(mimeType === 'image/png' && png || mimeType === 'image/jpeg' && jpeg)) fail('INVALID_IMAGE', '文件内容与图片格式不符。');
    const image = sharp(bytes, { limitInputPixels: 40000000, failOn: 'warning' });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) fail('INVALID_IMAGE', '请使用单张 JPG 或 PNG 图片。');
    const preview = await image.rotate().resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    if (preview.length > 5 * 1024 * 1024) fail('IMAGE_TOO_COMPLEX', '图片过大，请缩小尺寸后重新上传。');
    parentPort.postMessage({ pageCount: 1, pages: [{ number: 1, state: 'ready', kind: 'image', text: '', preview,
      note: '图片已保存，可用于后续课程制作；尚未进行文字识别。' }] });
  }
} catch (error) {
  parentPort.postMessage({ error: error.safeCode ?? (error.name === 'PasswordException' ? 'ENCRYPTED_PDF' : 'PARSE_FAILED'),
    message: error.safeCode ? error.message : error.name === 'PasswordException' ? '此 PDF 已加密，请先导出未加密副本再上传。' : '文件未能解析，请检查文件是否完整或改用图片。' });
}
