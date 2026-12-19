import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuthoringViews} from '../public/workspace-authoring.js';
import {createPublicationViews,publicationBlockers} from '../public/workspace-publication.js';
import {createAuthoringStudio} from '../public/workspace-authoring-studio.js';
import {courseWorkflow} from '../public/course-workflow.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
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

test('待发布入口保留审核结果并说明引用用途阻碍',async t=>{
  const d=draft();d.approval='approved';d.editable=false;
  const info={state:'approved',capabilities:{edit:true,publish:true},reviews:[],publications:[],history:[],publicationReadiness:{ready:false,code:'course_use_required',draftId:'draft',revision:4,scope:'platform_shared'}};
  const f=fixture(t,'?view=authoring&draft=draft',url=>url.includes('/content/')?info:url.endsWith('/authoring')?{jobs:[]}:d);
  f.ui.publication=createPublicationViews(f.ui);const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  const task=text(f.main.querySelector('.studio-assistant'));
  assert.match(task,/审核已通过.*发布受阻 1 项/);assert.doesNotMatch(task,/发布功能尚未启用|部署维护/);assert.match(task,/材料修订 4 中本课选用/);
  assert.ok(f.button('查看发布条件'));assert.equal(f.button('前往确认发布'),undefined);
  await f.button('查看发布条件').click();assert.equal(document.activeElement,f.main.querySelector('.studio-review-evidence'));
  assert.equal(f.calls.filter(c=>c.method==='POST'||c.method==='PUT').length,0);
});

test('发布条件区分账号权限、服务状态和材料范围',()=>{
  const ready={capabilities:{publish:true},publicationReadiness:{ready:true}};
  assert.deepEqual(publicationBlockers(ready,'platform'),[]);
  assert.match(publicationBlockers({...ready,capabilities:{publish:false}},'org')[0],/没有发布权限/);
  const blocked=publicationBlockers({...ready,writable:false,capabilities:{publish:false}},'org');
  assert.equal(blocked.length,1);assert.match(blocked[0],/机构服务暂不可用/);
});

test('提交准备就地确认本课用途，未确认不能提交，不调用材料共享接口',async t=>{
  const d=draft();d.previewProgress[0].completed=true;
  const info={id:'draft',revision:1,state:'unreviewed',proposal:d.proposal,writable:true,capabilities:{edit:true,publish:true},reviews:[],publications:[],history:[],
    source:{title:'内部材料',pages:[{number:8},{number:9}],usageNote:'本课使用'},publicationReadiness:{ready:false,code:'course_use_required',draftId:'draft',selectionId:'selection',revision:4,scope:'platform_shared',canConfirmCourseUse:true}};
  const f=fixture(t,'?view=authoring&draft=draft',()=>info),views=createPublicationViews(f.ui);
  const panels=await views.authoringControls(d,{workspace:true});f.main.append(panels.controls);
  assert.match(text(panels.controls),/发布范围：公共课程/);assert.match(text(panels.controls),/第 8、9 页/);
  const forms=f.main.querySelectorAll('form'),submit=forms.find(form=>text(form).includes('提交审核'));assert.equal(submit.querySelector('button[type="submit"]').disabled,true);
  await f.button('确认本课引用用途').click();
  const dialog=f.main.querySelector('dialog');assert.equal(dialog.open,true);
  const confirm=dialog.querySelector('form');assert.ok(confirm);await confirm.work({confirmed:'on'});
  const writes=f.calls.filter(call=>call.method==='POST');assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/platform/content/drafts/draft/confirm-use');
  assert.equal(writes[0].body.selectionId,'selection');assert.equal(writes[0].body.revision,1);assert.equal(writes[0].body.confirmed,true);
  info.publicationReadiness.ready=true;info.publicationReadiness.code='ready';
  const ready=await views.authoringControls(d,{workspace:true});assert.equal(ready.controls.querySelector('.course-submission-fields button[type="submit"]').disabled,false);
});

test('审核通过后回看内容的主操作指向发布，不重新引导配图',t=>{
  const f=fixture(t,'?view=authoring',()=>({})),workflow=courseWorkflow({approval:'approved',artPreparation:{ready:true},previewProgress:[{completed:true}]});
  createAuthoringStudio(f.ui).mount(f.main,{key:'lesson',title:'课程',cards:[el('article',{},'正文')],artStep:el('section',{},'配图'),workflow,workflowStage:0,artReady:true});
  const action=f.main.querySelector('.studio-actionbar');assert.match(text(action),/查看发布条件/);assert.doesNotMatch(text(action),/下一步：配图/);
});

test('重复打开已加载审核详情仍移动到详情，且不提交或重复读取',async t=>{
  const f=fixture(t,'?view=authoring',()=>({}));let reads=0;
  const view=createAuthoringStudio(f.ui).mount(f.main,{key:'lesson',title:'课程',cards:[el('article',{},'正文')],review:async host=>{reads++;host.append(el('p',{},'发布条件'));}});
  view.showReview();await new Promise(resolve=>setImmediate(resolve));document.activeElement=null;
  view.showReview();assert.equal(document.activeElement,f.main.querySelector('.studio-review-evidence'));assert.equal(reads,1);
  assert.equal(f.main.querySelector('.studio-review').hidden,false);
});

test('课程制作首页直接提供整门课程与配图设置，不藏在批量制作折叠区',async t=>{
  const f=fixture(t,'?view=authoring',url=>url.endsWith('/authoring-batches')?{groups:[{curriculumId:'curriculum',title:'家访课程',current:{id:'plan',status:'saved',lessonCount:1},history:[]}]}:{courses:[],writable:true}),views=createAuthoringViews(f.ui);t.after(()=>views.clear());
  await views.view(f.main);assert.ok(f.button('配图设置'));const settings=f.button('配图设置');assert.equal(settings.closest('details'),null);assert.match(f.main.textContent,/整门课程/);assert.doesNotMatch(f.main.textContent,/按教材规划与批量制作/);assert.equal(f.calls.filter(c=>c.method==='PUT'||c.method==='POST').length,0);
});
const practice={status:'active',revision:1,title:'教室',response:{text:'What is the robot doing?'},progress:{current:1,total:3},feedback:[],simulation:{}};

test('课时刷新恢复 URL 中的内容步骤和活动，制作信息返回原课时位置',async t=>{
  const d=draft();d.proposal.activities[0].package=visitingScene();
  d.artPreparation={ready:true,resolved:0,total:0};d.context={curriculumId:'curriculum',curriculumTitle:'整门课程'};
  const target=d.proposal.activities[0].package.stages[2].id;
  const f=fixture(t,`?view=authoring&draft=draft&step=content&scene=first&activity=${target}`,url=>url.endsWith('/authoring')?{jobs:[]}:d);
  location.pathname='/admin/authoring/drafts/draft';location.search=`?step=content&scene=first&activity=${target}`;
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  const stages=f.main.querySelectorAll('.scene-stage');assert.deepEqual(stages.map(n=>n.hidden),stages.map((_,i)=>i!==2));
  assert.equal(f.main.querySelectorAll('.studio-flow>button')[0].getAttribute('aria-current'),'step');
  assert.match(f.main.querySelector('.studio-breadcrumb').textContent,/课程制作.*整门课程/);
  assert.equal(f.main.querySelectorAll('.studio-back').length,1);
  const url=new URL(f.main.querySelector('.studio-information-link').href,'http://local');
  const back=new URL(url.searchParams.get('returnTo'),'http://local');assert.equal(back.searchParams.get('step'),'content');assert.equal(back.searchParams.get('activity'),target);
  assert.equal(f.calls.filter(c=>c.method==='POST'||c.method==='PUT').length,0);
});

test('制作轮询在原位置更新步骤与候选数量，断线提示保留真实进度',async t=>{
 const set=globalThis.setInterval,clear=globalThis.clearInterval,ticks=[];globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=()=>{};
 t.after(()=>{globalThis.setInterval=set;globalThis.clearInterval=clear;});
 let stage='generate',failed=false;
 const f=fixture(t,'?view=authoring&job=progress',()=>{if(failed)throw Error('offline');return{id:'progress',status:'running',stage,progress:{observedAt:'2026-11-03T01:02:00Z',activityCount:stage==='review'?2:0},writable:true};});
 const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);const board=f.main.querySelector('.authoring-progress');assert.match(board.textContent,/正在生成课程/);
 stage='review';await ticks[0]();assert.equal(f.main.querySelector('.authoring-progress'),board);assert.match(board.textContent,/正在检查与复核/);assert.match(board.textContent,/已保存 2 个完整情境/);
 failed=true;await ticks[0]();assert.equal(f.main.querySelector('.authoring-progress'),board);assert.match(board.textContent,/最近确认的进度/);assert.match(board.textContent,/已保存 2 个完整情境/);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('中断后直接提供继续尝试，用量未返回不会要求用户手填数字来解锁',async t=>{
 const j={id:'job',operation:'revise',draftId:'draft',status:'unknown',stage:'generate',understanding:{summary:'已理解',facts:[],questions:[],assumptions:[]},writable:true,diagnostic:{kind:'timeout'},models:{savedAvailable:true,missing:[]},budget:{used:70,charged:50070,reserved:50000,remaining:449930,limit:500000,unresolved:1}};
 const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
 assert.match(text(f.main),/超过等待上限/);assert.ok(f.button('继续尝试'));assert.doesNotMatch(text(f.main),/核实课程制作用量|核实后才能继续|核实 token 用量/);
 assert.ok(walkView(f.main).some(n=>n.tagName==='A'&&text(n)==='返回原工作稿'));assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('教学活动导航切换当前内容，活动修改入口预选范围，确认后才创建修改候选',async t=>{
  const d=draft();d.proposal.activities[0].package=visitingScene();
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>options.method==='POST'?{id:'new-job'}:url.endsWith('/authoring')?{jobs:[]}:d);document.body=f.main;
  location.assign=()=>{};const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  const activities=f.main.querySelectorAll('.studio-teaching-activity');assert.equal(activities.length,d.proposal.activities[0].package.stages.length);
  assert.ok(f.main.querySelector('.studio-roles-summary .scene-role-overview'));
  const outline=f.main.querySelector('.studio-left .studio-compact-toggle');
  assert.equal(outline.getAttribute('aria-expanded'),'false');
  await outline.click();assert.equal(outline.getAttribute('aria-expanded'),'true');
  await activities[1].click();assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
  assert.equal(outline.getAttribute('aria-expanded'),'false');
  assert.ok(outline.textContent.includes(activities[1].textContent));
  const stage=f.main.querySelectorAll('.scene-stage')[1];assert.equal(document.activeElement,stage.querySelector('h4'));
  assert.deepEqual(f.main.querySelectorAll('.scene-stage').map(n=>n.hidden),d.proposal.activities[0].package.stages.map((_,i)=>i!==1));
  const toggle=f.main.querySelector('.studio-reading-toggle');await toggle.click();assert.ok(f.main.querySelectorAll('.scene-stage').every(n=>!n.hidden));await toggle.click();assert.equal(f.main.querySelectorAll('.scene-stage')[0].hidden,false);
  await stage.querySelector('.teaching-activity-edit').click();
  assert.equal(f.main.querySelector('.studio-compose').open,true);
  const form=f.main.querySelector('#authoring-revision-form'),value=form.querySelector('select').value,stageId=d.proposal.activities[0].package.stages[1].id;
  assert.equal(value,`first::${stageId}`);assert.match(text(form),/不包含课程中的其他课时/);
  const pending=form.work({targetActivity:value,feedback:'调整当前活动',reviewHandling:'custom'});
  assert.match(text(f.main.querySelector('.confirm-dialog')),/活动 2：招待饮料/);
  walkView(f.main.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='生成修改候选').click();await pending;
  const write=f.calls.find(c=>c.method==='POST');assert.equal(write.body.targetActivity,'first');assert.equal(write.body.targetStage,stageId);
});

const practiceDraft=()=>{
  const d={...draft(),selectionId:'selection',revisionTask:null};
  const scene=visitingScene();d.proposal.activities[0].package=scene;
  scene.turns[1].goal.practice=arrivalPractice();
  return d;
};

test('已发布和可编辑课时均可一键完善要点，只有确认后才创建受限候选',async t=>{
  for(const published of [true,false]){
    const d=practiceDraft();
    if(published){d.approval='published';d.editable=false;}
    const info={state:d.approval,capabilities:{edit:true},reviews:[],publications:[],history:[]};
    const f=fixture(t,'?view=authoring&draft=draft',(url,o)=>o.method==='POST'?{id:'candidate'}:url.includes('/content/')?info:d);
    f.ui.publication=createPublicationViews(f.ui);document.body=f.main;let href;location.assign=url=>{href=url;};
    const views=createAuthoringViews(f.ui);
    try{
      await views.view(f.main);
      assert.match(text(f.main.querySelector('.studio-practice-overview')),/已配置 1 \/ 26 个目标/);
      const fill=f.button('一键完善表达要点');
      const abort=fill.click(),dialog=f.main.querySelector('.confirm-dialog');
      assert.match(text(dialog),/制作额度.*25 个未配置.*已有要点.*保留.*不会自动采用或发布/);
      await f.button('取消').click();await abort;assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
      const submit=fill.click();await f.button('生成要点候选').click();await submit;
      const writes=f.calls.filter(c=>c.method==='POST');assert.equal(writes.length,1);
      const {requestId,...data}=writes[0].body;assert.ok(requestId);
      assert.equal(writes[0].url,'/api/platform/authoring');
      assert.deepEqual(data,{draftId:'draft',selectionId:'selection',revision:1,practiceMode:'fill'});
      assert.equal(href,'/admin/authoring/jobs/candidate');
    }finally{views.clear();}
  }
});

test('已核对的目标显示折叠原因，已配置、非情境、审核中或额度不足时不发起完善',async t=>{
  for(const state of ['checked','all','task','pending','readonly','budget','noEdit','busy']){
    const d=practiceDraft(),scene=d.proposal.activities[0].package;
    if(state==='checked')d.practiceSummary={total:26,configured:1,added:1,skipped:scene.turns.filter(t=>!t.goal.practice).map(t=>({activityId:'first',turnId:t.id,reason:'保留开放表达'}))};
    if(state==='all')for(const turn of scene.turns)turn.goal.practice=arrivalPractice();
    if(state==='task')d.proposal=syntheticProposal();
    if(state==='pending'){d.approval='pending';d.editable=false;}
    if(state==='readonly'){d.approval='published';d.writable=false;d.editable=false;}
    if(state==='budget')d.budget={used:8,limit:8,remaining:0};
    if(['busy','noEdit'].includes(state)){d.approval='published';d.editable=false;}
    if(state==='busy')d.revisionTask={id:'latest'};
    const latest={id:'latest',status:'reviewable',operation:'revise',requirements:{practiceMode:'fill'}};
    const f=fixture(t,'?view=authoring&draft=draft',url=>url.endsWith('/latest')?latest:d);
    if(state==='noEdit')f.ui.publication={authoringControls:()=>({canEdit:false,controls:el('div')})};
    if(state==='busy'){
      const load=f.ui.api;
      f.ui.api=(url,options)=>url.includes('/content/')?{state:'published',capabilities:{edit:true},reviews:[],publications:[],history:[]}:load(url,options);
      f.ui.publication=createPublicationViews(f.ui);
    }
    const views=createAuthoringViews(f.ui);
    try{
      await views.view(f.main);
      assert.equal(f.button('一键完善表达要点'),undefined,state);
      assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
      if(state==='task')assert.equal(f.main.querySelector('.studio-practice-overview'),null);
      if(state==='checked'){
        const details=f.main.querySelector('.studio-practice-overview details');
        assert.ok(!details.open);assert.match(text(details),/25 个目标.*到达与欢迎.*保留开放表达/);
        await details.querySelector('summary').click();assert.equal(details.open,true);
      }
      if(state==='busy'){assert.match(text(f.main),/查看最新方案并人工确认/);assert.equal(f.button('编辑工作稿'),undefined);}
    }finally{views.clear();}
  }
});

test('完善候选展示数量、目标和缺省原因，采用或放弃需分别确认',async t=>{
  for(const adopt of [true,false]){
    const d=practiceDraft();
    const j={id:'job',operation:'revise',draftId:'draft',baseRevision:1,title:'完善要点',status:'reviewable',stage:'review',candidate:d.proposal,
      requirements:{practiceMode:'fill'},practiceSummary:{total:26,configured:1,added:1,skipped:[{activityId:'first',turnId:'arrival-1',reason:'保留开放表达'}]},
      diff:[{field:'activity:first',before:{...d.proposal.activities[0],package:visitingScene()},after:d.proposal.activities[0]}],writable:true};
    const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);document.body=f.main;location.assign=()=>{};
    try{
      await views.view(f.main);
      assert.match(text(f.main.querySelector('.revision-result')),/本课时的表达要点.*本次新增 1 个.*保留开放表达.*称赞主人的家/su);
      assert.match(text(f.main.querySelector('.revision-change')),/Thank you! Your home looks lovely\./u);
      const action=f.button(adopt?'确认采用这次修改':'放弃这次完善').click();
      assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
      await f.button(adopt?'采用修改':'确认放弃').click();await action;
      const write=f.calls.filter(c=>c.method==='POST');assert.equal(write.length,1);
      assert.equal(write[0].url,'/api/platform/authoring/job/'+(adopt?'adopt':'cancel'));
      assert.deepEqual(write[0].body,adopt?{revision:1}:{});
    }finally{views.clear();}
  }
});

test('要点补齐的返修只可处理本课时的要点，不提供跨活动改写入口',async t=>{
  const j={id:'job',operation:'revise',draftId:'draft',baseRevision:1,title:'完善要点',status:'needs_revision',stage:'review',candidate:practiceDraft().proposal,
    requirements:{practiceMode:'fill'},review:{ready:false,issues:['核对要点']},models:{savedAvailable:true},writable:true};
  const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);document.body=f.main;t.after(()=>views.clear());await views.view(f.main);
  assert.equal(f.main.querySelector('[name=targetActivity]'),null);assert.ok(f.button('放弃这次完善'));
  const resume=f.main.querySelector('.studio-handoff form').work({feedback:'核对称赞',reviewHandling:'custom',targetActivity:'first::arrival'});
  await f.button('提交意见并继续').click();await resume;
  const post=f.calls.find(c=>c.method==='POST');assert.equal(post.url,'/api/platform/authoring/job/resume');
  assert.match(post.body.feedback,/核对称赞$/u);
  assert.deepEqual(Object.keys(post.body).sort(),['feedback','retryConfirmed']);
  assert.equal(post.body.retryConfirmed,true);
});

test('修改任务页面恢复已保存的教学活动范围，不能默认扩大为整课',async t=>{
  const candidate=syntheticProposal();candidate.activities[0].package=visitingScene();
  const stage=candidate.activities[0].package.stages[1].id,j={id:'job',draftId:'draft',operation:'revise',status:'needs_revision',stage:'review',targetActivity:'first',targetStage:stage,candidate,writable:true,review:{ready:false,issues:['待核对']},models:{savedAvailable:true}};
  const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);document.body=f.main;t.after(()=>views.clear());await views.view(f.main);
  assert.equal(f.main.querySelector('[name=targetActivity]').value,`first::${stage}`);assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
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
  assert.equal(writes[0].body.targetActivity,'second');assert.match(writes[0].body.feedback,/只调整新增活动/);assert.equal(writes[0].body.retryConfirmed,true);assert.match(destination,/\/authoring\/jobs\/latest$/);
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
  assert.match(text(f.main.querySelectorAll('.scene-role-progress')[0]),/主人.*当前修订已验证/);assert.match(text(f.main.querySelectorAll('.scene-role-progress')[1]),/客人.*待预演/);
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
  assert.equal(f.main.querySelector('.scene-role-picker'),null);await f.button('重新开始本课情境').work();await f.button('开始仿真验证').work();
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
  await walkView(f.main.querySelector('#authoring-preview')).find(n=>n.tagName==='BUTTON'&&text(n)==='重新开始本课情境').work();
  assert.match(text(f.main.querySelector('.simulation-header')),/尚未开始/);
  assert.equal(f.main.querySelector('#authoring-preview .learning-main').classList.contains('is-practicing'),false);
  assert.ok(f.calls.filter(c=>c.url.endsWith('/preview')).every(c=>!c.body?.confirmed));
});

test('预演内查看整课与当前活动，开关侧栏保留录音和同一会话，回复更新后课程内容仍在',async t=>{
  let views;t.after(()=>views?.clear());
  const descriptors=new Map(['navigator','MediaRecorder','isSecureContext','FileReader'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor]of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  let recorder,stops=0;
  const track=new EventTarget();track.stop=()=>{stops++;};
  class Recorder{static isTypeSupported(){return true;}constructor(_,options){recorder=this;this.mimeType=options.mimeType;this.state='inactive';}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['synthetic'])});this.stopped=this.onstop?.();}}
  class Reader{readAsDataURL(){this.result='data:audio/webm;base64,YXVkaW8=';queueMicrotask(()=>this.onload?.());}}
  for(const [key,value]of Object.entries({navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[track]})}},MediaRecorder:Recorder,isSecureContext:true,FileReader:Reader}))Object.defineProperty(globalThis,key,{configurable:true,value});
  const d=draft();d.previews=[{id:'saved',revision:1,activity_id:'first'}];
  d.proposal.activities.push({...structuredClone(d.proposal.activities[0]),id:'second',title:'另一个活动'});
  const proposal=structuredClone(d.proposal);
  const f=fixture(t,'?view=authoring&draft=draft',(url,options)=>url.endsWith('/preview')?{id:'saved',practiceView:options.body?.action==='submit'?{...practice,revision:2,response:{text:'Next reply'}}:practice}:d);
  views=createAuthoringViews(f.ui);await views.view(f.main);await f.button('学生体验').work();
  const dialog=f.main.querySelector('#authoring-preview'),host=dialog.querySelector('.learning-main'),panel=dialog.querySelector('.simulation-content');
  const toggle=walkView(dialog.querySelector('.simulation-header')).find(n=>n.tagName==='BUTTON'&&text(n)==='课程内容');
  assert.ok(toggle);assert.equal(panel.hidden,true);assert.equal(toggle.getAttribute('aria-controls'),panel.id);
  assert.equal(host.querySelector('input'),null);
  await walkView(host).find(n=>n.dataset.focus==='record').work();assert.equal(recorder.state,'recording');
  const controls=host.querySelector('.practice-controls'),requests=f.calls.length;
  await toggle.work();assert.equal(panel.hidden,false);assert.equal(panel.open,true);assert.equal(panel.tagName,'DIALOG');assert.equal(toggle.getAttribute('aria-expanded'),'true');
  assert.equal(dialog.querySelector('.simulation-body').classList.contains('has-content'),false);
  assert.equal(host.querySelector('.practice-controls'),controls);assert.equal(recorder.state,'recording');assert.equal(stops,0);assert.equal(f.calls.length,requests);
  assert.match(text(panel),/当前预演情境/);assert.match(text(panel),/整课目标与说明/);assert.match(text(panel),/其他情境 · 另一个活动/);
  const task=d.proposal.activities[0].package.tasks[0];
  for(const value of [d.proposal.description,d.proposal.objectives[0],task.contextZh,task.learnerRoleZh,task.partnerRoleZh,task.entryText,task.goals[0].help.keyword,task.goals[0].help.starter,task.goals[0].help.example])assert.ok(text(panel).includes(value),value);
  await walkView(panel).find(n=>n.tagName==='BUTTON'&&text(n)==='关闭课程内容').work();assert.equal(panel.hidden,true);assert.equal(panel.open,false);assert.equal(document.activeElement,toggle);
  assert.equal(recorder.state,'recording');assert.equal(f.calls.length,requests);assert.equal(host.querySelector('.practice-controls'),controls);
  await toggle.work();let prevented=false,stoppedPropagation=false;
  panel.listeners.cancel({preventDefault(){prevented=true;},stopPropagation(){stoppedPropagation=true;}});
  assert.equal(prevented,true);assert.equal(stoppedPropagation,true);assert.equal(panel.hidden,true);assert.equal(dialog.open,true);assert.equal(document.activeElement,toggle);
  await walkView(host).find(n=>n.dataset.focus==='cancel-record').work();assert.equal(host.querySelector('input'),null);
  await toggle.work();const content=panel.firstChild??panel.children[0];await walkView(host).find(n=>n.dataset.focus==='record').work();await walkView(host).find(n=>n.dataset.focus==='record').work();await recorder.stopped;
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
  let dialog=f.main.querySelector('#authoring-preview');assert.match(text(dialog.querySelector('.simulation-coverage')),/本次预演已结束.*本课情境已通过验证/);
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
  assert.match(compose.value,/保留原有修改要求.*\n.*情境.*迎接客人/s);assert.equal(f.main.querySelector('#authoring-revision-form [name=targetActivity]').value,'first');assert.equal(document.activeElement,compose);
});

test('修改候选在工作台明确显示待采用，课程未形成工作稿时审核按钮不可用',async t=>{
  let views;t.after(()=>views?.clear());
  const j={id:'job',operation:'revise',draftId:'draft',title:'合成修改',status:'reviewable',stage:'review',candidate:syntheticProposal(),diff:[{field:'title',before:'合成修改',after:'教室对话'}],writable:true};
  const f=fixture(t,'?view=authoring&job=job',()=>j);views=createAuthoringViews(f.ui);await views.view(f.main);
  assert.match(text(f.main.querySelector('.studio-header')),/修改待采用/);assert.doesNotMatch(text(f.main.querySelector('.studio-header')),/待预演确认/);
  assert.ok(f.button('确认采用这次修改'));assert.equal(f.button('审核与发布').disabled,true);
});

test('采用后的工作稿只标记真正变化的教学活动，并可回看本次改动',async t=>{
  const d=draft(),pkg=visitingScene();d.proposal.activities[0].package=pkg;
  d.lastModification={jobId:'adopted-job',scope:{label:'教学活动「招待饮料」'},groups:[{activityId:'first',stageId:pkg.stages[1].id,title:'教学活动 · 招待饮料',count:2}]};
  const f=fixture(t,'?view=authoring&draft=draft&changes=adopted-job',url=>url.endsWith('/authoring')?{jobs:[]}:d),views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  const marked=f.main.querySelectorAll('.is-recently-updated');assert.equal(marked.length,1);assert.equal(marked[0].getAttribute('data-teaching-activity'),pkg.stages[1].id);assert.equal(document.activeElement,marked[0].querySelector('h4'));
  assert.match(marked[0].textContent,/本次已更新 · 2 项变化/);assert.ok(f.main.querySelector('.studio-assistant .studio-last-update'));
  assert.ok(walkView(f.main).some(n=>n.tagName==='A'&&n.href==='/admin?view=authoring&job=adopted-job'&&text(n)==='查看本次改动'));assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('无变化候选明确说明且禁用采用，可以结束本次修改回到原稿',async t=>{
  const j={id:'job',operation:'revise',draftId:'draft',title:'合成修改',status:'reviewable',stage:'review',candidate:syntheticProposal(),diff:[],writable:true};
  const f=fixture(t,'?view=authoring&job=job',()=>j),views=createAuthoringViews(f.ui);t.after(()=>views.clear());let destination;location.assign=url=>{destination=url;};await views.view(f.main);
  assert.match(f.main.querySelector('.revision-result').textContent,/没有内容变化/);assert.equal(f.button('确认采用这次修改').disabled,true);
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0);await f.button('结束本次修改，返回原稿').work();assert.match(destination,/\/authoring\/drafts\/draft$/);
  assert.deepEqual(f.calls.filter(c=>c.method==='POST').map(c=>[c.url,c.body]),[['/api/platform/authoring/job/cancel',{}]]);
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

test('人物与声音常驻标题区，审核与制作操作不再进入版本记录，返回所属课程',async t=>{
  const d=draft();d.context={curriculumId:'parent',curriculumTitle:'四年级口语',courseId:'lesson'};d.previewProgress[0].completed=true;
  d.revisionTask=null;
  const info={state:'unreviewed',capabilities:{edit:true},reviews:[],publications:[],history:[]};
  const f=fixture(t,'?view=authoring&draft=draft',url=>{assert.equal(url.endsWith('/authoring'),false,'详情已经返回修订任务，不再读取有数量上限的全局任务列表');return url.includes('/content/')?info:d;});
  f.ui.publication=createPublicationViews(f.ui);const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);await new Promise(resolve=>setImmediate(resolve));
  assert.ok(walkView(f.main.querySelector('.studio-header')).some(n=>n.tagName==='BUTTON'&&text(n)==='人物与声音'));
  assert.equal(f.main.querySelector('.studio-back').href,'/admin?view=authoring&curriculum=parent#lesson-lesson');
  const record=f.main.querySelector('.studio-records');assert.match(text(record),/版本与操作记录/);assert.equal(record.querySelector('#course-submit-review'),null);assert.equal(record.querySelector('form'),null);
  assert.ok(f.main.querySelector('.studio-review #course-submit-review'));assert.doesNotMatch(text(f.main),/尚未提交审核|右上角“学生体验”/);
  assert.match(text(f.main.querySelector('.workflow-status')),/待提交审核/);
});

test('审核缺项可直接处理，准备完成后展开表单且保留输入，未就绪不能提交',async t=>{
  const d=draft();d.artPreparation={ready:true,resolved:4,total:4};d.previewProgress=[{completed:false,roles:[{completed:false},{completed:false},{completed:false}]}];
  const info={state:'unreviewed',capabilities:{edit:true},reviews:[],publications:[],history:[]};
  const f=fixture(t,'?view=authoring',()=>info);let navigated=0;d.showPreviewOverview=()=>navigated++;
  const result=await createPublicationViews(f.ui).authoringControls(d,{workspace:true}),box=result.controls;f.main.append(box);
  assert.match(box.textContent,/还需完成 3 个角色预演/);assert.equal(box.querySelector('details').open,false);assert.equal(box.querySelector('button[type=submit]').disabled,true);
  await f.button('去完成正式预演').click();assert.equal(navigated,1);assert.equal(f.calls.filter(c=>c.method).length,0);
  const note=box.querySelector('textarea');note.value='保留这段审核说明';
  d.previewProgress[0].completed=true;d.previewProgress[0].roles.forEach(r=>r.completed=true);box.updateReadiness();
  assert.equal(box.querySelector('#course-preview-blocker').hidden,true);assert.equal(box.querySelector('details').open,true);assert.equal(note.value,'保留这段审核说明');assert.equal(box.querySelector('button[type=submit]').disabled,false);
  d.artPreparation.ready=false;box.updateReadiness();assert.equal(box.querySelector('button[type=submit]').disabled,true);assert.match(box.textContent,/配图尚未确认/);
});

test('退回优先于已完成预演，待审核有明确交接，已发布的编辑动作在标题区',async t=>{
  for(const state of ['returned','pending','published']){
    const d=draft();d.approval=state;d.editable=state==='returned';d.previewProgress[0].completed=true;
    if(state==='returned')d.returnFeedback={note:'请缩短饮料环节的帮助提示。'};
    const info={state,capabilities:{edit:true},reviews:[],publications:[],history:[]};
    const f=fixture(t,'?view=authoring&draft=draft',url=>url.includes('/content/')?info:url.endsWith('/authoring')?{jobs:[]}:d);
    f.ui.publication=createPublicationViews(f.ui);const views=createAuthoringViews(f.ui);
    try{await views.view(f.main);await new Promise(resolve=>setImmediate(resolve));const task=text(f.main.querySelector('.studio-assistant'));
      if(state==='returned'){assert.match(task,/审核退回意见.*请缩短/);assert.doesNotMatch(task,/预演已完成，请提交审核/);}
      if(state==='pending')assert.match(task,/等待审核.*当前只读.*审核权限/);
      if(state==='published'){assert.match(task,/修订 1 已发布.*查看发布记录/);assert.ok(walkView(f.main.querySelector('.studio-header')).some(n=>n.tagName==='BUTTON'&&text(n)==='编辑工作稿'));}
      assert.equal(f.main.querySelector('.studio-records form'),null);assert.equal(f.calls.filter(c=>c.method==='POST'||c.method==='PUT').length,0);
    }finally{views.clear();}
  }
});

test('查看审核步骤不会把未完成配图和预演标为完成，标题保持业务状态',async t=>{
  const f=fixture(t,'?view=authoring',()=>({})),workflow=courseWorkflow({approval:'unreviewed',machineReady:true,artPreparation:{ready:false},previewProgress:[{completed:false}]});
  const studio=createAuthoringStudio(f.ui),view=studio.mount(f.main,{key:'lesson',title:'课时',subtitle:'工作稿 1 · 待确认配图',cards:[el('article',{},'正文')],artStep:el('section',{},'配图'),workflow,workflowStage:1});
  view.setStage(3);const steps=f.main.querySelectorAll('.studio-flow>button');
  assert.deepEqual(steps.map(b=>b.classList.contains('is-complete')),[true,false,false,false]);assert.equal(steps[3].getAttribute('aria-current'),'step');
  assert.match(text(f.main.querySelector('.studio-header')),/待确认配图/);
});

test('四步中栏独立呈现配图声音和角色验证，切换保留正文与表单',async t=>{
  const f=fixture(t,'?view=authoring',()=>({})),card=el('article',{},el('div',{class:'member-head'},'内容')),art=el('section',{},'图片和当前声音'),progress=el('section',{},'角色 1 / 3 已验证');
  const view=createAuthoringStudio(f.ui).mount(f.main,{key:'phase2',title:'测试课',cards:[card],artStep:art,previewStep:progress,artReady:true,workflowStage:1,sourceURL:'/source'});
  assert.equal(art.closest('.studio-canvas'),f.main.querySelector('.studio-canvas'));assert.equal(art.hidden,false);assert.equal(progress.hidden,true);assert.equal(f.main.querySelector('.studio-editor').hidden,true);
  view.setStage(2);assert.equal(progress.hidden,false);assert.equal(art.hidden,true);assert.equal(f.main.querySelector('.studio-editor').hidden,true);
  assert.equal(f.main.querySelector('.studio-left').hidden,true);assert.equal(f.main.querySelector('.studio-assistant').hidden,true);assert.equal(f.main.querySelector('.studio-layout').children.length,2);
  view.setStage(0);assert.equal(progress.hidden,true);assert.equal(card.closest('.studio-editor').hidden,false);assert.equal(f.calls.length,0);assert.equal(f.main.querySelector('.studio-left').hidden,false);
  view.setStage(2);await f.button('材料').click();await f.button('查看本课引用材料').click();assert.equal(progress.hidden,true);await f.button('课程结构').click();assert.equal(progress.hidden,false);assert.equal(f.main.querySelector('.studio-editor').hidden,true);
});

test('审核队列默认待处理，状态和名称在请求中筛选，失败保留重试入口',async t=>{
  let broken=false;
  const f=fixture(t,'?view=review',()=>{if(broken)throw Error('临时断线');return{capabilities:{canReview:true,writable:true},items:[],hasMore:true};});
  await createPublicationViews(f.ui).view(f.main);assert.match(f.calls[0].url,/status=todo/);
  await f.button('已退回').click();assert.match(f.calls.at(-1).url,/status=returned/);
  const input=f.main.querySelector('input[type=search]');input.value='做客';await f.main.querySelector('form').work({search:'做客'});assert.equal(new URL(f.calls.at(-1).url,'http://local').searchParams.get('search'),'做客');
  await f.button('下一页').click();assert.match(f.calls.at(-1).url,/offset=100/);
  broken=true;await f.button('待审核').click();assert.match(f.main.textContent,/临时断线/);assert.ok(f.button('重新读取审核队列'));
  broken=false;await f.button('重新读取审核队列').click();assert.match(f.calls.at(-1).url,/status=pending/);assert.equal(input.value,'做客');
  assert.ok(f.main.querySelector('.empty'));assert.equal(f.main.querySelector('.error'),null);
  await f.button('清空搜索').click();
  const reset=new URL(f.calls.at(-1).url,'http://local').searchParams;
  assert.equal(reset.get('search'),'');assert.equal(reset.get('status'),'pending');assert.equal(reset.get('offset'),'0');
  assert.equal(input.value,'');assert.equal(document.activeElement,input);
  assert.doesNotMatch(f.main.textContent,/清空搜索/);
});

test('快速切换审核筛选只显示最后一次响应，不混入旧状态',async t=>{
  let resolvePending,resolveReturned;
  const f=fixture(t,'?view=review',url=>{const status=new URL(url,'http://local').searchParams.get('status');if(status==='pending')return new Promise(r=>{resolvePending=r;});if(status==='returned')return new Promise(r=>{resolveReturned=r;});return{items:[],capabilities:{}};});
  await createPublicationViews(f.ui).view(f.main);const pending=f.button('待审核').click(),returned=f.button('已退回').click();
  resolveReturned({items:[{id:'new',title:'最新退回课',approval:'returned',revision:1}],capabilities:{}});await returned;
  resolvePending({items:[{id:'old',title:'旧请求待审课',approval:'pending',revision:1}],capabilities:{}});await pending;
  assert.equal(f.main.querySelector('.inline-loading'),null);
  assert.match(f.main.querySelector('.review-queue-items').textContent,/最新退回课/);assert.doesNotMatch(f.main.querySelector('.review-queue-items').textContent,/旧请求待审课/);
});

test('工作区标题的帮助检查和制作信息使用页面链接，不再生成浮层',t=>{
  const f=fixture(t,'?view=authoring&draft=draft',()=>({}));
  createAuthoringStudio(f.ui).mount(f.main,{key:'draft',title:'课时一',context:{curriculumId:'curriculum'},checks:[el('section',{},'检查')],information:[el('section',{},'课时预算')],help:[el('p',{},'说明')],backHref:'/admin?view=authoring'});
  const tools=f.main.querySelector('.studio-header-actions');assert.equal(tools.querySelector('details'),null);
  assert.equal(tools.querySelector('.studio-checks-link').href,'/admin/authoring/drafts/draft/checks');
  assert.equal(new URL(tools.querySelector('.studio-information-link').href,'http://local').searchParams.get('returnTo'),'/admin/authoring/drafts/draft');
  assert.equal(tools.querySelector('.studio-help-link').href,'/admin/authoring/drafts/draft/help');
  assert.doesNotMatch(tools.textContent,/课时预算/);assert.ok(f.main.querySelector('.studio-records a'));
});

test('帮助为独立内容页，返回原页面且不读取任何课程或触发生成',async t=>{
  const f=fixture(t,'?view=authoring&draft=draft&details=checks&help=1',()=>{throw Error('不应请求 API');}),views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  assert.match(f.main.textContent,/课程制作帮助/);assert.match(f.main.textContent,/材料分析预算与课时制作预算分别记录/);assert.equal(f.main.querySelector('a').href,'/admin?view=authoring&draft=draft&details=checks');assert.equal(f.calls.length,0);assert.equal(f.main.querySelector('.studio-layout'),null);
});

test('检查和课时制作明细独立呈现，返回工作区，不加载角色与配图工作区',async t=>{
  for(const detail of ['checks','production']){
    const d=draft();d.revisionTask=null;d.context={curriculumId:'curriculum'};d.budget={used:2,limit:10,remaining:8};d.budgetJobId='budget-job';
    const f=fixture(t,`?view=authoring&draft=draft&details=${detail}`,()=>d),views=createAuthoringViews(f.ui);
    try{await views.view(f.main);assert.equal(f.main.querySelector('.studio-layout'),null);assert.equal(f.main.querySelector('a').href,'/admin/authoring/drafts/draft');
      assert.match(f.main.textContent,detail==='checks'?/课时检查详情/:/课时制作明细/);assert.equal(f.calls.some(c=>c.url.endsWith('/art')||c.url.includes('/speech/')),false);
      if(detail==='production')assert.match(f.main.textContent,/课时制作预算/);else assert.doesNotMatch(f.main.querySelector('.studio-detail-content').textContent,/课时制作预算/);
    }finally{views.clear();}
  }
});

test('课程制作信息分开呈现分析预算与已授权课时，不混入同材料的另一课程',async t=>{
  const list={courses:[{id:'one',draftId:'draft-one',curriculumId:'course-one',title:'第一课',label:'待预演确认'},{id:'foreign',draftId:'draft-other',curriculumId:'course-other',title:'另一课程的课时'}]};
  const plans={groups:[{curriculumId:'course-one',title:'课程甲',current:{id:'plan',status:'saved',lessonCount:1}}]};
  const f=fixture(t,'?view=authoring&curriculum=course-one&section=production',url=>url.endsWith('/authoring')?list:url.endsWith('/authoring-batches')?plans:{id:'plan',source:{revision:1,materialId:'material'},budget:{used:2,limit:10,remaining:8},productionHistory:[],writable:true});
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  assert.match(f.main.textContent,/课程制作信息/);assert.match(f.main.textContent,/材料分析预算/);assert.doesNotMatch(f.main.textContent,/另一课程的课时/);assert.doesNotMatch(f.main.textContent,/课程总额度/);
  assert.ok(walkView(f.main).some(n=>n.href==='/admin?view=authoring&draft=draft-one&details=production'));assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>!c.method));
});

test('无独立规划的课程仍可查看制作明细；不存在的课程不扩大读取',async t=>{
  const f=fixture(t,'?view=authoring&curriculum=one&section=production',url=>url.endsWith('/authoring')?{courses:[{id:'job',jobId:'job',curriculumId:'one',curriculumTitle:'逐课课程',title:'课时'}]}:{groups:[]}),views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  assert.match(f.main.textContent,/没有独立的材料分析预算/);assert.ok(walkView(f.main).some(n=>n.href==='/admin?view=authoring&job=job&details=production'));
  location.search='?view=authoring&curriculum=unknown&section=production';await assert.rejects(views.view(el('main')),/无权查看/);
});

test('页面跳转后恢复修改输入，暂存按账号机构及修订隔离',t=>{
  const old=globalThis.sessionStorage,store=new Map();globalThis.sessionStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};t.after(()=>{if(old===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=old;});
  const f=fixture(t,'?view=authoring&draft=draft',()=>({}));let actor='老师甲';f.ui.noteActor=()=>actor;
  const mount=(revision=1)=>{const main=el('main'),input=el('textarea',{name:'feedback'}),form=el('form',{},input);createAuthoringStudio(f.ui).mount(main,{key:'draft',stateVersion:revision,title:'课时',revisionForm:form});return input;};
  const input=mount();input.value='请保留第二活动的修改意见';input.dispatchEvent(new Event('input'));
  const status=node=>node.closest('.studio-compose').querySelector('.studio-note-status').textContent;
  assert.match(status(input),/已暂存.*尚未提交/);
  const restored=mount();assert.equal(restored.value,input.value);assert.match(status(restored),/已恢复/);
  assert.equal(mount(2).value,'');actor='老师乙';assert.equal(mount().value,'');
  globalThis.sessionStorage.setItem=()=>{throw Error('storage unavailable');};
  const blocked=mount();blocked.value='本次编辑';blocked.dispatchEvent(new Event('input'));
  assert.match(status(blocked),/无法暂存/);assert.doesNotMatch(status(blocked),/已暂存/);
});


test('空工作台允许检查课程包，冲突默认保留，切换文件清除预检',async t=>{
  const f=fixture(t,'?view=authoring',url=>{
    if(url.endsWith('authoring-batches'))return {groups:[]};
    if(url.endsWith('/packages/check'))return {title:'英语课',token:'token',materials:[{title:'教材',create:true}],rows:[
      {id:'id',title:'做客',status:'conflict',revision:1,adopted:2,skipped:0,pending:1,fallbacks:[]}]};
    return {courses:[],writable:true};
  });
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  const picker=walkView(f.main).find(n=>n.type==='file');
  picker.files=[{size:8}];
  await f.button('检查课程包').click();
  assert.match(text(f.main),/默认保留本地/);
  assert.equal(walkView(f.main).find(n=>n.type==='checkbox').checked,false);
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
  assert.ok(f.button('确认导入'));
  picker.files=[];picker.dispatchEvent({type:'change'});
  assert.equal(f.button('确认导入'),undefined);
});

test('导入课时按包内顺序排列，原稿有独立复核入口',async t=>{
  const d=draft();d.review={ready:false,summary:'等待复核',issues:[]};d.importPending=true;d.revisionTask=null;
  const courses=['第二课','第一课'].map((title,i)=>({id:'job'+i,title,curriculumId:'book',curriculumTitle:'英语课',packageOrder:1-i}));
  const f=fixture(t,'?view=authoring&curriculum=book',url=>url.endsWith('authoring-batches')?{groups:[]}:url.endsWith('/authoring')?{courses,writable:true}:d);
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.main);
  assert.match(text(f.main),/导出课程包.*第一课.*第二课/u);
  f.main.replaceChildren();globalThis.location.search='?view=authoring&draft=draft';
  await views.view(f.main);
  assert.ok(f.button('机器复核原稿'));
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});
