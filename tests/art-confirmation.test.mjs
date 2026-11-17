import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {createCourseArt} from '../server/course-art.mjs';
import {createArtConfirmation} from '../public/workspace-art-confirmation.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

const memoryStore=()=>{const files=new Map();return{put:async bytes=>{const id=randomUUID();files.set(id,bytes);return id;},read:async id=>files.get(id),remove:async id=>files.delete(id)};};
const decisions=view=>[...new Map(view.slots.map(s=>[s.fingerprint,s])).values()].map(s=>({slotKey:s.key,assetId:s.adoptedId??s.candidates[0]?.id??null,expectedAssetId:s.adoptedId,groupState:s.groupState}));

test('批量确认原子提交全部选择，候选不会自动采用，过期共享状态不能覆盖新选择',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});t.after(()=>h.close());
  const c=await h.make(),id=c.draft.id,actor=c.actor.id,tenant=c.tenant;
  const art=createCourseArt(f.database,{publication:h.publication,store:memoryStore(),autoRun:false});t.after(()=>art.close());
  const png=await sharp({create:{width:384,height:384,channels:3,background:'#819876'}}).png().toBuffer();
  let view=await art.get(actor,tenant,id);assert.equal(view.preparation.ready,false);
  for(const slot of view.slots)view=await art.action(actor,tenant,id,{action:'upload',revision:1,slotKey:slot.key,base64:png.toString('base64')});
  assert.equal(view.preparation.ready,false);assert.deepEqual(view.manifest.activities,{});
  const selection=decisions(view),stale=structuredClone(selection);stale.at(-1).groupState='outdated';
  await assert.rejects(art.action(actor,tenant,id,{action:'confirm',revision:1,decisions:stale}),{code:'ART_CHANGED'});
  assert.equal((await art.get(actor,tenant,id)).preparation.resolved,0,'失败不会部分采用');
  selection.at(-1).assetId=null;
  view=await art.action(actor,tenant,id,{action:'confirm',revision:1,expectedStyleId:view.style.id,decisions:selection});
  assert.equal(view.preparation.ready,true);assert.equal(view.preparation.adopted,3);assert.equal(view.preparation.skipped,1);
  await assert.rejects(art.action(actor,tenant,id,{action:'confirm',revision:1,decisions:selection}),{code:'ART_CHANGED'});
  await assert.rejects(art.action(f.other.id,f.beta.id,id,{action:'confirm',revision:1,decisions:decisions(view)}),{code:'CONTENT_NOT_FOUND'});
});

test('先试对话不算正式预演，正式预演绑定已确认图片，换图后旧记录只供回看',async t=>{
  const f=await accountFixture(t);let calls=0;
  const h=await publicationFixture(f,{previewOptions:previewRuntimeOptions({onCall:()=>calls++})});t.after(()=>h.close());
  const c=await h.make(),a=h.authoring,id=c.draft.id,actor=c.actor.id,tenant=c.tenant;
  const art=createCourseArt(f.database,{publication:h.publication,store:memoryStore(),autoRun:false});t.after(()=>art.close());
  const start={revision:1,activityId:'first',confirmed:true,requestId:randomUUID()};
  await assert.rejects(a.preview(actor,tenant,id,start),{code:'ART_CONFIRM_REQUIRED'});assert.equal(calls,0);
  let trial=await a.preview(actor,tenant,id,{...start,requestId:randomUUID(),previewMode:'trial'});
  for(const [index,text]of ['The robot is drawing.','Where are you?','What are you doing?'].entries())trial=await a.preview(actor,tenant,id,{revision:1,activityId:'first',previewId:trial.id,turnRevision:trial.turnRevision,requestId:randomUUID(),action:'submit',...(index?{text}:{audio:syntheticAudio})});
  assert.equal(trial.status,'completed');assert.equal(trial.verification.complete,false);
  let view=await art.get(actor,tenant,id);view=await art.action(actor,tenant,id,{action:'confirm',revision:1,decisions:decisions(view)});
  assert.equal(view.preparation.ready,true);assert.ok((await a.getDraft(actor,tenant,id)).previewProgress.every(p=>!p.completed));
  await assert.rejects(h.publication.submit(actor,tenant,id,h.submission(1)),{code:'CONTENT_PREVIEW_REQUIRED'});
  const formal=await h.preview(c);assert.equal(formal.verification.complete,true);assert.equal(formal.previewMode,'formal');
  const beforeCalls=calls,png=await sharp({create:{width:384,height:384,channels:3,background:'#5b7f90'}}).png().toBuffer(),slot=view.slots.find(s=>s.kind==='background');
  view=await art.action(actor,tenant,id,{action:'upload',revision:1,slotKey:slot.key,base64:png.toString('base64')});
  assert.equal((await a.getDraft(actor,tenant,id)).previewProgress[0].completed,true,'只生成新候选不影响已有预演');
  const selected=decisions(view);selected.find(d=>d.slotKey===slot.key).assetId=view.slots.find(s=>s.key===slot.key).candidates[0].id;
  await art.action(actor,tenant,id,{action:'confirm',revision:1,decisions:selected});
  assert.equal((await a.getDraft(actor,tenant,id)).previewProgress[0].completed,false);
  const history=await a.preview(actor,tenant,id,{previewId:formal.id});assert.equal(history.verification.artChanged,true);assert.equal(history.practiceView.art,null);assert.equal(history.verification.complete,false);assert.equal(calls,beforeCalls);
  await assert.rejects(h.publication.submit(actor,tenant,id,h.submission(1)),{code:'CONTENT_PREVIEW_REQUIRED'});
});

test('配图侧栏读取和预览不写入，批量提交明确跳过项并显示整课设置入口',async t=>{
  const locationBefore=Object.getOwnPropertyDescriptor(globalThis,'location');t.after(()=>{if(locationBefore)Object.defineProperty(globalThis,'location',locationBefore);else delete globalThis.location;});globalThis.location={pathname:'/teach'};const el=(...args)=>new ViewNode(...args),host=el('main'),calls=[];let continued=0,previews,choiceChanged;
  const data={revision:1,editable:true,preparation:{ready:false},curriculum:{enabled:true,planId:'plan',canConfigure:true},style:{id:'warm-storybook-v1',name:'温暖儿童绘本'},manifest:{activities:{}},slots:[{key:'bg',fingerprint:'bg',activityId:'first',kind:'background',title:'做客',groupState:'bg-current',adoptedId:null,skipped:false,candidates:[{id:'bg-image'}],jobs:[]},{key:'guest',fingerprint:'guest',activityId:'first',kind:'avatar',roleId:'guest',title:'客人',groupState:'guest-current',adoptedId:null,skipped:false,candidates:[{id:'avatar-image'}],jobs:[]}]};
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),api:async(_url,options)=>{if(options?.binary)throw Error('no bytes');if(options?.body){calls.push(options.body);data.preparation.ready=true;for(const slot of data.slots){const selected=options.body.decisions.find(d=>d.slotKey===slot.key);slot.adoptedId=selected.assetId;slot.adopted=selected.assetId?{id:selected.assetId}:null;slot.skipped=!selected.assetId;slot.groupState+='-saved';}}return structuredClone(data);}};
  const view=await createArtConfirmation(ui).mount(host,'/art',{onPreview:(value,_load,state)=>{previews=value;choiceChanged=state.changed;},onContinue:()=>{continued++;}});t.after(()=>view.dispose());
  assert.equal(calls.length,0);assert.ok(previews.first.background);assert.match(host.textContent,/整课图片设置.*手动生成/);assert.ok(walkView(host).some(n=>n.tagName==='BUTTON'&&n.textContent==='更改整课设置'));assert.equal(host.querySelector('a'),null);
  const avatar=host.querySelectorAll('input[type=checkbox]')[1];avatar.checked=false;avatar.dispatchEvent({type:'change'});assert.equal(calls.length,0);assert.equal(previews.first.avatars.guest,undefined);
  await walkView(host).find(n=>n.tagName==='BUTTON'&&n.textContent==='确认 1 张并进入预演').click();
  assert.equal(calls.length,1);assert.equal(calls[0].action,'confirm');assert.equal(calls[0].decisions[1].assetId,null);assert.equal(calls[0].decisions[0].groupState,'bg-current');assert.equal(continued,1);
  assert.equal(choiceChanged,false);assert.doesNotMatch(host.textContent,/图片已被调整/);
  await walkView(host).find(n=>n.tagName==='BUTTON'&&n.textContent==='进入正式预演').click();assert.equal(calls.length,1,'未改变配图时继续预演不重新提交配图');assert.equal(continued,2);
  const changed=host.querySelectorAll('input[type=checkbox]')[0];changed.checked=false;changed.dispatchEvent({type:'change'});assert.equal(choiceChanged,true);assert.match(host.textContent,/等待你确认/);assert.equal(calls.length,1);
});
