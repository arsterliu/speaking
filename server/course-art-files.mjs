import sharp from 'sharp';
import {mkdir,writeFile,readFile,unlink,lstat} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {requireValue} from './errors.mjs';

export const defaultArtLimits=Object.freeze({avatarKB:20,backgroundKB:300});
export function validateArtLimits(input){
  for(const [key,min,max] of [['avatarKB',5,100],['backgroundKB',50,2048]])requireValue(Number.isInteger(input?.[key])&&input[key]>=min&&input[key]<=max,'ART_LIMIT_INVALID',`${key==='avatarKB'?'头像':'背景'}大小上限应为 ${min}–${max} KB 的整数。`);
  return {avatarKB:input.avatarKB,backgroundKB:input.backgroundKB};
}
// Re-encode every input, strip metadata and check the actual output byte length.
export async function compressCourseArt(bytes,kind,limits=defaultArtLimits){
  requireValue(['avatar','background'].includes(kind),'ART_INVALID','图片用途无效。');
  validateArtLimits(limits);
  requireValue(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=20*1024*1024,'ART_FILE_INVALID','请提供不超过 20 MB 的图片。');
  let meta;
  try{meta=await sharp(bytes,{limitInputPixels:24_000_000}).metadata();}catch{requireValue(false,'ART_FILE_INVALID','无法读取图片，请使用 PNG、JPEG 或 WebP。');}
  requireValue(['png','jpeg','webp'].includes(meta.format)&&(meta.pages??1)===1,'ART_FILE_INVALID','仅支持静态 PNG、JPEG 或 WebP 图片。');
  const cap=limits[kind==='avatar'?'avatarKB':'backgroundKB']*1024;
  const sizes=kind==='avatar'?[384,320,256,192,128,96]:[1600,1440,1200,1024,800,640];
  for(const size of sizes)for(const quality of [84,74,64,54,44]){
    const image=sharp(bytes,{limitInputPixels:24_000_000}).rotate();
    const output=await image.resize(kind==='avatar'?{width:size,height:size,fit:'cover'}:{width:size,height:size,fit:'inside',withoutEnlargement:true}).webp({quality,effort:4}).toBuffer({resolveWithObject:true});
    if(output.data.length<=cap)return{bytes:output.data,width:output.info.width,height:output.info.height,mimeType:'image/webp'};
  }
  requireValue(false,'ART_TOO_LARGE','图片压缩后仍超过大小上限，请换一张更简洁的图片或调整上限。');
}
export function createCourseArtStore({root=process.env.SPEAKING_COURSE_ASSETS_DIR??path.resolve('data/course-assets')}={}){
  root=path.resolve(root);
  function resolve(key){requireValue(/^[0-9a-f-]{36}\.webp$/u.test(key),'ART_FILE_INVALID','图片存储标识无效。');return path.join(root,key);}
  return{
    async put(bytes){await mkdir(root,{recursive:true});const key=`${randomUUID()}.webp`;await writeFile(resolve(key),bytes,{flag:'wx'});return key;},
    async read(key){const file=resolve(key),stat=await lstat(file);requireValue(stat.isFile()&&!stat.isSymbolicLink(),'ART_FILE_INVALID','图片文件无效。');return readFile(file);},
    async remove(key){await unlink(resolve(key)).catch(e=>{if(e.code!=='ENOENT')throw e;});},
  };
}
