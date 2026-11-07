import test from 'node:test';
import assert from 'node:assert/strict';
import {createArtConfirmation} from '../public/workspace-art-confirmation.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t){
  const before=new Map(['setTimeout','clearTimeout','FileReader'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const timers=new Map(),calls=[],el=(...a)=>new ViewNode(...a),host=el('main');let serial=0,view,preview,readOverride;
  globalThis.setTimeout=(run,delay)=>{timers.set(++serial,{run,delay});return serial;};globalThis.clearTimeout=id=>timers.delete(id);
  globalThis.FileReader=class{readAsDataURL(blob){void blob.text().then(value=>{this.result=`data:image/webp;base64,${value}`;this.onload();});}};
  t.after(()=>{view?.dispose();for(const[key,value]of before)if(value)Object.defineProperty(globalThis,key,value);else delete globalThis[key];});
  const slot=(key,kind)=>({key,fingerprint:key,activityId:'first',kind,roleId:kind==='avatar'?'guest':undefined,title:key,groupState:`${key}-current`,adoptedId:null,skipped:false,candidates:[{id:`${key}-old`},{id:`${key}-alternative`}],jobs:[]});
  const state={revision:1,editable:true,preparation:{ready:false},style:{id:'warm-storybook-v1',name:'温暖儿童绘本'},manifest:{activities:{}},slots:[slot('bg','background'),slot('guest','avatar')]};
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,c)=>el('button',{work,class:c},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),
    api:async(url,options={})=>{
      calls.push({url,...options});if(options.binary)return new Blob([url.split('/').at(-1)]);
      if(options.body){const body=options.body;if(body.action==='generate')state.slots.find(s=>s.key===body.slotKey).jobs=[{id:body.requestId,status:'queued'}];}
      else if(readOverride)return readOverride();
      return structuredClone(state);
    }};
  const button=(name,root=host)=>walkView(root).find(n=>n.tagName==='BUTTON'&&n.textContent===name);
  const row=()=>host.querySelectorAll('.art-confirm-row')[1];
  return{state,host,calls,timers,button,row,get preview(){return preview;},get view(){return view;},
    mount:async()=>{view=await createArtConfirmation(ui).mount(host,'/art',{onPreview:value=>{preview=value;}});await flush();},
    regenerate:()=>button('重新生成',row()).click(),
    complete:()=>{const s=state.slots[1];s.candidates.unshift({id:'guest-new'});s.jobs[0]={...s.jobs[0],status:'ready',asset_id:'guest-new'};},
    tick:()=>{assert.equal(timers.size,1);const[id,{run}]=timers.entries().next().value;timers.delete(id);return run();},
    overrideRead:fn=>{readOverride=fn;},
  };
}

test('重新生成完成自动刷新主缩略图和正文预览，新图仍需确认且其他选图保留',async t=>{
  const f=fixture(t);await f.mount();assert.equal(f.preview.first.avatars.guest.id,'guest-old');
  const expanded=f.row().querySelector('details');expanded.open=true;expanded.dispatchEvent({type:'toggle'});
  await f.regenerate();assert.equal(f.row().querySelector('details').open,true);assert.match(f.host.textContent,/等待生成/);
  f.complete();await f.tick();await flush();
  assert.equal(f.preview.first.avatars.guest.id,'guest-new');assert.equal(f.preview.first.background.id,'bg-old');
  assert.match(f.row().querySelector('img').src,/guest-new$/);assert.equal(f.row().querySelector('details').open,true);
  assert.match(f.host.textContent,/新候选已生成并显示，请确认采用/);
  assert.equal(f.view.data.slots[1].adoptedId,null);assert.deepEqual(f.calls.filter(c=>c.body).map(c=>c.body.action),['generate']);
  assert.equal(f.timers.size,0,'任务结束后停止轮询');
});

test('生成期间主动选了别的候选或暂不配图，完成后不覆盖用户选择',async t=>{
  for(const skip of [true,false])await t.test(skip?'明确暂不配图':'另选已有候选',async t=>{
    const f=fixture(t);await f.mount();await f.regenerate();
    if(skip){const check=f.row().querySelector('input');check.checked=false;check.dispatchEvent({type:'change'});}
    else await f.button('选择此图',f.row()).click();
    f.complete();await f.tick();
    assert.equal(f.preview.first.avatars.guest?.id,skip?undefined:'guest-alternative');
    assert.match(f.host.textContent,/新候选已生成.*已保留你的当前选择/);
    assert.equal(f.view.data.slots[1].candidates[0].id,'guest-new');
    assert.deepEqual(f.calls.filter(c=>c.body).map(c=>c.body.action),['generate']);
  });
});

test('重新生成前已发出的旧进度响应不能覆盖新任务状态或使刷新提前停止',async t=>{
  const f=fixture(t);f.state.slots[0].jobs=[{id:'background-job',status:'running'}];await f.mount();
  const stale=structuredClone(f.state);let release;f.overrideRead(()=>new Promise(resolve=>{release=resolve;}));
  const oldPoll=f.tick();await flush();await f.regenerate();release(stale);await oldPoll;
  assert.equal(f.view.data.slots[1].jobs[0].status,'queued');
  f.overrideRead(null);f.state.slots[0].jobs=[];f.complete();await f.tick();
  assert.equal(f.preview.first.avatars.guest.id,'guest-new');assert.equal(f.timers.size,0);
});

test('进度临时失败后继续刷新，离开页面后的迟到结果不再更新预览',async t=>{
  const f=fixture(t);await f.mount();await f.regenerate();
  f.overrideRead(()=>{throw Error('temporary');});await f.tick();assert.match(f.host.textContent,/稍后会重试/);
  f.overrideRead(null);f.complete();await f.tick();assert.equal(f.preview.first.avatars.guest.id,'guest-new');
  await f.regenerate();let release;f.overrideRead(()=>new Promise(resolve=>{release=resolve;}));
  const poll=f.tick();await flush();const before=f.host.textContent;f.view.dispose();release(structuredClone(f.state));await poll;
  assert.equal(f.host.textContent,before);assert.equal(f.timers.size,0);
});
