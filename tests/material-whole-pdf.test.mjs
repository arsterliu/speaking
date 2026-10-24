import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { tinyPdf } from './helpers/material-files.mjs';
import { createContentMaterials } from '../server/content-materials.mjs';
import { parseMaterialFile } from '../server/material-parser.mjs';
import { parseMaterialPageRange } from '../public/workspace-materials.js';

async function upload(service,f,count=106){
  const bytes=tinyPdf(count),m=await service.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:`自编 ${count} 页 PDF`,kind:'pdf',files:[{name:'whole.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Synthetic self authored material',allowAdapt:true,allowDownload:false});
  await service.upload(f.owner.id,f.alpha.id,m.id,m.files[0].id,bytes);return m;
}
const synthetic=(input,count=106)=>({pageCount:count,pages:(input.selectedPages.length?input.selectedPages:Array.from({length:Math.min(20,count)},(_,i)=>i+1)).map(number=>({number,text:`Page ${number}`,state:'ready',kind:'text'}))});

test('真实 106 页 PDF 一次提交自动完成六批，本地提取第 106 页并保存总进度',async t=>{
  const f=await accountFixture(t),chunks=[];let service,m;
  service=createContentMaterials(f.database,{autoRun:false,parser:async input=>{
    chunks.push(input.selectedPages);
    if(chunks.length===2){const middle=await service.get(f.owner.id,f.alpha.id,m.id);assert.deepEqual(middle.job.progress,{completed:20,total:106,failed:0});}
    return parseMaterialFile(input);
  }});t.after(()=>service.close());m=await upload(service,f);
  const input={requestId:randomUUID(),version:m.version,pages:[]},job=await service.start(f.owner.id,f.alpha.id,m.id,input);
  assert.equal((await service.start(f.owner.id,f.alpha.id,m.id,input)).id,job.id);
  await service.runNext();const result=await service.get(f.owner.id,f.alpha.id,m.id);
  assert.equal(result.pageCount,106);assert.equal(result.job.status,'succeeded');assert.equal(result.pages.length,106);
  assert.deepEqual(result.job.progress,{completed:106,total:106,failed:0});assert.equal(chunks.length,6);
  assert.equal(Math.max(...chunks.map(c=>c.length)),20);assert.deepEqual(chunks.at(-1),[101,102,103,104,105,106]);
  assert.match(result.pages.at(-1).text,/Lesson 106 apples/);
  const preview=await service.binary(f.owner.id,f.alpha.id,m.id,result.pages.at(-1).previewId,'preview',result.revision);assert.ok(preview.bytes.length>0);
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM speaking.authoring_calls')).rows[0].n,0);
  await assert.rejects(service.select(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),revision:result.revision,pages:Array.from({length:106},(_,i)=>i+1)}),{code:'INVALID_PAGE_RANGE'});
});

test('失败或停止后从未完成页继续；重复恢复幂等，失效权限和旧修订不能覆盖新稿',async t=>{
  const f=await accountFixture(t),seen=[];let failNext=true;
  const parser=async input=>{seen.push([...input.selectedPages]);if(input.selectedPages[0]===21&&failNext){failNext=false;throw Error('synthetic interruption');}return synthetic(input);};
  const first=createContentMaterials(f.database,{autoRun:false,parser});t.after(()=>first.close());const m=await upload(first,f);
  const job=await first.start(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),version:m.version});await first.runNext();
  let result=await first.get(f.owner.id,f.alpha.id,m.id);assert.equal(result.job.status,'failed');assert.equal(result.job.canResume,true);assert.deepEqual(result.job.progress,{completed:20,total:106,failed:0});
  const next=createContentMaterials(f.database,{autoRun:false,parser});t.after(()=>next.close());
  await assert.rejects(next.resume(f.other.id,f.beta.id,m.id,{jobId:job.id,version:result.version}),{code:'MATERIAL_NOT_FOUND'});
  await assert.rejects(next.resume(f.platform.id,null,m.id,{jobId:job.id,version:result.version}),{code:'MATERIAL_NOT_FOUND'});
  const repeated=await Promise.all(Array.from({length:6},()=>next.resume(f.owner.id,f.alpha.id,m.id,{jobId:job.id,version:result.version})));assert.ok(repeated.every(j=>j.id===job.id));
  await next.runNext();result=await next.get(f.owner.id,f.alpha.id,m.id);assert.equal(result.job.status,'succeeded');assert.equal(result.job.progress.completed,106);
  assert.equal(seen.filter(c=>!c.length||c.includes(1)).length,1);
  // A second extraction retains human corrections as the active text.
  result=await next.savePages(f.owner.id,f.alpha.id,m.id,{version:result.version,pages:[{number:106,text:'Teacher correction',reviewed:true}]});
  await next.start(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),version:result.version,pages:[106]});await next.runNext();result=await next.get(f.owner.id,f.alpha.id,m.id);
  assert.equal(result.pages.at(-1).text,'Teacher correction');assert.equal(result.pages.at(-1).candidateText,'Page 106');
  const canceled=await next.start(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),version:result.version,pages:[106]});await next.cancel(f.owner.id,f.alpha.id,m.id);
  result=await next.get(f.owner.id,f.alpha.id,m.id);result=await next.savePages(f.owner.id,f.alpha.id,m.id,{version:result.version,pages:[{number:106,text:'New correction',reviewed:true}]});
  await assert.rejects(next.resume(f.owner.id,f.alpha.id,m.id,{jobId:canceled.id,version:result.version}),{code:'MATERIAL_CHANGED'});
});

test('单页失败只重试该页，取消中的迟到批次不写入，前端允许整份范围但保留单课选用限制',async t=>{
  const f=await accountFixture(t);let failed=true,hold=false,entered,release;const seen=[];
  const service=createContentMaterials(f.database,{autoRun:false,parser:async input=>{
    seen.push([...input.selectedPages]);if(hold&&input.selectedPages[0]===21){entered();await new Promise(r=>release=r);}
    const result=synthetic(input,42);if(failed){const p=result.pages.find(p=>p.number===23);if(p){p.state='failed';p.text='';failed=false;}}return result;
  }});t.after(()=>service.close());let m=await upload(service,f,42);
  await service.start(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),version:m.version});await service.runNext();m=await service.get(f.owner.id,f.alpha.id,m.id);
  assert.equal(m.job.status,'partial');assert.equal(m.job.progress.failed,1);
  await service.resume(f.owner.id,f.alpha.id,m.id,{jobId:m.job.id,version:m.version});await service.runNext();m=await service.get(f.owner.id,f.alpha.id,m.id);
  assert.deepEqual(seen.at(-1),[23]);assert.equal(m.pages.find(p=>p.number===23).text,'Page 23');assert.equal(m.job.status,'succeeded');
  hold=true;await service.start(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),version:m.version});const started=new Promise(r=>entered=r),work=service.runNext();await started;
  await service.cancel(f.owner.id,f.alpha.id,m.id);release();await work;m=await service.get(f.owner.id,f.alpha.id,m.id);
  assert.equal(m.job.status,'canceled');assert.equal(m.job.progress.completed,20);assert.equal(m.job.canResume,true);
  assert.equal(parseMaterialPageRange('1-106',500,500).length,106);
  assert.throws(()=>parseMaterialPageRange('1-106',500));assert.throws(()=>parseMaterialPageRange('1-501',500,500));
  await assert.rejects(parseMaterialFile({bytes:tinyPdf(106),mimeType:'application/pdf',selectedPages:Array.from({length:21},(_,i)=>i+1)}),{code:'INVALID_PAGE_RANGE'});
});

test('恢复已选用的材料会复制工作修订；负责人可接续权限已撤回的教师任务',async t=>{
  const f=await accountFixture(t);let broken=true;
  const service=createContentMaterials(f.database,{autoRun:false,parser:async input=>{if(input.selectedPages[0]===21&&broken){broken=false;throw Error('synthetic interruption');}return synthetic(input,42);}});t.after(()=>service.close());
  let m=await upload(service,f,42);await service.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:true});
  await service.setEditors(f.owner.id,f.alpha.id,m.id,{version:m.version,membershipIds:[f.teacherMember.id]});m=await service.get(f.teacher.id,f.alpha.id,m.id);
  const job=await service.start(f.teacher.id,f.alpha.id,m.id,{requestId:randomUUID(),version:m.version});await service.runNext();m=await service.get(f.owner.id,f.alpha.id,m.id);
  const originalRevision=m.revision,selected=await service.select(f.owner.id,f.alpha.id,m.id,{requestId:randomUUID(),revision:m.revision,pages:[1]});
  await service.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:false});
  await service.resume(f.owner.id,f.alpha.id,m.id,{jobId:job.id,version:m.version});
  await service.resume(f.owner.id,f.alpha.id,m.id,{jobId:job.id,version:m.version});
  await service.runNext();m=await service.get(f.owner.id,f.alpha.id,m.id);
  assert.equal(m.revision,originalRevision+1);assert.equal(m.job.status,'succeeded');assert.equal(m.job.progress.completed,42);
  const old=(await f.database.query('SELECT pages FROM speaking.material_revisions WHERE material_id=$1 AND revision=$2',[m.id,originalRevision])).rows[0];assert.equal(old.pages.length,20);
  assert.equal((await service.getSelection(f.owner.id,f.alpha.id,selected.id)).revision,originalRevision);
  const saved=(await f.database.query('SELECT actor_id,run_by FROM speaking.material_jobs WHERE id=$1',[job.id])).rows[0];assert.equal(saved.actor_id,f.teacher.id);assert.equal(saved.run_by,f.owner.id);
});
