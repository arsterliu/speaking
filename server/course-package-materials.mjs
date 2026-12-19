import {materialBytes,insertPreview} from './course-resources.mjs';
import {randomUUID} from 'node:crypto';
import {shape,text,uuid} from './authoring-contract.mjs';
import {check,digest} from './course-package-archive.mjs';
import {imageAsset} from './course-package-assets.mjs';

const ready=p=>p?.state==='ready'&&!p.excluded&&!Object.hasOwn(p,'candidateText');
const hashText=p=>digest(Buffer.from(p.text??''));
export function packagePageRanges(numbers){
  const ranges=[];
  for(const n of [...numbers].sort((a,b)=>a-b)){
    const last=ranges.at(-1);
    if(last&&n===last.end+1)last.end=n;
    else ranges.push({start:n,end:n});
  }
  return ranges.map(({start,end})=>start===end?String(start):start+'–'+end).join('、');
}
async function preview(tx,id,page){
  if(!page.previewId)return null;
  const row=(await tx.query('SELECT * FROM speaking.material_previews WHERE id=$1 AND material_id=$2',[page.previewId,id])).rows[0];
  return row?materialBytes(tx,row):null;
}
async function accessible(tx,ctx,{id,title,kind,revision},source=false){
  const rows=(await tx.query(`SELECT m.id,m.kind,m.title,m.usage_note,m.allow_download,r.revision,r.pages
    FROM speaking.materials m JOIN speaking.material_revisions r ON r.material_id=m.id
    WHERE m.state='active' AND m.allow_adapt AND (m.id=$1 OR (NOT $2 AND m.title=$3 AND m.kind=$4))
    AND (NOT $2 OR r.revision=$5) AND (
      (m.owner_tenant_id IS NOT DISTINCT FROM $6::uuid AND ($7 OR m.created_by=$8 OR EXISTS(
        SELECT 1 FROM speaking.material_editors e WHERE e.material_id=m.id AND e.tenant_id=$6 AND e.membership_id=$9)))
      OR (m.visibility='platform_shared' AND r.revision=m.public_revision))
    ORDER BY (m.id=$1) DESC,(r.revision=$5) DESC,r.revision DESC,m.id`,
    [id,source,title,kind,revision,ctx.tenant,ctx.canManage,ctx.actor,ctx.membershipId??null])).rows;
  return rows;
}
export async function exportBook(tx,ctx,ref,numbers,include,add){
  const [row]=await accessible(tx,ctx,ref,true);
  check(row,'引用教材不可用或无权导出。');
  check(!include||row.allow_download,'教材未授权下载，请改用教材索引。');
  const pages=[];
  for(const number of [...numbers].sort((a,b)=>a-b)){
    const p=row.pages.find(x=>x.number===number);
    check(ready(p),'教材第 '+number+' 页不可用');
    const bytes=await preview(tx,row.id,p);
    check(!p.previewId||bytes,'缺少第 '+number+' 页预览');
    pages.push({number,kind:p.kind,hash:hashText(p),preview:bytes?(include?add(bytes,'png'):digest(bytes)):null,...(include?{text:p.text??''}:{})});
  }
  return {id:row.id,revision:row.revision,title:row.title,kind:row.kind,pages};
}

export async function resolveBook(tx,ctx,book,include,files,assets){
  shape(book,['id','revision','title','kind','pages']);
  uuid(book.id);text(book.title,300);
  check(['text','pdf','images'].includes(book.kind)&&Number.isInteger(book.revision)&&book.revision>0&&book.revision<=2147483647);
  check(Array.isArray(book.pages)&&book.pages.length>0&&book.pages.length<=500);
  const numbers=new Set();
  for(const p of book.pages){
    shape(p,include?['number','kind','hash','preview','text']:['number','kind','hash','preview']);
    check(Number.isInteger(p.number)&&p.number>=1&&p.number<=500&&!numbers.has(p.number)&&['image','text','mixed'].includes(p.kind),'教材页码或类型无效');
    numbers.add(p.number);
    check(/^[0-9a-f]{64}$/u.test(p.hash)&&(p.preview===null||/^[0-9a-f]{64}$/u.test(p.preview)));
    if(include){
      check(typeof p.text==='string'&&!p.text.includes('\0')&&p.text.length<=30000&&p.hash===hashText(p),'教材文字摘要不匹配');
      if(p.preview)await imageAsset(files,assets,p.preview,'png');
    }
  }
  for(const row of await accessible(tx,ctx,book)){
    let matches=true;
    for(const item of book.pages){
      const p=row.pages.find(p=>p.number===item.number);
      if(!ready(p)||p.kind!==item.kind||item.hash!==hashText(p)||!!p.previewId!==!!item.preview){matches=false;break;}
      if(item.preview){
        const bytes=await preview(tx,row.id,p);
        if(!bytes||digest(bytes)!==item.preview){matches=false;break;}
      }
    }
    if(matches)return row;
  }
  check(include,`目标空间缺少与《${book.title}》修订 ${book.revision} 匹配的教材。需核对第 ${packagePageRanges(numbers)} 页。请补齐教材，或经授权后携带引用页重新导出。`);
  return {id:randomUUID(),title:book.title,kind:book.kind,revision:1,create:true,usage_note:'由课程包导入，仅限当前空间使用。',pages:book.pages.map(p=>({
    number:p.number,kind:p.kind,text:p.text,previewId:p.preview?randomUUID():null,state:'ready',excluded:false,reviewed:true
  }))};
}

export async function writeBook(tx,ctx,row,book,assets,staged){
  if(!row.create)return;
  await tx.query(`INSERT INTO speaking.materials(id,owner_tenant_id,created_by,request_id,fingerprint,title,kind,visibility,usage_note)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[row.id,ctx.tenant,ctx.actor,randomUUID(),digest(JSON.stringify(book)),row.title,row.kind,ctx.tenant?'tenant_private':'platform_internal',row.usage_note]);
  for(const [i,p] of row.pages.entries())if(p.previewId){
    const file='assets/'+book.pages[i].preview+'.png';
    await insertPreview(tx,p.previewId,row.id,assets.get(file).bytes,staged?.get(file));
  }
  await tx.query('INSERT INTO speaking.material_revisions(material_id,revision,page_count,pages,created_by) VALUES($1,1,$2,$3::jsonb,$4)',
    [row.id,Math.max(...row.pages.map(p=>p.number)),JSON.stringify(row.pages),ctx.actor]);
}

export function snapshot(row,numbers){
  check(Array.isArray(numbers)&&numbers.length>0&&numbers.length<=6&&new Set(numbers).size===numbers.length,'每课需要 1–6 个不同的教材页');
  const pages=numbers.map(number=>{
    const p=row.pages.find(p=>p.number===number);
    check(ready(p),'课时引用无效教材页 '+number);
    return {number,text:p.text??'',kind:p.kind,previewId:p.previewId??null};
  });
  check(pages.reduce((n,p)=>n+p.text.length,0)<=30000,'单课文字超过 3 万字');
  return {materialId:row.id,revision:row.revision,selectionId:randomUUID(),title:row.title,usageNote:row.usage_note,pages,
    sources:numbers.map(page=>({id:'page-'+page,kind:'material-page',materialId:row.id,revision:row.revision,page}))};
}
