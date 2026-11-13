import test from 'node:test';
import assert from 'node:assert/strict';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {createCurriculumArtSettings} from '../public/curriculum-art-settings.js';

function fixture(t,{writable=true,failOnce=false}={}){
  const before=globalThis.document,el=(...args)=>new ViewNode(...args),main=el('main'),calls=[],notices=[];let saved=0;
  globalThis.document={body:main,activeElement:null};t.after(()=>{if(before)globalThis.document=before;else delete globalThis.document;});
  const settings={enabled:false,styleId:'warm-storybook-v1',version:7,limits:{avatarKB:20,backgroundKB:300}};
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),notice:s=>notices.push(s),
    field:(s,name,a)=>el('label',{},s,a.choices?el('select',{name},...a.choices.map(([value,text])=>el('option',{value},text))):el('input',{name,...a})),
    form:(s,nodes,work)=>el('form',{work},...nodes,el('button',{type:'submit'},s)),
    api:async(url,o={})=>{calls.push({url,...o});if(o.method==='PUT'){if(failOnce){failOnce=false;throw Error('网络中断');}return{...o.body,version:8};}return{title:'做客课程',writable,artSettings:settings};}};
  const panels=createCurriculumArtSettings(ui);t.after(()=>panels.clear());
  const launch=panels.launcher({endpoint:'/api/org/alpha/authoring-batches/plans/plan',onSave:()=>{saved++;}});main.append(launch);
  return{main,calls,notices,launch,panels,get saved(){return saved;}};
}

test('在原页面打开整课设置，取消不写入，保存明确启用并回到原入口',async t=>{
  const f=fixture(t);await f.launch.click();let dialog=f.main.querySelector('dialog');assert.equal(dialog.open,true);assert.match(dialog.textContent,/做客课程.*所有课时共用.*留在当前页面/);assert.equal(f.calls.length,1);
  await walkView(dialog).find(n=>n.tagName==='BUTTON'&&n.textContent==='取消').click();assert.equal(f.main.querySelector('dialog'),null);assert.equal(f.calls.length,1);
  await f.launch.click();dialog=f.main.querySelector('dialog');const mode=dialog.querySelector('[name=artEnabled]');mode.value='on';mode.dispatchEvent({type:'change'});assert.match(dialog.textContent,/自动补齐缺少的图片候选/);
  await dialog.querySelector('form').work({artEnabled:'on',artStyleId:'warm-storybook-v1',artAvatarKB:'20',artBackgroundKB:'300'});
  const write=f.calls.find(c=>c.method==='PUT');assert.equal(write.url,'/api/org/alpha/authoring-batches/plans/plan/art-settings');assert.equal(write.body.version,7);assert.equal(write.body.enabled,true);assert.equal(f.saved,1);assert.equal(f.main.querySelector('dialog'),null);assert.equal(document.activeElement,f.launch);assert.match(f.notices[0],/已开启自动配图.*仍需确认采用/);
});

test('保存结果未返回时可用同一请求继续尝试，读取与取消不发起生成操作',async t=>{
  const f=fixture(t,{failOnce:true});await f.launch.click();const form=f.main.querySelector('form'),input={artEnabled:'on',artStyleId:'warm-storybook-v1',artAvatarKB:'20',artBackgroundKB:'300'};
  await assert.rejects(form.work(input),/网络中断/);assert.ok(f.main.querySelector('dialog'));await form.work(input);
  const writes=f.calls.filter(c=>c.method==='PUT');assert.equal(writes.length,2);assert.equal(writes[0].body.requestId,writes[1].body.requestId);assert.equal(f.saved,1);assert.ok(f.calls.every(c=>!c.url.includes('/generate')));
});

test('只读课程不提供保存操作，离开页面会关闭侧栏',async t=>{
  const f=fixture(t,{writable:false});await f.launch.click();assert.equal(f.main.querySelector('form'),null);assert.ok(f.main.querySelectorAll('input,select').every(n=>n.disabled));assert.match(f.main.textContent,/仅可查看/);
  f.panels.clear();assert.equal(f.main.querySelector('dialog'),null);assert.equal(f.calls.filter(c=>c.method==='PUT').length,0);
});

test('图片进度刷新替换了原入口按钮时，已打开的设置仍能正常保存',async t=>{
  const f=fixture(t);await f.launch.click();f.launch.remove();
  await f.main.querySelector('form').work({artEnabled:'off',artStyleId:'warm-storybook-v1',artAvatarKB:'20',artBackgroundKB:'300'});
  assert.equal(f.saved,1);assert.equal(f.main.querySelector('dialog'),null);assert.match(f.notices[0],/已关闭自动配图/);
});
