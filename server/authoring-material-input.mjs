import { requireValue } from './errors.mjs';

// A stored preview is not itself a requirement to use a vision model. Text-only
// calls explicitly report omitted visual content; image-only pages never pass
// as if they had been read or OCR'd.
export function modelMaterialPages(pages, vision) {
  const previews=pages.filter(p=>p.previewId);
  requireValue(vision||previews.every(p=>typeof p.text==='string'&&p.text.trim()),'AUTHORING_VISION_REQUIRED','所选页含没有可用文字的图片或扫描页，请使用支持图像的模型，或先补充文字 / OCR。',409);
  const imagePages=vision?previews:[];
  return {imagePages,pages:pages.map(p=>({number:p.number,text:p.text??'',hasImage:imagePages.some(x=>x.number===p.number),visualContentOmitted:!!p.previewId&&!vision}))};
}
