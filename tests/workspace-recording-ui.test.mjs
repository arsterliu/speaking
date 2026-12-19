import test from 'node:test';
import assert from 'node:assert/strict';
import {createLearningViews} from '../public/workspace-learning.js';

class Node {
  constructor(tag,attrs={},...children){this.tagName=tag.toUpperCase();this.attrs={...attrs};this.dataset={};Object.assign(this,attrs);this.children=[];this.append(...children);this.classList={add(){},toggle(){},contains:name=>(this.class??'').split(' ').includes(name)};}
  append(...nodes){for(const node of nodes.flat(Infinity).filter(n=>n!=null&&n!==false)){if(node instanceof Node)node.parent=this;this.children.push(node);}}
  prepend(...nodes){const previous=this.children;this.children=[];this.append(...nodes,...previous);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  insertBefore(node,before){this.children.splice(this.children.indexOf(before),0,node);}
  addEventListener(name,work){(this.listeners??={})[name]=work;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
  get isConnected(){return this.tagName==='MAIN'||Boolean(this.parent?.isConnected);}
  click(){return (this.listeners?.click??this.onclick??this.work)?.();}
  showModal(){this.open=true;}
  focus(){document.activeElement=this;}
  contains(node){return walk(this).includes(node);}
  matches(selector){return selector===':disabled'?Boolean(this.disabled):matches(this,selector);}
  setAttribute(k,v){this.attrs[k]=v;}
  get options(){return this.children.filter(n=>n?.tagName==='OPTION');}
  get elements(){return Object.fromEntries(walk(this).filter(n=>n.name).map(n=>[n.name,n]));}
  get lastChild(){return this.children.at(-1);}
  querySelectorAll(selector){return walk(this).slice(1).filter(n=>matches(n,selector));}
  querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
  closest(selector){return matches(this,selector)?this:this.parent?.closest(selector)??null;}
}
function walk(node){return node instanceof Node?[node,...node.children.flatMap(walk)]:[];}
function matches(node,selector){
  if(selector==='.panel-header p')return node.tagName==='P';
  if(selector.startsWith('.'))return (node.class??'').split(' ').includes(selector.slice(1));
  const tag=/^[a-z][a-z0-9]*/iu.exec(selector)?.[0],type=/\[type=([^\]]+)\]/u.exec(selector)?.[1];
  return (!tag||node.tagName===tag.toUpperCase())&&(!type||node.type===type);
}
const el=(...args)=>new Node(...args);
const text=node=>node instanceof Node?node.textContent??node.children.map(text).join(' '):String(node??'');
const controls=(root,tag='button')=>walk(root).filter(n=>n.tagName===tag.toUpperCase()).map(text);
const originalEnvironment={document:globalThis.document,window:globalThis.window,location:globalThis.location};
function fixture(t,{path='/org',search='',serviceAvailable=true,respond}){
  const documentEvents=new Map(),windowEvents=new Map();
  const add=(events,name,fn)=>events.set(name,[...(events.get(name)??[]),fn]);
  globalThis.document={title:'',hidden:false,addEventListener:(name,fn)=>add(documentEvents,name,fn),removeEventListener:(name,fn)=>documentEvents.set(name,(documentEvents.get(name)??[]).filter(f=>f!==fn)),querySelector:selector=>selector==='#app'?root:root.querySelector(selector)};globalThis.window={addEventListener:(name,fn)=>add(windowEvents,name,fn)};globalThis.location={pathname:path,search};
  t.after(()=>{for(const [key,value]of Object.entries(originalEnvironment))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
  const calls=[],root=el('main'),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work,style)=>el('button',{work,class:style},s),
    field:(label,name,attrs={})=>el('label',{class:'form-field'},label,attrs.choices?el('select',{name},...attrs.choices.map(([value,title])=>el('option',{value},title))):el('input',{name,...attrs})),
    form:(label,fields,work)=>el('form',{work},...fields,el('button',{type:'submit'},label)),
    section:(title,...nodes)=>el('section',{},el('h2',{},title),...nodes),heading:(...s)=>el('header',{},...s),empty:(...s)=>el('div',{},...s),dateText:()=>'',
    current:()=>({tenant:{id:'alpha',name:'合成机构'},membership:{roles:['org_owner']},serviceAvailable}),render:async()=>{},notice(){},
    api:async(url,options={})=>{calls.push([url,options.method??'GET']);return respond(url);}};
  return {root,ui,calls,emitDocument:async(name,event={})=>{for(const fn of documentEvents.get(name)??[])await fn(event);},emitWindow:async(name,event={})=>{for(const fn of windowEvents.get(name)??[])await fn(event);}};
}

test('仿真录音拒绝后错误在操作区可见，重试可录音，状态变化保留情境节点且取消不发送',async t=>{
  let learning;t.after(()=>learning?.clear());
  const descriptors=new Map(['navigator','MediaRecorder','isSecureContext'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor] of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  let denied=true,micRequests=0,stopped=false,submissions=0;
  const track=new EventTarget();track.stop=()=>{stopped=true;};
  class Recorder{static isTypeSupported(){return true;}constructor(_,options){this.mimeType=options.mimeType;this.state='inactive';}start(){this.state='recording';}stop(){this.state='inactive';this.onstop?.();}}
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>{micRequests++;if(denied)throw new DOMException('denied','NotAllowedError');return{getTracks:()=>[track]};}}}});
  Object.defineProperty(globalThis,'MediaRecorder',{configurable:true,value:Recorder});Object.defineProperty(globalThis,'isSecureContext',{configurable:true,value:true});
  const f=fixture(t,{path:'/admin',respond:()=>null});
  f.ui.notice=()=>assert.fail('录音错误不能只显示在弹窗外的全局提示区');
  learning=createLearningViews(f.ui);
  const state={status:'active',revision:1,title:'合成课程',activityTitle:'问候',response:{text:'Hi!'},progress:{current:1,total:1},stepLabels:['问好'],instruction:'向客人问好',feedback:[]};
  await learning.practice(f.root,async path=>{if(path.endsWith('/submit'))submissions++;return path.endsWith('/access')?{}:state;},'synthetic',false,false,{simulation:true});
  const portrait=walk(f.root).find(n=>n.class==='partner-portrait'),rail=walk(f.root).find(n=>n.class==='practice-rail');
  const record=()=>walk(f.root).find(n=>n.tagName==='BUTTON'&&n.dataset.focus==='record');
  await record().work();
  const controlsNode=walk(f.root).find(n=>n.class==='practice-controls'),error=walk(controlsNode).find(n=>n.class==='recording-error');
  assert.ok(error,'麦克风失败必须在当前录音操作区显示');assert.equal(error.role,'alert');assert.match(text(error),/麦克风未获允许/);
  assert.ok(walk(error).some(n=>n.tagName==='A'&&n.href.startsWith('/device-check')));
  assert.equal(walk(f.root).find(n=>n.class==='partner-portrait'),portrait);assert.equal(walk(f.root).find(n=>n.class==='practice-rail'),rail);
  denied=false;await record().work();
  assert.match(text(f.root.querySelector('.practice-clock')),/0 \/ 30 秒/);
  assert.equal(f.root.querySelector('.practice-session-menu'),null,'录音时不展示离开练习的操作');
  assert.match(text(record()),/说完了，发送/);assert.equal(walk(f.root).some(n=>n.class==='recording-error'),false);assert.equal(micRequests,2);
  assert.equal(walk(f.root).find(n=>n.class==='partner-portrait'),portrait);
  await walk(f.root).find(n=>n.tagName==='BUTTON'&&n.dataset.focus==='cancel-record').work();
  assert.equal(stopped,true);assert.equal(submissions,0);assert.match(text(record()),/点击开始说话/);
  assert.equal(f.root.querySelector('.practice-clock'),null);
});

test('预演查询临时限流保留对话和输入、退避后恢复，不重发提交；失去权限才显示紧凑暂停卡',async t=>{
  let learning;t.after(()=>learning?.clear());
  const oldInterval=globalThis.setInterval,oldClear=globalThis.clearInterval,oldNow=Date.now;
  let tick,clock=10000,cleared=0;
  globalThis.setInterval=fn=>{tick=fn;return 1;};globalThis.clearInterval=()=>{cleared++;};Date.now=()=>clock;
  t.after(()=>{globalThis.setInterval=oldInterval;globalThis.clearInterval=oldClear;Date.now=oldNow;});
  const f=fixture(t,{path:'/admin',respond:()=>null});learning=createLearningViews(f.ui);
  const state={status:'active',revision:1,title:'原有课程',response:{text:'Hi!'},progress:{current:1,total:1},feedback:[]};
  let mode='limited',reads=0,writes=0;
  await learning.practice(f.root,async(path,options={})=>{
    if(options.method==='POST')writes++;
    if(path.endsWith('/access')){reads++;if(mode!=='ok')throw Object.assign(Error(mode==='limited'?'操作较频繁，请稍后再试。':'当前身份不可继续'),{status:mode==='limited'?429:403});return{};}
    return state;
  },'existing',false,false,{simulation:true,onReturn:()=>{}});
  const portrait=walk(f.root).find(n=>n.class==='partner-portrait');
  assert.equal(walk(f.root).some(n=>n.tagName==='INPUT'),false);
  await tick();assert.equal(reads,1);assert.equal(cleared,0);assert.equal(walk(f.root).find(n=>n.class==='partner-portrait'),portrait);
  assert.match(text(f.root),/Hi!/);assert.doesNotMatch(text(f.root),/练习已暂停/);assert.ok(walk(f.root).some(n=>n.class==='practice-connection'));
  assert.equal(walk(f.root).some(n=>n.tagName==='INPUT'),false);
  await tick();assert.equal(reads,1,'退避期间不继续轮询');
  clock+=10000;mode='ok';await tick();assert.equal(reads,2);assert.equal(writes,0);assert.equal(walk(f.root).some(n=>n.class==='practice-connection'),false);
  mode='forbidden';await tick();assert.ok(cleared>0);assert.match(text(f.root),/练习已暂停/);assert.ok(walk(f.root).some(n=>n.class==='practice-recovery'));
});

test('慢速状态检查不重叠，服务暂时失败也保留场景并只重试读取',async t=>{
  let learning;t.after(()=>learning?.clear());
  const oldInterval=globalThis.setInterval,oldClear=globalThis.clearInterval,oldNow=Date.now;
  let tick,clock=10000;
  globalThis.setInterval=fn=>{tick=fn;return 1;};globalThis.clearInterval=()=>{};Date.now=()=>clock;
  t.after(()=>{globalThis.setInterval=oldInterval;globalThis.clearInterval=oldClear;Date.now=oldNow;});
  const f=fixture(t,{path:'/admin',respond:()=>null});learning=createLearningViews(f.ui);
  const state={status:'active',revision:1,title:'已保存的课',response:{text:'Hello'},progress:{current:1,total:1},feedback:[]};
  let release,reads=0,writes=0;
  await learning.practice(f.root,async(path,options={})=>{
    if(options.method==='POST')writes++;
    if(path.endsWith('/access')){reads++;if(reads===1)return new Promise((_,reject)=>{release=reject;});return{};}
    return state;
  },'existing',false,false,{simulation:true});
  const pending=tick();await tick();assert.equal(reads,1,'一次检查未返回时不再启动下一次');
  release(Object.assign(Error('temporary failure'),{status:503}));await pending;
  assert.match(text(f.root),/Hello/);assert.doesNotMatch(text(f.root),/练习已暂停/);
  clock+=10000;await tick();assert.equal(reads,2);assert.equal(writes,0);assert.equal(walk(f.root).some(n=>n.class==='practice-connection'),false);
});

test('关闭预演后迟到的初次加载不得重建场景或启动后台轮询',async t=>{
  let learning;t.after(()=>learning?.clear());
  const oldInterval=globalThis.setInterval,oldClear=globalThis.clearInterval;let polls=0,release;
  globalThis.setInterval=()=>{polls++;return 1;};globalThis.clearInterval=()=>{};
  t.after(()=>{globalThis.setInterval=oldInterval;globalThis.clearInterval=oldClear;});
  const f=fixture(t,{path:'/admin',respond:()=>null});learning=createLearningViews(f.ui);
  const loading=learning.practice(f.root,()=>new Promise(resolve=>{release=resolve;}),'late',false,false,{simulation:true});
  learning.clear();release({status:'active',revision:1,response:{text:'Late reply'},progress:{current:1,total:1},feedback:[]});await loading;
  assert.equal(polls,0);assert.equal(f.root.children.length,0);
});

test('提交失败和随后查询失败不冒充结束，错误留在仿真内且不自动重发输入',async t=>{
  let learning;t.after(()=>learning?.clear());
  const f=fixture(t,{path:'/admin',respond:()=>null});f.ui.notice=()=>assert.fail('操作错误必须保留在仿真内部');learning=createLearningViews(f.ui);
  const state={status:'active',revision:1,title:'原课',response:{text:'Hi!'},progress:{current:1,total:1},feedback:[]};
  let initial=true,writes=0;
  await learning.practice(f.root,async(path,options={})=>{
    if(initial){initial=false;return state;}
    if(options.method==='POST')writes++;
    throw Object.assign(Error('ASR HTTP 503 provider-secret'),{status:503});
  },'existing',false,false,{simulation:true});
  await walk(f.root).find(n=>n.dataset.focus==='tutor-mode').work();
  await walk(f.root).find(n=>n.dataset.focus==='help-keyword').work();
  assert.equal(writes,1);assert.match(text(f.root),/老师的提示还没准备好/);assert.doesNotMatch(text(f.root),/ASR|HTTP|provider-secret/);assert.doesNotMatch(text(f.root),/这次练习回顾|本次练习已结束/);
  assert.ok(walk(f.root).some(n=>n.class==='recording-error practice-action-error'&&n.role==='alert'));
  assert.ok(controls(f.root).some(label=>label.includes('点击说出问题')));
});

test('学生模式切后台遮住旧内容，返回只校验身份并读取原会话，不刷新、不写入、不自动播放',async t=>{
  let learning;t.after(()=>learning?.clear());
  let resumed=false,contextAllowed=true,contextReads=0;
  const state=()=>({status:'active',revision:resumed?2:1,title:'原课',response:{text:resumed?'Saved reply':'Hi!',...(resumed?{audioUrl:'/reply-audio'}:{})},progress:{current:1,total:1},feedback:[]});
  const f=fixture(t,{path:'/station',search:'?session=existing',respond:url=>{
    if(url==='/api/station/context'){contextReads++;if(!contextAllowed)throw Object.assign(Error('expired'),{status:403});return{student:{displayName:'合成学生'},csrf:'csrf',expiresAt:Date.now()+60000};}
    if(url.endsWith('/tasks'))return{preview:false};
    if(url.endsWith('/sessions/existing'))return state();
    assert.fail(`不应读取音频或其他路径：${url}`);
  }});
  let renders=0;f.ui.render=async()=>{renders++;await learning.station();};learning=createLearningViews(f.ui);
  await learning.station();assert.match(text(f.root),/Hi!/);
  document.hidden=true;await f.emitDocument('visibilitychange');
  assert.doesNotMatch(text(f.root),/合成学生|Hi!/);assert.match(text(f.root),/确认身份/);
  resumed=true;document.hidden=false;await f.emitDocument('visibilitychange');await f.emitWindow('pageshow',{persisted:true});
  assert.equal(renders,1);assert.equal(contextReads,2);assert.match(text(f.root),/Saved reply/);
  assert.ok(f.calls.every(([,method])=>method==='GET'));
  document.hidden=true;await f.emitDocument('visibilitychange');contextAllowed=false;
  const before=f.calls.filter(([url])=>url.endsWith('/sessions/existing')).length;
  document.hidden=false;await f.emitDocument('visibilitychange');
  assert.equal(f.calls.filter(([url])=>url.endsWith('/sessions/existing')).length,before,'身份失效时不读取练习');
  assert.doesNotMatch(text(f.root),/Saved reply|合成学生/);assert.ok(controls(f.root).includes('重新连接'));
});

test('更新进度首次失败后仍可重试，恢复已有对话，全程不重发原操作或下载音频',async t=>{
  let learning;t.after(()=>learning?.clear());
  const f=fixture(t,{path:'/admin',respond:()=>null});learning=createLearningViews(f.ui);
  const state={status:'active',revision:1,title:'原课',response:{text:'Hi!'},progress:{current:1,total:1},feedback:[]};
  let reads=0,writes=0,recovered=false;
  await learning.practice(f.root,async(path,options={})=>{
    if(options.method==='POST'){writes++;throw Object.assign(Error('network'),{status:503});}
    if(path==='sessions/existing'){
      reads++;if(reads>1&&!recovered)throw Object.assign(Error('network'),{status:503});
      return recovered?{...state,revision:2,response:{text:'Saved reply',audioUrl:'/reply-audio'}}:state;
    }
    assert.fail(`意外请求：${path}`);
  },'existing',false,false,{simulation:true});
  await walk(f.root).find(n=>n.dataset.focus==='tutor-mode').work();
  await walk(f.root).find(n=>n.dataset.focus==='help-keyword').work();
  assert.match(text(f.root),/不会自动重发录音/);
  await walk(f.root).find(n=>n.dataset.focus==='update-progress').work();
  assert.match(text(f.root),/暂时无法打开/);
  recovered=true;await walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)==='更新进度').work();
  assert.equal(writes,1);assert.match(text(f.root),/Saved reply/);assert.equal(reads,4);
});

test('长时间等待可主动更新，旧提交迟到时不覆盖新进度，也不重复操作',async t=>{
  let learning;t.after(()=>learning?.clear());
  const f=fixture(t,{path:'/admin',respond:()=>null});learning=createLearningViews(f.ui);
  const originalTimeout=globalThis.setTimeout,originalClear=globalThis.clearTimeout;let timeout;
  globalThis.setTimeout=(fn,ms)=>{assert.equal(ms,15000);timeout=fn;return 1;};globalThis.clearTimeout=()=>{};
  t.after(()=>{globalThis.setTimeout=originalTimeout;globalThis.clearTimeout=originalClear;});
  const state={status:'active',revision:1,title:'原课',response:{text:'Hi!'},progress:{current:1,total:1},feedback:[]};
  let release,writes=0,reads=0;
  await learning.practice(f.root,async(path,options={})=>{
    if(options.method==='POST'){writes++;return new Promise(resolve=>{release=resolve;});}
    reads++;return reads===1?state:{...state,revision:2,response:{text:'最新进度'}};
  },'existing',false,false,{simulation:true});
  await walk(f.root).find(n=>n.dataset.focus==='tutor-mode').work();
  const pending=walk(f.root).find(n=>n.dataset.focus==='help-keyword').work();
  assert.match(text(f.root),/正在等待回应/);timeout();assert.match(text(f.root),/等待比平时久/);
  await walk(f.root).find(n=>n.dataset.focus==='update-progress').work();
  release({...state,response:{text:'过时回复'}});await pending;
  assert.equal(writes,1);assert.match(text(f.root),/最新进度/);assert.doesNotMatch(text(f.root),/过时回复/);
});

