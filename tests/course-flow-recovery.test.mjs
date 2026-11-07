// Regression coverage for failed generation, stopped jobs, shared sources and stale revisions.
// Synthetic data and in-memory PostgreSQL only; no real model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {createAuthoringViews} from '../public/workspace-authoring.js';
import {createBatchViews} from '../public/workspace-batches.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

function viewFixture(t,search,respond){
  const previous={document:globalThis.document,window:globalThis.window,location:globalThis.location};
  globalThis.document={title:'',body:new ViewNode('main'),addEventListener(){}};
  globalThis.window={addEventListener(){}};globalThis.location={pathname:'/org',search};
  t.after(()=>{for(const [k,v]of Object.entries(previous))if(v===undefined)delete globalThis[k];else globalThis[k]=v;});
  const el=(...args)=>new ViewNode(...args),root=el('main');
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),
    field:(label,name,attrs={})=>el('label',{class:'form-field'},label,attrs.choices?el('select',{name},...attrs.choices.map(([value,title])=>el('option',{value},title))):el('input',{name,...attrs})),
    form:(label,fields,work)=>el('form',{work},...fields,el('button',{type:'submit'},typeof label==='function'?label():label)),
    section:(title,...nodes)=>el('section',{class:'section'},el('h2',{},title),...nodes),heading:(...s)=>el('header',{class:'page-heading'},...s),dateText:()=>'',
    current:()=>({tenant:{id:'alpha'},membership:{roles:['org_owner']},serviceAvailable:true}),render:async()=>{},notice(){},api:respond};
  return {root,ui};
}

test('首次生成失败可确认补充要求，沿用同一任务和材料理解继续生成',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2,invoke:async args=>{
    if(args.purpose==='generate'&&args.input.requirements?.coursePlan&&!args.input.requirements.feedback)return {data:{broken:true},tokens:{input:10,output:10}};
  }});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.drain();
  const b=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});await h.drain(h.authoring);
  const course=(await h.batches.getBatch(f.owner.id,f.alpha.id,b.id)).courses[0];
  const job=await h.authoring.get(f.owner.id,f.alpha.id,course.jobId);
  assert.equal(job.status,'failed');assert.equal(job.stage,'generate');assert.equal(job.draftId,null);
  await assert.rejects(h.authoring.resume(f.owner.id,f.alpha.id,job.id,{feedback:'请降低难度，重新安排场景'}),{code:'AUTHORING_CONFIRM_REQUIRED'});
  let writes=0;const v=viewFixture(t,`?view=authoring&job=${job.id}`,async(url,options)=>{
    if(options?.method==='POST'){writes++;assert.equal(url.endsWith(`/${job.id}/resume`),true);return h.authoring.resume(f.owner.id,f.alpha.id,job.id,options.body);}return job;
  }),views=createAuthoringViews(v.ui);t.after(()=>views.clear());await views.view(v.root);
  assert.equal(v.root.querySelectorAll('textarea').length,1);
  assert.match(v.root.textContent,/补充要求并继续/);
  assert.ok(walkView(v.root).some(n=>n.tagName==='BUTTON'&&n.textContent==='修复并继续'));
  for(const overrides of [{writable:false},{budget:{...job.budget,used:job.budget.limit,charged:job.budget.limit}},{models:{...job.models,savedAvailable:false,currentAvailable:false}}]){
    const restricted=createAuthoringViews({...v.ui,api:async()=>({...job,...overrides})}),root=new ViewNode('main');
    try{await restricted.view(root);assert.equal(root.querySelectorAll('textarea').length,0);assert.doesNotMatch(root.textContent,/补充要求并继续/);}finally{restricted.clear();}
  }
  const editor=v.root.querySelector('textarea').closest('form'),pending=editor.work({feedback:'请降低难度，重新安排场景'});
  assert.equal(writes,0);const confirm=document.body.querySelectorAll('button').find(n=>n.textContent==='提交意见并继续');assert.ok(confirm);await confirm.click();await pending;
  assert.equal(writes,1);await h.drain(h.authoring);
  const repaired=await h.authoring.get(f.owner.id,f.alpha.id,job.id);
  assert.equal(repaired.status,'reviewable');assert.ok(repaired.draftId);assert.equal(repaired.requirements.feedback,'请降低难度，重新安排场景');
  assert.equal(h.calls.filter(c=>c.purpose==='understand'&&!c.input.workflow).length,1);
  assert.ok(h.calls.find(c=>c.purpose==='generate'&&c.input.requirements?.feedback)?.input.structureRepair);
});

test('停止批次后通过停止记录入口读取任务，仍可重新选择尚未成稿的小节',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.drain();
  const b=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});
  await h.batches.cancelBatch(f.owner.id,f.alpha.id,b.id,{requestId:randomUUID(),confirmed:true});
  const canceled=await h.batches.getBatch(f.owner.id,f.alpha.id,b.id),list=await h.authoring.list(f.owner.id,f.alpha.id);
  const job=await h.authoring.get(f.owner.id,f.alpha.id,canceled.courses[0].jobId);
  assert.equal(canceled.courses[0].status,'canceled');assert.equal(list.courses.some(c=>c.id===job.id),false);
  const v=viewFixture(t,`?view=authoring&batch=${b.id}`,async()=>canceled);
  const bv=createBatchViews({...v.ui,api:async()=>canceled});t.after(()=>bv.clear());await bv.view(v.root);
  const link=v.root.querySelectorAll('a').find(n=>n.textContent==='查看停止记录');assert.ok(link);assert.ok(link.href.includes(`job=${job.id}`));
  globalThis.location.search=new URL(link.href,'http://localhost').search;
  const follow=createAuthoringViews({...v.ui,api:async url=>{assert.ok(url.endsWith(`/${job.id}`));return job;}});t.after(()=>follow.clear());
  const record=new ViewNode('main');await follow.view(record);assert.match(record.textContent,/已停止/);
  const plan=await h.batches.getPlan(f.owner.id,f.alpha.id,p.id);assert.equal(plan.courseProgress.length,0);
  const replacement=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});
  assert.notEqual((await h.batches.getBatch(f.owner.id,f.alpha.id,replacement.id)).courses[0].jobId,job.id);
});

test('协作教师从课程授权读取工作台材料，原材料权限不被扩大',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true,vision:true});t.after(()=>h.close());
  const png=await sharp({create:{width:32,height:32,channels:3,background:'#008080'}}).png().toBuffer();
  let source=await h.materials.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:'协作材料',kind:'images',files:[{name:'fixture.png',size:png.length,mimeType:'image/png'}],usageNote:'Synthetic collaboration source',allowAdapt:true,allowDownload:false});
  await h.materials.upload(f.owner.id,f.alpha.id,source.id,source.files[0].id,png);
  await h.materials.start(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),version:source.version,pages:[1]});await h.materials.runNext();
  source=await h.materials.get(f.owner.id,f.alpha.id,source.id);
  await h.materials.savePages(f.owner.id,f.alpha.id,source.id,{version:source.version,pages:[{number:1,text:'The robot is drawing.',reviewed:true,excluded:false}]});
  const c=await h.make({actor:f.owner,source:await h.materials.get(f.owner.id,f.alpha.id,source.id)});
  await h.publication.editors(f.owner.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1,membershipIds:[f.teacherMember.id]});
  const draft=await h.authoring.getDraft(f.teacher.id,f.alpha.id,c.draft.id);
  assert.ok((await h.publication.sourceForEditor(f.teacher.id,f.alpha.id,c.draft.id)).pages.length);
  await assert.rejects(h.materials.getSelection(f.teacher.id,f.alpha.id,c.selection.id),{code:'MATERIAL_NOT_FOUND'});
  let sourceReads=0,imageReads=0;
  const previousReader=globalThis.FileReader;t.after(()=>{if(previousReader===undefined)delete globalThis.FileReader;else globalThis.FileReader=previousReader;});
  globalThis.FileReader=class{readAsDataURL(blob){blob.arrayBuffer().then(bytes=>{this.result=`data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;this.onload();});}};
  const v=viewFixture(t,`?view=authoring&draft=${c.draft.id}`,async(url,options)=>{
    assert.equal(url.includes('/materials/selections/'),false);
    if(url.includes('/preview/')){imageReads++;assert.equal(options.binary,true);const image=await h.publication.previewAsset(f.teacher.id,f.alpha.id,c.draft.id,url.split('/').at(-1));return new Blob([image.bytes],{type:image.mimeType});}
    if(url.includes('/content/drafts/')){sourceReads++;return h.publication.detail(f.teacher.id,f.alpha.id,c.draft.id);}
    return draft;
  });const views=createAuthoringViews(v.ui);t.after(()=>views.clear());await views.view(v.root);
  const open=v.root.querySelectorAll('button').find(n=>n.textContent==='查看本课引用材料');assert.ok(open);await open.click();
  assert.equal(sourceReads,1);assert.equal(v.root.querySelector('.studio-source .error'),null);assert.match(v.root.querySelector('.studio-source').textContent,/The robot is drawing/);
  await v.root.querySelectorAll('button').find(n=>n.textContent==='查看原页').click();assert.equal(imageReads,1);assert.ok(v.root.querySelector('.studio-source img').src.startsWith('data:image/png;base64,'));
  await h.publication.editors(f.owner.id,f.alpha.id,c.draft.id,{requestId:randomUUID(),revision:1,membershipIds:[]});
  await assert.rejects(h.publication.detail(f.teacher.id,f.alpha.id,c.draft.id),{code:'CONTENT_NOT_FOUND'});
  const page=(await h.materials.getSelection(f.owner.id,f.alpha.id,c.selection.id)).pages[0];
  await assert.rejects(h.publication.previewAsset(f.teacher.id,f.alpha.id,c.draft.id,page.previewId),{code:'CONTENT_NOT_FOUND'});
});

test('过期修改在恢复时被拒绝，排队后原稿变化也不能再调用模型',async t=>{
  const f=await accountFixture(t),h=await batchFixture(f,{pages:2,invoke:async args=>{
    if(args.purpose==='review'&&args.input.requirements?.feedback==='old')return{data:{ready:false,issues:['请人工核对教学要求'],summary:'待人工核对'},tokens:{input:10,output:10}};
  }});t.after(()=>h.close());
  const p=await h.batches.createPlan(f.owner.id,f.alpha.id,h.planInput());await h.drain();
  const b=await h.batches.createBatch(f.owner.id,f.alpha.id,p.id,{requestId:randomUUID(),revision:1,lessonIds:['lesson-1']});await h.drain(h.authoring);
  const row=(await h.batches.getBatch(f.owner.id,f.alpha.id,b.id)).courses[0],d=await h.authoring.getDraft(f.owner.id,f.alpha.id,row.draftId);
  const input={selectionId:d.selectionId,draftId:d.id,revision:1};
  const old=await h.authoring.create(f.owner.id,f.alpha.id,{...input,requestId:randomUUID(),feedback:'old'});await h.drain(h.authoring);
  assert.equal((await h.authoring.get(f.owner.id,f.alpha.id,old.id)).status,'needs_revision');
  const newer=await h.authoring.create(f.owner.id,f.alpha.id,{...input,requestId:randomUUID(),feedback:'new'});await h.drain(h.authoring);
  const queued=await h.authoring.create(f.owner.id,f.alpha.id,{...input,requestId:randomUUID(),feedback:'还在排队的修改'});
  await h.authoring.adopt(f.owner.id,f.alpha.id,newer.id,{revision:1});
  assert.equal((await h.authoring.getDraft(f.owner.id,f.alpha.id,d.id)).revision,2);
  const before=h.calls.length;
  await assert.rejects(h.authoring.resume(f.owner.id,f.alpha.id,old.id,{retryConfirmed:true,feedback:'继续修正旧候选'}),{code:'AUTHORING_CHANGED'});
  await assert.rejects(h.authoring.resume(f.owner.id,f.alpha.id,old.id,{retryConfirmed:true}),{code:'AUTHORING_CHANGED'});
  await h.drain(h.authoring);
  const after=await h.authoring.get(f.owner.id,f.alpha.id,old.id);
  assert.equal(after.status,'needs_revision');assert.equal(after.baseRevision,1);assert.equal(h.calls.length,before);
  const stopped=await h.authoring.get(f.owner.id,f.alpha.id,queued.id);assert.equal(stopped.status,'failed');assert.match(stopped.reason,/原工作稿已变化/);
  assert.equal((await h.authoring.getDraft(f.owner.id,f.alpha.id,d.id)).revision,2);
});
