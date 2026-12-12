import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeechViews} from '../public/workspace-speech.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {speechVoices,voiceIds} from '../server/speech-voices.mjs';

test('后台音色页面读取不试听，选择保持独立保存；未初始化显示原因',async()=>{
  const el=(...args)=>new ViewNode(...args),requests=[];
  const ui={el,p:(text,cls)=>el('p',{class:cls},text),button:(text,fn)=>el('button',{type:'button',onclick:fn},text),form:(label,fields,action)=>{const node=el('form',{},...fields,el('button',{type:'submit'},label));node.save=action;return node;},section:(title,...content)=>el('section',{},el('h2',{},title),...content),heading:(label,title,detail)=>el('header',{},label,title,detail),render:async()=>{},notice:()=>{},api:async(url,options)=>{requests.push({url,options});return {ready:true,editable:true,version:1,defaultVoice:'Cherry',enabledVoiceIds:voiceIds,voices:speechVoices};}};
  const main=el('main'),views=createSpeechViews(ui);await views.platform(main);
  assert.equal(requests.length,1);assert.match(main.textContent,/已有工作稿、正式课程和练习保持原声/u);
  const select=walkView(main).find(n=>n.tagName==='SELECT');select.value='Maia';assert.equal(requests.length,1);
  await walkView(main).find(n=>n.tagName==='FORM').save();
  assert.equal(requests[1].options.method,'PUT');assert.equal(requests[1].options.body.defaultVoice,'Maia');assert.equal(requests.some(r=>r.url.endsWith('/previews')),false);
  const unavailable=el('main');await createSpeechViews({...ui,api:async()=>({editable:false,reason:'请先初始化音色设置。'})}).platform(unavailable);assert.match(unavailable.textContent,/请先初始化/u);
});

test('课时声音抽屉关闭后移除临时入口，保留唯一常驻入口并恢复焦点',async t=>{
  const previous=globalThis.document;t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  const el=(...args)=>new ViewNode(...args),main=el('main');globalThis.document={body:main};
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),form:(s,fields)=>el('form',{},...fields,el('button',{type:'submit'},s)),api:async()=>({editable:true,roles:[],defaultVoice:'Cherry',enabledVoiceIds:voiceIds,voices:speechVoices})};
  const views=createSpeechViews(ui);views.draft(main,{base:'/speech',draftId:'draft',compact:true});
  const launch=walkView(main).find(n=>n.tagName==='BUTTON'&&n.textContent==='人物与声音');
  await launch.click();assert.equal(main.querySelector('dialog').open,true);
  assert.equal(walkView(main).find(n=>n.tagName==='BUTTON'&&n.textContent==='打开人物声音').hidden,true);
  main.querySelector('dialog').close();assert.equal(main.querySelector('dialog'),null);assert.equal(document.activeElement,launch);
  await launch.click();main.querySelector('dialog').close();assert.equal(walkView(main).filter(n=>n.tagName==='BUTTON').length,1);
});

test('第二步声音摘要读取实际角色设置，复用同一个抽屉且不自动试听保存',async t=>{
  const previous=globalThis.document;t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  const el=(...args)=>new ViewNode(...args),main=el('main'),calls=[];globalThis.document={body:main};
  const value={supported:true,editable:true,defaultVoice:'Cherry',enabledVoiceIds:voiceIds,voices:speechVoices,roles:[{activityTitle:'做客',nameZh:'小主人',voiceId:'Maia',mode:'auto',activityId:'first',roleId:'host'}]};
  let unavailable=true;
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),form:(s,fields)=>el('form',{},...fields,el('button',{type:'submit'},s)),api:async(url,options={})=>{calls.push({url,...options});if(unavailable)throw Error('未初始化');return value;}};
  const views=createSpeechViews(ui),host=views.draft(main,{base:'/speech',draftId:'draft',compact:true}),summary=el('section'),slot={activityId:'first',roleId:'host'};
  main.append(summary);
  assert.match(host.roleSummary(slot).textContent,/正在读取声音/);
  await assert.rejects(host.summarize(summary),/未初始化/);
  assert.equal(host.roleSummary(slot).textContent,'声音暂不可用');
  unavailable=false;
  await host.summarize(summary);
  assert.match(summary.textContent,/做客 · 小主人/);assert.match(summary.textContent,new RegExp(speechVoices.find(v=>v.id==='Maia').nameZh));
  await walkView(summary).find(n=>n.tagName==='BUTTON').click();assert.equal(main.querySelectorAll('dialog').length,1);main.querySelector('dialog').close();assert.equal(main.querySelectorAll('dialog').length,0);
  assert.ok(calls.every(c=>!c.method));assert.equal(calls.some(c=>c.url.includes('/previews')),false);
  const row=host.roleSummary(slot);main.append(row);
  assert.match(row.textContent,new RegExp(speechVoices.find(v=>v.id==='Maia').nameZh));
  await row.querySelector('button').click();assert.equal(document.activeElement.name,'role-0');main.querySelector('dialog').close();
  assert.ok(calls.every(c=>!c.method));assert.equal(calls.some(c=>c.url.includes('/previews')),false);
});
