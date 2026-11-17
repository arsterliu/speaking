import test from 'node:test';
import assert from 'node:assert/strict';
import {createCourseArtViews} from '../public/workspace-course-art.js';
import {ViewNode} from './helpers/view-dom.mjs';
import {createArtImages} from '../public/course-art-images.js';

test('工作台显示大小设置并提交数值；候选只有点击采用才绑定；只读状态不显示操作',async()=>{
  const calls=[],state={revision:3,editable:true,limits:{avatarKB:20,backgroundKB:300},manifest:{activities:{}},slots:[{key:'guest',kind:'avatar',title:'访客',adoptedId:null,skipped:false,candidates:[{id:'candidate-1',bytes:18000,width:256,height:256}],jobs:[]}]};
  const el=(...a)=>new ViewNode(...a),host=el('main');
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),api:async(url,options)=>{
    if(options?.binary)throw Error('synthetic missing file');
    if(options?.body){calls.push(options.body);if(options.body.action==='settings')state.limits=options.body.limits;if(options.body.action==='adopt')state.slots[0].adoptedId=options.body.assetId;}
    return structuredClone(state);
  }};
  await createCourseArtViews(ui).mount(host,'/art');
  assert.equal(calls.length,0);assert.match(host.textContent,/头像 20 KB \/ 背景 300 KB/);
  await host.querySelector('form').work({avatarKB:'15',backgroundKB:'200'});
  assert.deepEqual(calls[0],{revision:3,action:'settings',limits:{avatarKB:15,backgroundKB:200}});
  assert.match(host.textContent,/头像 15 KB \/ 背景 200 KB/);
  await host.querySelectorAll('button').find(b=>b.textContent==='采用这张').click();
  assert.equal(calls[1].assetId,'candidate-1');assert.equal(calls[1].expectedAssetId,null);
  assert.match(host.textContent,/已采用/);
  state.editable=false;await createCourseArtViews(ui).mount(host,'/art');
  assert.equal(host.querySelectorAll('form').length,0);assert.doesNotMatch(host.textContent,/生成缺少或需更新|重新生成候选|保存图片大小限制|保存画风/);
});

test('小节显示整课继承信息和设置入口，保留具体图片操作，不重复配置画风大小',async()=>{
  const prior=globalThis.location;globalThis.location={pathname:'/org'};
  try{
    const el=(...a)=>new ViewNode(...a),host=el('main'),calls=[];
    const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),api:async(url,options)=>{calls.push([url,options?.method??'GET']);return{revision:1,editable:true,curriculum:{id:'course',title:'四年级口语课',planId:'plan',enabled:true,canConfigure:true},style:{id:'clean-cartoon-v1',name:'清爽卡通'},styles:[{id:'clean-cartoon-v1',name:'清爽卡通'}],limits:{avatarKB:15,backgroundKB:200},manifest:{activities:{}},slots:[]};}};
    await createCourseArtViews(ui).mount(host,'/art');assert.match(host.textContent,/继承《四年级口语课》/);assert.equal(host.querySelector('a').href,'/org?view=authoring&batchPlan=plan&settings=images');assert.equal(host.querySelector('[name=styleId]'),null);assert.equal(host.querySelector('[name=avatarKB]'),null);assert.deepEqual(calls,[['/art','GET']]);
  }finally{if(prior===undefined)delete globalThis.location;else globalThis.location=prior;}
});

test('同一资源复用于头像显示；图片加载失败保留角色文字替代',async t=>{
  const before=globalThis.FileReader;t.after(()=>{if(before===undefined)delete globalThis.FileReader;else globalThis.FileReader=before;});
  globalThis.FileReader=class{readAsDataURL(){this.result='data:image/webp;base64,dGVzdA==';this.onload();}};
  const images=createArtImages({el:(...a)=>new ViewNode(...a)});let loads=0;
  const load=async()=>{loads++;return new Blob(['synthetic']);};
  const first=images.picture({id:'same'},load,{name:'访客'}),second=images.picture({id:'same'},load,{name:'访客'});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(loads,1);
  assert.equal(first.querySelector('img').src,second.querySelector('img').src);assert.equal(first.querySelector('img').hidden,false);
  const failed=images.picture({id:'bad'},async()=>{throw Error('denied');},{name:'主人'});await new Promise(resolve=>setImmediate(resolve));assert.equal(failed.querySelector('img').hidden,true);assert.match(failed.textContent,/主/);
});

test('页面保存画风并保持原图；一键生成包含旧画风的已采用图片',async()=>{
  const styles=[{id:'warm-storybook-v1',name:'温暖儿童绘本',description:'柔和暖色'},{id:'clean-cartoon-v1',name:'清爽卡通',description:'简洁色块'},{id:'soft-watercolor-v1',name:'柔和水彩',description:'淡雅笔触'}];
  const calls=[],state={revision:1,editable:true,style:styles[0],styles,limits:{avatarKB:20,backgroundKB:300},manifest:{activities:{}},slots:[{key:'guest',title:'客人',kind:'avatar',adoptedId:'old',adopted:{id:'old'},needsStyleUpdate:false,skipped:false,candidates:[],jobs:[]}]};
  const el=(...a)=>new ViewNode(...a),host=el('main');
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),api:async(_url,options)=>{
    if(options?.binary)throw Error('missing');
    if(options?.body){calls.push(options.body);if(options.body.action==='style'){state.style=styles.find(s=>s.id===options.body.styleId);state.slots[0].needsStyleUpdate=true;}}
    return structuredClone(state);
  }};
  await createCourseArtViews(ui).mount(host,'/art');
  const styleForm=host.querySelectorAll('form').find(f=>f.querySelector('[name=styleId]'));
  await styleForm.work({styleId:'soft-watercolor-v1'});
  assert.deepEqual(calls[0],{revision:1,expectedStyleId:'warm-storybook-v1',action:'style',styleId:'soft-watercolor-v1'});
  assert.match(host.textContent,/统一画风：柔和水彩/);assert.match(host.textContent,/当前图片为原画风/);
  await host.querySelectorAll('button').find(b=>b.textContent==='生成缺少或需更新的配图').click();
  assert.equal(calls[1].action,'generate');assert.equal(calls[1].expectedStyleId,'soft-watercolor-v1');
});

test('一键配图按共享内容去重，采用携带共用图片状态以防覆盖其他小节的新选择',async()=>{
  const calls=[],shared={kind:'avatar',fingerprint:'same-person',reuseCount:2,groupState:'before',adoptedId:null,skipped:false,candidates:[],jobs:[]};
  const state={revision:1,editable:true,style:{name:'温暖儿童绘本'},limits:{avatarKB:20,backgroundKB:300},manifest:{activities:{}},slots:[{...shared,key:'first',title:'第一次 · 客人'},{...shared,key:'second',title:'第二次 · 客人'}]};
  const el=(...a)=>new ViewNode(...a),host=el('main');
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),api:async(_url,options)=>{
    if(options?.binary)throw Error('missing');
    if(options?.body){calls.push(options.body);if(options.body.action==='generate')for(const slot of state.slots)slot.candidates=[{id:'shared-candidate',bytes:1000,width:128,height:128}];}
    return structuredClone(state);
  }};
  await createCourseArtViews(ui).mount(host,'/art');assert.match(host.textContent,/统一画风：温暖儿童绘本/);assert.match(host.textContent,/另外 1 处共用/);
  await host.querySelectorAll('button').find(b=>b.textContent==='生成缺少或需更新的配图').click();assert.equal(calls.length,1);
  await host.querySelectorAll('button').find(b=>b.textContent==='采用这张').click();assert.equal(calls[1].groupState,'before');
});

function progressFixture(t){
  const before=new Map(['setTimeout','clearTimeout','location'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));let cleanup;
  t.after(()=>{cleanup?.();for(const[key,descriptor]of before)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  const timers=new Map();let count=0;globalThis.setTimeout=(run,delay)=>{timers.set(++count,{run,delay});return count;};globalThis.clearTimeout=id=>timers.delete(id);globalThis.location={pathname:'/org'};
  const state={revision:1,editable:true,curriculum:{title:'测试课',planId:'plan',enabled:true,canConfigure:false},style:{id:'warm-storybook-v1',name:'温暖儿童绘本'},limits:{avatarKB:20,backgroundKB:300},manifest:{activities:{}},slots:[{key:'guest',kind:'avatar',title:'客人',candidates:[],jobs:[],adoptedId:null}]};
  const el=(...args)=>new ViewNode(...args),host=el('main');let reads=0,respond;
  const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),field:(label,name,attrs)=>el('label',{},label,el('input',{name,...attrs})),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),api:async(...args)=>{reads++;return respond?respond(...args):structuredClone(state);}};
  const views=createCourseArtViews(ui);
  return{state,host,timers,get reads(){return reads;},respond:fn=>{respond=fn;},mount:async()=>{cleanup=await views.mount(host,'/art');},tick:async()=>{assert.equal(timers.size,1);const[id,{run}]=timers.entries().next().value;timers.delete(id);await run();}};
}

test('缺少图片不轮询等待自动任务，手动任务仍刷新至完成，协作教师只看到可操作入口',async t=>{
  const f=progressFixture(t);await f.mount();assert.equal(f.reads,1);assert.equal(f.timers.size,0);
  assert.equal(f.host.querySelector('a'),null);assert.match(f.host.textContent,/课程创建者或机构管理员/);
  assert.ok(f.host.querySelectorAll('button').some(b=>b.textContent==='生成图片'));
  f.state.slots[0].jobs=[{id:'job',status:'running'}];await f.mount();assert.equal(f.timers.size,1);assert.match(f.host.textContent,/正在生成并压缩/);
  f.state.slots[0].jobs=[{id:'job',status:'ready'}];f.state.slots[0].candidates=[{id:'candidate',bytes:1000,width:128,height:128}];await f.tick();
  assert.match(f.host.textContent,/采用这张/);assert.equal(f.timers.size,0);
});

test('图片进度短暂失败后延迟恢复，隐藏面板暂停读取，离开页面停止刷新',async t=>{
  const f=progressFixture(t);f.state.slots[0].jobs=[{id:'job',status:'running'}];await f.mount();
  f.respond(()=>{throw Error('synthetic temporary outage');});await f.tick();assert.match(f.host.textContent,/稍后会自动重试/);assert.equal(f.timers.size,1);
  assert.ok([...f.timers.values()][0].delay>3000);f.host.hidden=true;await f.tick();assert.equal(f.reads,2);
  f.host.hidden=false;f.respond(null);await f.tick();assert.equal(f.reads,3);assert.match(f.host.textContent,/进度已恢复更新/);
  Object.defineProperty(f.host,'isConnected',{value:false});await f.tick();assert.equal(f.timers.size,0);assert.equal(f.reads,3);
});

test('重新打开图片面板忽略旧请求的迟到响应，只保留一个刷新任务',async t=>{
  const f=progressFixture(t);f.state.slots[0].jobs=[{id:'job',status:'running'}];await f.mount();let release;f.respond(()=>new Promise(resolve=>{release=resolve;}));const pending=f.tick();
  f.respond(null);f.state.revision=2;f.state.slots[0].title='新课程人物';await f.mount();assert.equal(f.timers.size,1);
  release({...structuredClone(f.state),revision:1,slots:[{...f.state.slots[0],title:'旧课程人物'}]});await pending;
  assert.match(f.host.textContent,/新课程人物/);assert.doesNotMatch(f.host.textContent,/旧课程人物/);assert.equal(f.timers.size,1);
});

test('已失去课程访问权限时停止刷新并显示具体原因',async t=>{
  const f=progressFixture(t);f.state.slots[0].jobs=[{id:'job',status:'running'}];await f.mount();f.respond(()=>{throw Object.assign(Error('课程不存在或无权查看。'),{status:404});});await f.tick();
  assert.equal(f.timers.size,0);assert.match(f.host.textContent,/课程不存在或无权查看/);
});

test('进度请求迟到不会覆盖期间已保存的配图选择',async t=>{
  const f=progressFixture(t);f.state.slots[0].jobs=[{id:'job',status:'running'}];await f.mount();let release;
  const old=structuredClone(f.state);f.respond((_url,options)=>{if(options?.body){f.state.slots[0].skipped=true;return structuredClone(f.state);}return new Promise(resolve=>{release=resolve;});});
  const pending=f.tick();await f.host.querySelectorAll('button').find(b=>b.textContent==='暂不配图').click();
  release(old);await pending;assert.equal(f.host.querySelector('.eyebrow').textContent,'暂不配图');assert.equal(f.timers.size,1);
});
