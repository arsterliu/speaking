import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuthoringViews} from '../public/workspace-authoring.js';
import {createPublicationViews} from '../public/workspace-publication.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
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

test('课程制作首页直接提供整门课程与配图设置，不藏在批量制作折叠区',async t=>{
  const f=fixture(t,'?view=authoring',url=>url.endsWith('/authoring-batches')?{groups:[{curriculumId:'curriculum',title:'家访课程',current:{id:'plan',status:'saved',lessonCount:1},history:[]}]}:{courses:[],writable:true}),views=createAuthoringViews(f.ui);t.after(()=>views.clear());
  await views.view(f.main);assert.ok(f.button('配图设置'));const settings=f.button('配图设置');assert.equal(settings.closest('details'),null);assert.match(f.main.textContent,/整门课程/);assert.doesNotMatch(f.main.textContent,/按教材规划与批量制作/);assert.equal(f.calls.filter(c=>c.method==='PUT'||c.method==='POST').length,0);
});
const practice={status:'active',revision:1,title:'教室',response:{text:'What is the robot doing?'},progress:{current:1,total:3},feedback:[],simulation:{}};

test('制作轮询在原位置更新步骤与候选数量，断线提示保留真实进度',async t=>{
 const set=globalThis.setInterval,clear=globalThis.clearInterval,ticks=[];globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=()=>{};
 t.after(()=>{globalThis.setInterval=set;globalThis.clearInterval=clear;});
 let stage='generate',failed=false;
 const f=fixture(t,'?view=authoring&job=progress',()=>{if(failed)throw Error('offline');return{id:'progress',status:'running',stage,progress:{observedAt:'2026-11-03T01:02:00Z',activityCount:stage==='review'?2:0},writable:true};});
 const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);const board=f.main.querySelector('.authoring-progress');assert.match(board.textContent,/正在生成课程/);
 stage='review';await ticks[0]();assert.equal(f.main.querySelector('.authoring-progress'),board);assert.match(board.textContent,/正在检查与复核/);assert.match(board.textContent,/已保存 2 个活动/);
 failed=true;await ticks[0]();assert.equal(f.main.querySelector('.authoring-progress'),board);assert.match(board.textContent,/最近确认的进度/);assert.match(board.textContent,/已保存 2 个活动/);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('中断后直接提供继续尝试，用量未返回不会要求用户手填数字来解锁',async t=>{
 const j={id:'job',operation:'revise',draftId:'draft',status:'unknown',stage:'generate',understanding:{summary:'已理解',facts:[],questions:[],assumptions:[]},writable:true,diagnostic:{kind:'timeout'},models:{savedAvailable:true,missing:[]},budget:{used:70,charged:50070,reserved:50000,remaining:449930,limit:500000,unresolved:1}};
 const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
 assert.match(text(f.main),/超过等待上限/);assert.ok(f.button('继续尝试'));assert.doesNotMatch(text(f.main),/核实课程制作用量|核实后才能继续|核实 token 用量/);
 assert.ok(walkView(f.main).some(n=>n.tagName==='A'&&text(n)==='返回原工作稿'));assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('统一修改入口以最新候选为基础，取消不提交，确认后沿原任务改变范围',async t=>{
  const d=draft(),candidate={id:'latest',draftId:d.id,operation:'revise',status:'needs_revision',targetActivity:'first',candidate:syntheticProposal(),review:{ready:false,issues:['最新方案角色待核对']},writable:true};
  candidate.candidate.activities.push({...structuredClone(candidate.candidate.activities[0]),id:'second',title:'候选新增活动'});
  const f=fixture(t,'?view=authoring&draft=draft',url=>url.endsWith('/drafts/draft')?d:url.endsWith('/authoring')?{jobs:[candidate]}:candidate);document.body=f.main;
  let destination;location.assign=url=>{destination=url;};const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  const compose=f.main.querySelector('.studio-compose'),form=compose.querySelector('form');
  assert.equal(f.main.querySelectorAll('.studio-compose').length,1);assert.equal(f.main.querySelector('.studio-handoff'),null);
  assert.match(text(f.main.querySelector('.studio-assistant')),/最新方案角色待核对/);assert.doesNotMatch(text(f.main),/告诉助手怎么改/);
  assert.ok(form.querySelector('select').options.some(o=>o.value==='second'));
  const input={reviewHandling:'custom',feedback:'只调整新增活动',targetActivity:'second'};
  let pending=form.work(input);walkView(f.main.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='取消').click();await pending;
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
  pending=form.work(input);walkView(f.main.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='生成修改候选').click();await pending;
  const writes=f.calls.filter(c=>c.method==='POST');assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/platform/authoring/latest/resume');
  assert.equal(writes[0].body.targetActivity,'second');assert.match(writes[0].body.feedback,/只调整新增活动/);assert.equal(writes[0].body.retryConfirmed,true);assert.match(destination,/job=latest/);
});

test('已有运行中或待采用候选时不再提供旧稿修改表单，额度不足时统一入口禁用',async t=>{
  for(const status of ['queued','running','reviewable','needs_revision']){
    const d=draft(),candidate={id:'latest',draftId:d.id,operation:'revise',status,candidate:syntheticProposal(),review:{ready:false,issues:['待核对']},budget:{used:100,limit:100}};
    const f=fixture(t,'?view=authoring&draft=draft',url=>url.endsWith('/drafts/draft')?d:url.endsWith('/authoring')?{jobs:[candidate]}:candidate),views=createAuthoringViews(f.ui);
    try{await views.view(f.main);const form=f.main.querySelector('#authoring-revision-form');
      if(status==='needs_revision')assert.equal(form.querySelector('button[type=submit]').disabled,true);else assert.equal(form,null);
      assert.ok(walkView(f.main).some(n=>n.tagName==='A'&&n.href.includes('job=latest')));assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
    }finally{views.clear();}
  }
});

test('重新打开工作稿保留处理方式和输入，不改变单选项的值',async t=>{
  const d=draft();d.review={ready:false,issues:['请核对角色']};
  const f=fixture(t,'?view=authoring&draft=draft',url=>url.endsWith('/authoring')?{jobs:[]}:d),views=createAuthoringViews(f.ui);t.after(()=>views.clear());
  await views.view(f.main);let form=f.main.querySelector('#authoring-revision-form');
  const custom=form.querySelector('input[value=custom]');custom.checked=true;custom.dispatchEvent(new Event('change'));custom.dispatchEvent(new Event('input'));
  const note=form.querySelector('textarea');note.value='保留客人的角色';note.dispatchEvent(new Event('input'));
  f.main.replaceChildren();await views.view(f.main);form=f.main.querySelector('#authoring-revision-form');
  const radios=form.querySelectorAll('input[type=radio]');assert.deepEqual(radios.map(r=>r.value),['fix','keep','custom']);assert.deepEqual(radios.map(r=>r.checked),[false,false,true]);
  assert.equal(form.querySelector('textarea').value,'保留客人的角色');assert.equal(form.querySelector('textarea').disabled,false);assert.equal(form.querySelector('textarea').required,true);
});

test('完整情境预演先选角色，分别显示覆盖进度，开始请求携带用户选定角色',async t=>{
  let views;t.after(()=>views?.clear());const d=draft(),pkg=visitingScene();
  d.proposal.activities[0].package=pkg;d.proposal.activities[0].title=pkg.title;d.proposal.samples=[];
  d.previewProgress[0].roles=pkg.roles.map(r=>({...r,completed:r.id==='host',verifiedPreviewId:r.id==='host'?'host-passed':null}));
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?(options.method==='POST'?{id:'guest-new',practiceView:practice}:{ready:true,pronunciation:false,notice:'测试用量'}):d);
  views=createAuthoringViews(f.ui);await views.view(f.main);
  assert.match(text(f.main),/主人 · 已验证/);assert.match(text(f.main),/客人 · 待预演/);
  await f.button('学生体验').work();const picker=f.main.querySelector('.scene-role-picker'),cards=picker.querySelectorAll('.scene-role-card'),start=walkView(picker).find(n=>n.tagName==='BUTTON'&&text(n)==='预演这个角色');
  assert.equal(picker.classList.contains('authoring-simulation'),false);assert.equal(cards.length,3);assert.equal(start.disabled,true);assert.equal(f.calls.filter(c=>c.url.endsWith('/preview')).length,0);
  await cards.find(n=>text(n).includes('客人')).work();assert.equal(start.disabled,false);assert.equal(cards.filter(n=>n.getAttribute('aria-pressed')==='true').length,1);await start.work();
  assert.equal(f.calls.some(c=>c.body?.confirmed),false);
  await f.button('开始仿真验证').work();
  const call=f.calls.find(c=>c.body?.confirmed);assert.equal(call.body.roleId,'guest');assert.equal(call.body.previewId,undefined);assert.notEqual(call.body.requestId,undefined);
});

test('从历史记录重开完整情境，再次开始仍沿用该记录的角色，不会丢失选角',async t=>{
  let views;t.after(()=>views?.clear());const d=draft();d.proposal.activities[0].package=visitingScene();
  d.previews=[{id:'guest-old',revision:1,activity_id:'first',roleId:'guest'}];
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?(options.method==='POST'?{id:'guest-old',practiceView:{...practice,learnerRoleId:'guest'}}:{ready:true,pronunciation:false,notice:'测试用量'}):d);
  views=createAuthoringViews(f.ui);await views.view(f.main);await f.button('查看这次预演').work();
  assert.equal(f.main.querySelector('.scene-role-picker'),null);await f.button('重新开始本活动').work();await f.button('开始仿真验证').work();
  assert.equal(f.calls.find(c=>c.body?.confirmed).body.roleId,'guest');
});

test('重开学生体验沿用已有预演，原地记录问题保留原修改要求且不创建付费会话',async t=>{
  let views;t.after(()=>views?.clear());
  const d=draft();d.previews=[{id:'saved',revision:1,activity_id:'first'}];
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?{id:'saved',practiceView:practice}:d);
  views=createAuthoringViews(f.ui);await views.view(f.main);
  assert.ok(f.main.querySelector('.course-review-task').children.some(n=>n.class==='course-english studio-partner-entry'&&text(n).includes('What is the robot doing?')),'伙伴开场应与学生范本并排可见，不藏在折叠区域');
  const feedback=f.main.querySelector('#authoring-revision-form').querySelector('textarea');feedback.value='保留正在输入的修改要求';feedback.listeners.input();
  await f.button('学生体验').work();
  assert.ok(f.main.querySelector('#authoring-preview').open);assert.match(text(f.main),/What is the robot doing/);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>c.body?.previewId==='saved'&&!c.body?.confirmed));
  await walkView(f.main.querySelector('#authoring-preview')).find(n=>n.tagName==='BUTTON'&&text(n)==='提出修改意见').work();
  assert.equal(feedback.value,'保留正在输入的修改要求');assert.ok(f.main.querySelector('#authoring-preview').open);
  const notes=f.main.querySelector('.simulation-notes');assert.equal(notes.hidden,false);
  await notes.querySelector('form').work({previewNote:'请保留当前人物归属，调整问候顺序。'});
  assert.match(feedback.value,/保留正在输入的修改要求.*\n.*预演问题.*\n建议：请保留当前人物归属/s);
  assert.ok(f.main.querySelector('#authoring-preview').open);assert.match(notes.textContent,/已记入待提交/);
  await walkView(f.main.querySelector('#authoring-preview')).find(n=>n.tagName==='BUTTON'&&text(n)==='返回课程确认').work();
  assert.equal(f.main.querySelector('#authoring-preview'),null);
  await f.button('学生体验').work();assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>!c.body?.confirmed));
  await walkView(f.main.querySelector('#authoring-preview')).find(n=>n.tagName==='BUTTON'&&text(n)==='重新开始本活动').work();
  assert.match(text(f.main.querySelector('.simulation-header')),/尚未开始/);
  assert.equal(f.main.querySelector('#authoring-preview .learning-main').classList.contains('is-practicing'),false);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>!c.body?.confirmed));
});

test('预演内查看整课与当前活动，开关侧栏保留录音、输入和同一会话，回复更新后课程内容仍在',async t=>{
  let views;t.after(()=>views?.clear());
  const descriptors=new Map(['navigator','MediaRecorder','isSecureContext'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor]of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  let recorder,stops=0;
  const track=new EventTarget();track.stop=()=>{stops++;};
  class Recorder{static isTypeSupported(){return true;}constructor(_,options){recorder=this;this.mimeType=options.mimeType;this.state='inactive';}start(){this.state='recording';}stop(){this.state='inactive';this.onstop?.();}}
  for(const [key,value]of Object.entries({navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[track]})}},MediaRecorder:Recorder,isSecureContext:true}))Object.defineProperty(globalThis,key,{configurable:true,value});
  const d=draft();d.previews=[{id:'saved',revision:1,activity_id:'first'}];
  d.proposal.activities.push({...structuredClone(d.proposal.activities[0]),id:'second',title:'另一个活动'});
  const proposal=structuredClone(d.proposal);
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?{id:'saved',practiceView:options.body?.action==='submit'?{...practice,revision:2,response:{text:'Next reply'}}:practice}:d);
  views=createAuthoringViews(f.ui);await views.view(f.main);await f.button('学生体验').work();
  const dialog=f.main.querySelector('#authoring-preview'),host=dialog.querySelector('.learning-main'),panel=dialog.querySelector('.simulation-content');
  const toggle=walkView(dialog.querySelector('.simulation-header')).find(n=>n.tagName==='BUTTON'&&text(n)==='课程内容');
  assert.ok(toggle);assert.equal(panel.hidden,true);assert.equal(toggle.getAttribute('aria-controls'),panel.id);
  const input=host.querySelector('input');input.value='尚未发送的表达';input.listeners.input();
  await walkView(host).find(n=>n.dataset.focus==='record').work();assert.equal(recorder.state,'recording');
  const controls=host.querySelector('.practice-controls'),requests=f.calls.length;
  await toggle.work();assert.equal(panel.hidden,false);assert.equal(toggle.getAttribute('aria-expanded'),'true');
  assert.equal(host.querySelector('.practice-controls'),controls);assert.equal(recorder.state,'recording');assert.equal(stops,0);assert.equal(f.calls.length,requests);
  assert.match(text(panel),/当前预演活动/);assert.match(text(panel),/整课目标与说明/);assert.match(text(panel),/其他活动 · 另一个活动/);
  const task=d.proposal.activities[0].package.tasks[0];
  for(const value of [d.proposal.description,d.proposal.objectives[0],task.contextZh,task.learnerRoleZh,task.partnerRoleZh,task.entryText,task.goals[0].help.keyword,task.goals[0].help.starter,task.goals[0].help.example])assert.ok(text(panel).includes(value),value);
  await walkView(panel).find(n=>n.tagName==='BUTTON'&&text(n)==='收起课程内容').work();assert.equal(panel.hidden,true);assert.equal(document.activeElement,toggle);
  assert.equal(recorder.state,'recording');assert.equal(f.calls.length,requests);assert.equal(host.querySelector('.practice-controls'),controls);
  await walkView(host).find(n=>n.dataset.focus==='cancel-record').work();assert.equal(host.querySelector('input').value,'尚未发送的表达');
  await toggle.work();const content=panel.firstChild??panel.children[0];await host.querySelector('form').work({text:'Hello'});
  assert.match(text(host),/Next reply/);assert.equal(panel.hidden,false);assert.equal(panel.children[0],content);assert.equal(dialog.querySelector('.learning-main'),host);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>c.body?.previewId==='saved'&&!c.body?.confirmed));assert.deepEqual(d.proposal,proposal);
});

test('历史预演的只读课程也可在预演内核对内容，不出现修改表单',async t=>{
  let views;t.after(()=>views?.clear());
  const d=draft();d.editable=false;d.writable=false;d.previews=[{id:'saved',revision:1,activity_id:'first'}];
  const f=fixture(t,'?view=authoring&draft=draft',url=>url.endsWith('/preview')?{id:'saved',practiceView:practice}:d);
  views=createAuthoringViews(f.ui);await views.view(f.main);await f.button('查看这次预演').work();
  const dialog=f.main.querySelector('#authoring-preview');await walkView(dialog).find(n=>n.tagName==='BUTTON'&&text(n)==='课程内容').work();
  const panel=dialog.querySelector('.simulation-content');assert.equal(panel.hidden,false);assert.match(text(panel),/学生表达范本/);assert.equal(panel.querySelector('form'),null);
});

test('空的重练不会掩盖已通过记录，角色突出显示，原完成记录可直接回看成果和建议',async t=>{
  let views;t.after(()=>views?.clear());
  const d=draft();d.previews=[{id:'restarted',revision:1,activity_id:'first'},{id:'passed',revision:1,activity_id:'first'}];
  d.previewProgress[0]={...d.previewProgress[0],completed:true,verifiedPreviewId:'passed'};
  const taskView={learnerRoleZh:'主人',partnerRoleZh:'客人',roleTransitionZh:null};
  const goals=[{id:'welcome',title:'迎接客人',completed:false,evidence:[],help:0}];
  const stopped={...practice,status:'stopped',taskView,completionEvidence:goals,outcome:{spoken:0,written:0},simulation:{speechOutput:true}};
  const passed={...stopped,status:'completed',taskComplete:true,completionEvidence:[{...goals[0],completed:true,evidence:[{text:'Welcome!',inputMode:'audio'}],help:1}],outcome:{spoken:1,help:1},simulation:{complete:true,interaction:true,speechInput:true,speechOutput:true,pronunciation:true}};
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?{id:options.body.previewId,practiceView:options.body.previewId==='passed'?passed:stopped}:d);
  views=createAuthoringViews(f.ui);await views.view(f.main);await f.button('学生体验').work();
  let dialog=f.main.querySelector('#authoring-preview');assert.match(text(dialog.querySelector('.simulation-coverage')),/本次预演已结束.*本活动已通过验证/);
  const identity=dialog.querySelector('.practice-stage>.practice-identity');assert.match(text(identity),/学生扮演 主人/);assert.match(text(identity),/AI 可扮演 客人/);
  assert.match(text(dialog.querySelector('.preview-report')),/没有提交表达/);assert.equal(dialog.querySelector('.practice-stage>.partner-scene'),null,'结束回顾不再以无关的开场白占据主区');
  await walkView(dialog).find(n=>n.tagName==='BUTTON'&&text(n)==='查看已通过的预演').work();
  dialog=f.main.querySelector('#authoring-preview');assert.match(text(dialog.querySelector('.simulation-coverage')),/本次验证已通过/);
  assert.equal(dialog.querySelector('.simulation-coverage').dataset.state,'passed');
  const review=dialog.querySelector('.preview-report');assert.match(text(review),/已观察到的表现.*Welcome!.*制作与审核关注点.*独立/);assert.equal(review.querySelectorAll('details').length,0);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>!c.body.confirmed),'回看通过记录不新建付费会话');
  const compose=f.main.querySelector('#authoring-revision-form').querySelector('textarea');compose.value='保留原有修改要求';
  await walkView(review).find(n=>n.tagName==='BUTTON'&&text(n)==='目标证据').work();
  await walkView(review).find(n=>n.tagName==='BUTTON'&&text(n)==='针对此目标提出修改').work();
  assert.match(compose.value,/保留原有修改要求.*\n.*活动.*迎接客人/s);assert.equal(f.main.querySelector('#authoring-revision-form [name=targetActivity]').value,'first');assert.equal(document.activeElement,compose);
});

test('修改候选在工作台明确显示待采用，课程未形成工作稿时审核按钮不可用',async t=>{
  let views;t.after(()=>views?.clear());
  const j={id:'job',operation:'revise',draftId:'draft',title:'合成修改',status:'reviewable',stage:'review',candidate:syntheticProposal(),diff:[],writable:true};
  const f=fixture(t,'?view=authoring&job=job',()=>j);views=createAuthoringViews(f.ui);await views.view(f.main);
  assert.match(text(f.main.querySelector('.studio-header')),/修改待采用/);assert.doesNotMatch(text(f.main.querySelector('.studio-header')),/待预演确认/);
  assert.ok(f.button('确认采用这次修改'));assert.equal(f.button('审核与发布').disabled,true);
});

test('场景修改生成失败可查看并改写上次意见，确认后继续同一任务，也可返回原工作稿',async t=>{
  let views;t.after(()=>views?.clear());
  const j={id:'job',operation:'revise',draftId:'draft',targetActivity:'first',title:'合成修改',status:'failed',stage:'generate',candidate:null,writable:true,
    requirements:{feedback:'主人先介绍妈妈，再由妈妈问候客人'},models:{enabled:true,missing:[],savedAvailable:true,currentAvailable:true,changed:false}};
  const f=fixture(t,'?view=authoring&job=job',()=>j);document.body=f.main;
  views=createAuthoringViews(f.ui);await views.view(f.main);
  const assistant=f.main.querySelector('.studio-assistant');
  const launch=walkView(assistant).find(n=>n.tagName==='SUMMARY'&&text(n)==='调整修改意见');assert.ok(launch,'失败后必须保留人工调整入口');
  assert.ok(walkView(assistant).some(n=>n.tagName==='A'&&n.href==='/admin?view=authoring&draft=draft'&&text(n)==='返回原工作稿'));
  assert.match(text(assistant),/原工作稿.*保留/);assert.equal(f.button('确认采用这次修改'),undefined);
  await launch.click();assert.equal(launch.parent.open,true);
  const form=launch.parent.querySelector('form'),input=form.querySelector('textarea');assert.equal(input.value,j.requirements.feedback);assert.equal(input.required,true);
  const feedback='妈妈询问姓名，客人回答并问好；学生始终扮演客人';
  let work=form.work({feedback});assert.equal(f.calls.filter(c=>c.method==='POST').length,0,'输入意见不会直接发起生成');
  walkView(f.main.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='取消').click();await work;
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
  work=form.work({feedback});walkView(f.main.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='提交意见并继续').click();await work;
  assert.deepEqual(f.calls.filter(c=>c.method==='POST'),[{url:'/api/platform/authoring/job/resume',method:'POST',body:{feedback,retryConfirmed:true}}]);
});

test('失败修改在只读、预算不足或模型不可用时仍能看原意见和原稿，不能提交',async t=>{
  for(const condition of [{writable:false},{budget:{used:100,limit:100}},{models:{enabled:true,missing:[],savedAvailable:false,currentAvailable:false,changed:false}}]){
    const j={id:'job',operation:'revise',draftId:'draft',title:'合成修改',status:'failed',stage:'generate',writable:true,requirements:{feedback:'保留学生身份'},models:{enabled:true,missing:[],savedAvailable:true},...condition};
    const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);
    try{await views.view(f.main);const assistant=f.main.querySelector('.studio-assistant');assert.match(text(assistant),/保留学生身份/);assert.ok(walkView(assistant).some(n=>n.tagName==='A'&&text(n)==='返回原工作稿'));assert.equal(assistant.querySelector('textarea'),null);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);}finally{views.clear();}
  }
});

test('原模型不可用时调整意见可明确选择当前模型，一并交给同一任务',async t=>{
  let views;t.after(()=>views?.clear());
  const j={id:'job',operation:'revise',draftId:'draft',title:'合成修改',status:'failed',stage:'generate',writable:true,requirements:{feedback:'保留学生身份'},models:{enabled:true,missing:[],savedAvailable:false,currentAvailable:true,changed:true}};
  const f=fixture(t,'?view=authoring&job=job',()=>j);document.body=f.main;views=createAuthoringViews(f.ui);await views.view(f.main);
  const form=f.main.querySelector('.studio-handoff form');assert.ok(form);assert.equal(form.querySelector('select').value,'current');
  const pending=form.work({feedback:'先介绍妈妈，再问姓名',modelSource:'current'});
  walkView(f.main.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='提交意见并继续').click();await pending;
  assert.deepEqual(f.calls.filter(c=>c.method==='POST').map(c=>c.body),[{feedback:'先介绍妈妈，再问姓名',retryConfirmed:true,useCurrentModels:true}]);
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
