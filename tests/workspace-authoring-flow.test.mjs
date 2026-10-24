import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuthoringViews} from '../public/workspace-authoring.js';
import {createPublicationViews} from '../public/workspace-publication.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
const el=(...args)=>new ViewNode(...args),text=node=>node.textContent;
function fixture(t,search,respond){
  const previous={document:globalThis.document,window:globalThis.window,location:globalThis.location};
  globalThis.document={addEventListener(){},removeEventListener(){},hidden:false};globalThis.window={addEventListener(){}};globalThis.location={pathname:'/admin',search};
  t.after(()=>{for(const [key,value]of Object.entries(previous))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
  const main=el('main'),calls=[];
  const ui={el,p:(s,className='hint')=>el('p',{class:className},s),button:(label,work,style='secondary')=>el('button',{work,class:style},label),
    field:(label,name,attrs={})=>el('label',{class:'form-field'},label,attrs.choices?el('select',{name},...attrs.choices.map(([value,title])=>el('option',{value},title))):el('input',{name,...attrs})),
    form:(label,fields,work,{canSubmit=()=>true}={})=>{const submit=el('button',{type:'submit'},label);submit.disabled=!canSubmit();return el('form',{work},...fields,submit);},
    section:(label,...children)=>el('section',{class:'section'},el('h2',{},label),...children),heading:(...s)=>el('header',{class:'page-heading'},...s),empty:(...s)=>el('div',{},...s),
    current:()=>({tenant:{id:'org'},membership:{roles:['org_owner']}}),dateText:()=>'',render:async()=>{},notice(){},
    api:async(url,options={})=>{calls.push({url,...options});return respond(url,options);}};
  return{ui,main,calls,button:label=>walkView(main).find(n=>n.tagName==='BUTTON'&&text(n)===label)};
}
const draft=()=>({id:'draft',proposal:syntheticProposal(),review:{ready:true,issues:[],summary:'合成复核'},revision:1,approval:'unreviewed',editable:true,writable:true,previews:[],previewProgress:[{id:'first',title:'教室对话',completed:false}]});
const practice={status:'active',revision:1,title:'教室',response:{text:'What is the robot doing?'},progress:{current:1,total:3},feedback:[],simulation:{}};

test('重开学生体验沿用同一修订的已有预演，返回修改仍聚焦原有输入，不创建付费会话',async t=>{
  let views;t.after(()=>views?.clear());
  const d=draft();d.previews=[{id:'saved',revision:1,activity_id:'first'}];
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?{id:'saved',practiceView:practice}:d);
  views=createAuthoringViews(f.ui);await views.view(f.main);
  const feedback=f.main.querySelector('#authoring-revision-form').querySelector('textarea');feedback.value='保留正在输入的修改要求';feedback.listeners.input();
  await f.button('学生体验').work();
  assert.ok(f.main.querySelector('#authoring-preview').open);assert.match(text(f.main),/What is the robot doing/);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>c.body?.previewId==='saved'&&!c.body?.confirmed));
  await walkView(f.main.querySelector('#authoring-preview')).find(n=>n.tagName==='BUTTON'&&text(n)==='提出修改意见').work();
  assert.equal(document.activeElement,feedback);assert.equal(feedback.value,'保留正在输入的修改要求');assert.equal(f.main.querySelector('#authoring-preview'),null);
  await f.button('学生体验').work();assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>!c.body?.confirmed));
  await walkView(f.main.querySelector('#authoring-preview')).find(n=>n.tagName==='BUTTON'&&text(n)==='重新开始本活动').work();
  assert.match(text(f.main.querySelector('.simulation-header')),/尚未开始/);
  assert.equal(f.main.querySelector('#authoring-preview .learning-main').classList.contains('is-practicing'),false);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>!c.body?.confirmed));
});

test('修改候选在工作台明确显示待采用，课程未形成工作稿时审核按钮不可用',async t=>{
  let views;t.after(()=>views?.clear());
  const j={id:'job',operation:'revise',draftId:'draft',title:'合成修改',status:'reviewable',stage:'review',candidate:syntheticProposal(),diff:[],writable:true};
  const f=fixture(t,'?view=authoring&job=job',()=>j);views=createAuthoringViews(f.ui);await views.view(f.main);
  assert.match(text(f.main.querySelector('.studio-header')),/修改待采用/);assert.doesNotMatch(text(f.main.querySelector('.studio-header')),/待预演确认/);
  assert.ok(f.button('确认采用这次修改'));assert.equal(f.button('审核与发布').disabled,true);
});

test('旧制作轮询的迟到失败不能清除新页面的轮询，慢请求不会重叠',async t=>{
  let views;t.after(()=>views?.clear());
  const originalSet=globalThis.setInterval,originalClear=globalThis.clearInterval,ticks=[],cleared=[];
  globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=id=>cleared.push(id);
  t.after(()=>{globalThis.setInterval=originalSet;globalThis.clearInterval=originalClear;});
  let fail,firstReads=0;
  const f=fixture(t,'?view=authoring&job=old',url=>{
    if(url.endsWith('/old')&&firstReads++>0)return new Promise((_,reject)=>{fail=reject;});
    return{id:url.endsWith('/old')?'old':'new',title:'生成中',status:'queued',stage:'generate',writable:true};
  });views=createAuthoringViews(f.ui);await views.view(f.main);
  const old=ticks[0]();await ticks[0]();assert.equal(firstReads,2);
  location.search='?view=authoring&job=new';f.main.replaceChildren();await views.view(f.main);
  const before=cleared.length;fail(Error('late network failure'));await old;
  assert.equal(cleared.length,before);assert.equal(cleared.includes(2),false);assert.match(text(f.main),/正在生成/);
});

test('审核提交由当前修订的全部预演完成状态控制，不只依赖人工勾选',async t=>{
  const info={state:'unreviewed',capabilities:{edit:true},reviews:[],publications:[]};
  const f=fixture(t,'?view=authoring&draft=draft',()=>info),publication=createPublicationViews(f.ui),d=draft();
  const blocked=await publication.authoringControls(d);
  assert.equal(blocked.querySelector('button[type="submit"]').disabled,true);assert.equal(blocked.querySelector('#course-preview-blocker').hidden,false);
  d.previewProgress[0].completed=true;
  const ready=await publication.authoringControls(d);
  assert.equal(ready.querySelector('button[type="submit"]').disabled,false);assert.equal(ready.querySelector('#course-preview-blocker').hidden,true);
});

test('全部预演完成后的下一步仍显示在制作助手，不能被折叠进历史记录',async t=>{
  let views;t.after(()=>views?.clear());
  const d=draft();d.previewProgress[0].completed=true;
  const f=fixture(t,'?view=authoring&draft=draft',()=>d);views=createAuthoringViews(f.ui);await views.view(f.main);
  assert.match(text(f.main.querySelector('.studio-assistant')),/预演已完成，请提交审核/);
  assert.ok(walkView(f.main.querySelector('.studio-assistant')).some(n=>n.tagName==='BUTTON'&&text(n)==='核对并提交审核'));
});
