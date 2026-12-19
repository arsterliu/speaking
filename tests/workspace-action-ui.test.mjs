import {createWorkspaceHomeViews} from '../public/workspace-home.js';
import {createProfileViews} from '../public/workspace-profiles.js';
import {renderWorkspaceHelp} from '../public/workspace-help.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuthoringViews} from '../public/workspace-authoring.js';
import {createBatchViews,createPlanActionSender} from '../public/workspace-batches.js';
import {createMaterialViews} from '../public/workspace-materials.js';
import {createLearningViews} from '../public/workspace-learning.js';
import {createPublicationViews} from '../public/workspace-publication.js';
import {createPlanProgress} from '../public/workspace-plan-progress.js';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {adminDestination,adminLinks} from '../public/workspace-design.js';
import {createCurriculumArtFields} from '../public/curriculum-art-settings.js';
import {createPublicationPreparation,publicationMaterialMessage,createCurriculumLessons} from '../public/workspace-curricula.js';

// Render the production views with in-memory element and HTTP boundaries.
// No browser session, persistent database, or external model is involved.
import {ViewNode as Node,walkView as walk} from './helpers/view-dom.mjs';
const el=(...args)=>new Node(...args);
const text=node=>node instanceof Node?node.textContent:String(node??'');
const controls=(root,tag='button')=>walk(root).filter(n=>n.tagName===tag.toUpperCase()).map(text);
const originalEnvironment={document:globalThis.document,window:globalThis.window,location:globalThis.location};

test('同机家长申请先退出学生账号，家长登录后仍使用原邀请',async t=>{
  let username='student',context,submitted;
  const token='test-invite';
  const {root,ui}=fixture(t,{path:'/family-join',respond:(url,{body})=>{
    if(url==='/api/family-requests/check'){
      assert.equal(body.token,token);
      return {isStudentAccount:username==='student'};
    }
    if(url==='/api/workspace/context')return {username};
    if(url==='/api/account/logout'){assert.equal(context.username,'student');username=null;return {};}
    if(url==='/api/account/login'){assert.equal(context,null);username=body.username;return {};}
    if(url==='/api/family-requests/apply'){submitted={username,token:body.token};return {};}
    assert.fail(url);
  }});
  document.querySelector=selector=>selector==='#app'?root:null;
  ui.setContext=value=>{context=value;};
  await createProfileViews(ui).familyJoin(token);
  assert.equal(root.querySelector('[name=phone]'),null);
  assert.equal(username,'student');
  await root.querySelector('button').click();
  assert.equal(username,null);
  assert.match(root.textContent,/创建家长账号/);
  await root.querySelector('form').work({username:'parent',password:'test-only'});
  assert.equal(context.username,'parent');
  assert.ok(root.querySelector('[name=phone]'));
  assert.ok(!root.textContent.includes(token));
  await root.querySelector('form').work({name:'家长',phone:'13900000022',confirmed:'yes'});
  assert.deepEqual(submitted,{username:'parent',token});
  assert.match(root.textContent,/申请已提交/);
});

test('家长注册后登录并保留邀请，登录中断只预填账号且不重复注册',async t=>{
  for(const interrupt of [false,true])await t.test(interrupt?'登录中断':'正常登录',async t=>{
    let loggedIn=false,attempts=0,created=0;
    const {root,ui}=fixture(t,{path:'/family-join',respond:(url,{body})=>{
      if(url==='/api/workspace/context')return loggedIn?{username:'parent'}:null;
      if(url==='/api/family-requests/check'){assert.equal(body.token,'original');return {};}
      if(url==='/api/family-requests/register'){created++;assert.equal(body.token,'original');return {};}
      if(url==='/api/account/login'){
        assert.deepEqual(body,{username:'parent',password:'example'});
        if(++attempts===1&&interrupt)throw Error('网络连接中断');
        loggedIn=true;return {};
      }
      assert.fail(url);
    }});
    document.querySelector=()=>root;ui.setContext=()=>{};
    await createProfileViews(ui).familyJoin('original');
    await root.querySelectorAll('form').at(-1).work({name:'家长',username:'parent',password:'example'});
    if(interrupt){
      assert.match(root.textContent,/账号已创建/);
      assert.equal(root.querySelector('[name=username]').value,'parent');
      assert.equal(root.querySelector('[name=password]').value,'');
      await root.querySelector('form').work({username:'parent',password:'example'});
    }
    assert.equal(created,1);
    assert.ok(root.querySelector('[name=phone]'));
    assert.doesNotMatch(root.textContent,/original|example/);
  });
});

test('邀请已失效时，引导查看申请或重新邀请，网络失败可直接重试',async t=>{
  let checks=0;
  const {root,ui}=fixture(t,{path:'/family-join',respond:(url,{body})=>{
    if(url==='/api/workspace/context')return null;
    assert.equal(body.token,'original');
    if(++checks===1)throw Error('网络连接中断');
    throw Object.assign(Error('已失效'),{code:'FAMILY_INVITE_INVALID',status:409});
  }});
  document.querySelector=()=>root;
  await createProfileViews(ui).familyJoin('original');
  await root.querySelector('button').click();
  assert.equal(checks,2);
  assert.equal(root.querySelector('a').href,'/login?reason=family');
  assert.match(root.textContent,/重新生成邀请/);
  assert.doesNotMatch(root.textContent,/original|重新打开页面/);
});

test('授权详情来自使用帮助，状态和确认保留在学生页面，旧有效期不会误导',async t=>{
  const voiceNotice={version:'v2',purpose:'合成测试用途',processing:'合成测试处理',storage:'合成测试留存',withdrawal:'合成测试撤回'};
  const {root,ui}=fixture(t,{path:'/learn',respond:()=>voiceNotice});
  document.body=el('body');ui.dateText=()=>'旧日期';
  const profiles=createProfileViews(ui);
  for(const [status,label]of [['not_recorded','尚未授权'],['expired','授权已到期'],['revoked','已停止授权']]){
    root.replaceChildren();
    await profiles.voice(root,{authorization:{status,allowed:false,expiresAt:'2025-01-01'}});
    assert.ok(root.textContent.includes(label));
    assert.doesNotMatch(root.textContent,/合成测试|旧日期|首次使用/);
    assert.equal(root.querySelector('[name=source]').value,'');
    assert.equal(root.querySelector('[name=confirmed]').checked,false);
    root.querySelector('.usage-help').click();
    assert.match(document.body.textContent,/合成测试用途.*合成测试处理.*合成测试留存.*合成测试撤回/);
    document.body.querySelector('dialog').close();
  }
  root.replaceChildren();
  renderWorkspaceHelp(ui,root,{memberships:[]},new URLSearchParams(),{days:17,voiceNotice});
  assert.match(root.textContent,/查看学习摘要、管理录音授权/);
  assert.match(root.textContent,/合成测试处理/);
  assert.match(root.textContent,/17 天/);
  assert.doesNotMatch(root.textContent,/评测实验室|机构与教师权限/);
});

test('正式版语音补齐显示本批上限，取消不提交，确认只提交本次检查凭据',async t=>{
  const d={id:'release',revision:4,state:'active',canManage:true,title:'家访',proposal:syntheticProposal(),source:{pages:[]}};
  const posted=[];
  const f=fixture(t,{path:'/admin',search:'?view=published&publication=release',respond:(url,options)=>{
    if(url.endsWith('/speech-refill')){posted.push(options.body);return {jobId:'job'};}
    if(!url.endsWith('/speech-check'))return d;
    return {cache:{status:'checked',ready:posted.length?5:1,total:5},examples:{checked:5,issues:[],references:[]},
      refill:{token:'estimate',reusable:1,calls:2,characters:36,available:true,deferred:1}};
  }});
  document.body=f.root;
  const click=label=>walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)===label).click();
  await createPublicationViews(f.ui).view(f.root);
  await click('检查语音');
  assert.match(text(f.root),/可复用.*1 条.*最多合成.*2 条.*输入字符.*36/);
  assert.match(text(f.root),/另有 1 条需分批处理/);
  const canceled=click('补齐缺失语音');
  assert.match(text(f.root.querySelector('dialog')),/家访 · 修订 4.*可能产生费用/);
  click('取消');
  await canceled;
  assert.deepEqual(posted,[]);
  const accepted=click('补齐缺失语音');
  click('确认补齐语音');
  await accepted;
  assert.equal(posted.length,1);
  assert.deepEqual(posted[0],{requestId:posted[0].requestId,confirmed:true,token:'estimate'});
  assert.match(text(f.root),/已排队/);
  await click('检查语音');
  assert.ok(!controls(f.root).includes('补齐缺失语音'));
});

test('正式版语音检查只在点击时读取，显示发布版缺口、示范风险和重新检查结果',async t=>{
  const d={id:'release',state:'active',canManage:true,title:'家访',proposal:syntheticProposal(),source:{pages:[]}};
  let ready=0;
  const f=fixture(t,{path:'/admin',search:'?view=published&publication=release',respond:url=>
    url.endsWith('/speech-check')?{cache:{status:'checked',ready,total:3},examples:{checked:3,issues:[],
      references:[{label:'主人',text:'Hello at 5.',problem:'含数字'}]}}:d});
  await createPublicationViews(f.ui).view(f.root);
  const run=walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)==='检查语音');
  assert.equal(f.calls.length,1);
  await run.work();
  assert.match(text(f.root),/还有 3 条未就绪/);
  assert.match(text(f.root),/含数字/);
  ready=3;
  await run.work();
  assert.doesNotMatch(text(f.root),/还有 3 条未就绪/);
  assert.match(text(f.root),/已就绪 3 \/ 3/);
  assert.deepEqual(f.calls.at(-1),['/api/platform/content/publications/release/speech-check','GET']);
});

test('分析核对显示实际范围和独立预算，取消不写入，网络重试复用同一任务编号',async t=>{
  const source={id:'m',title:'材料',revision:1,pageCount:4,writable:true,state:'active',allowAdapt:true,pages:[{number:1,state:'ready'},{number:2,state:'ready',excluded:true},{number:3,state:'failed'},{number:4,state:'ready'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>source}),view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);location.assign=()=>{};
  const setup=f.root.querySelector('form'),input={title:'自编课程',pageScope:'all',pages:'2',minutes:'10'};
  setup.elements.pageScope.value='custom';setup.elements.pageScope.dispatchEvent(new Event('change'));
  setup.elements.pages.value='1, 2, 4';setup.elements.pages.dispatchEvent(new Event('input'));
  assert.match(text(setup.querySelector('.analysis-range')),/已选 3 页.*可分析 2 页.*1、4/);
  setup.elements.pages.value='1-5';setup.elements.pages.dispatchEvent(new Event('input'));
  assert.equal(setup.elements.pages.getAttribute('aria-invalid'),'true');
  setup.elements.pageScope.value='all';setup.elements.pageScope.dispatchEvent(new Event('change'));
  assert.equal(setup.elements.pages.getAttribute('aria-invalid'),null);
  await setup.work(input);assert.equal(setup.hidden,true);const summary=f.root.querySelector('.analysis-confirmation');assert.equal(summary.hidden,false);assert.match(text(summary),/实际分析 2 页.*第 1、4 页/);assert.match(text(summary),/500,000 token/);assert.match(text(summary),/不分析第 2—3 页/);assert.ok(f.calls.every(([,method])=>method==='GET'));
  await walk(summary).find(n=>n.tagName==='BUTTON'&&text(n)==='返回修改').click();assert.equal(setup.hidden,false);assert.equal(summary.hidden,true);
  view.clear();const writes=[];let fail=true;
  const g=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:(url,options)=>{if(options.method==='POST'){writes.push(options.body);if(fail){fail=false;throw Error('network');}return{id:'saved'};}return source;}}),retryView=createBatchViews(g.ui);t.after(()=>retryView.clear());location.assign=()=>{};await retryView.view(g.root);await g.root.querySelector('form').work(input);
  const confirm=g.root.querySelector('.analysis-confirmation form');await assert.rejects(confirm.work(),/network/);await confirm.work();assert.equal(writes.length,2);assert.equal(writes[0].requestId,writes[1].requestId);assert.deepEqual(writes[0].pages,[1,4]);assert.equal(writes[0].confirmedTokenBudget,500000);
});

test('制作完成后默认跟随待办，手动筛选时保留教师选中的状态',t=>{
  const f=fixture(t,{respond:()=>({})});
  for(const manual of [false,true]){
    const state={},course={id:'c',lessonId:'one',status:'running'};
    const show=()=>createCurriculumLessons(f.ui,{plan:{proposal:{lessons:[{id:'one',title:'问候'}]},courseProgress:[course]},state,route:x=>x});
    const running=show();assert.equal(state.filter,'working');
    if(manual)walk(running).find(n=>n.tagName==='BUTTON'&&text(n)==='制作中 1').click();
    course.status='reviewable';const done=show();
    assert.equal(state.filter,manual?'working':'todo');
    assert.match(text(done),manual?/请切换至.*待处理/:/待预演确认/);
  }
});

test('审核页定位教学内容、预演和决定仅移动焦点，不替用户作出决定',async t=>{
  const draft={id:'d',state:'pending',revision:1,writable:true,proposal:syntheticProposal(),source:{title:'合成材料',revision:1,pages:[]},reviews:[],history:[],publications:[],latestReview:{id:'r'},capabilities:{review:true}};
  const f=fixture(t,{search:'?view=review&draft=d',respond:()=>draft});
  await createPublicationViews(f.ui).view(f.root);
  const jump=label=>walk(f.root.querySelector('.review-jumps')).find(n=>n.tagName==='BUTTON'&&text(n)===label).click();
  jump('预演记录');assert.equal(document.activeElement.tagName,'SUMMARY');assert.equal(document.activeElement.closest('details').open,true);
  jump('审核决定');assert.equal(document.activeElement,f.root.querySelector('.review-decision'));
  assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('发布准备说明区分公共旧修订与本机构范围，不提供自动共享入口',t=>{
  const f=fixture(t,{path:'/admin',respond:()=>({})}),info={scope:'platform_shared',ready:false,code:'course_use_required',materialId:'material',revision:1,latestRevision:2,publicRevision:2,canManageMaterial:true};
  const panel=createPublicationPreparation(f.ui,info);assert.match(text(panel),/分别确认引用材料修订 1/);assert.equal(panel.querySelector('a'),null);assert.equal(panel.querySelector('form'),null);
  assert.equal(createPublicationPreparation(f.ui,{...info,canManageMaterial:false}).querySelector('a'),null);
  assert.match(publicationMaterialMessage({scope:'tenant_private',ready:true,code:'ready'}),/无需开放到公共材料库/);
  assert.match(publicationMaterialMessage({...info,ready:true,code:'ready'}),/修订 1 已获公共使用许可/);
});

test('平台导航保持旧入口语义，问题和额度独立高亮，音色保持直接入口',()=>{
  for(const [query,url]of [['view=issues','/admin?view=issues'],['view=usage','/admin?view=usage'],['view=legacy','/admin?view=published'],['view=courses','/admin?view=authoring'],['view=materials&intent=create-course','/admin?view=authoring']])assert.equal(adminDestination(new URLSearchParams(query)),url);
  assert.ok(adminLinks.some(([href])=>href==='/admin?view=speech'));
});

test('新建和编辑图片设置都说明手动生成，旧开启值不显示自动开关',t=>{
  const f=fixture(t,{respond:()=>({})});
  for(const value of [{},{enabled:true},{enabled:false}]){
    const fields=createCurriculumArtFields(f.ui,value);assert.match(text(fields.root),/图片由你手动生成.*修改课程不会发起生图/);
    assert.equal(fields.root.querySelector('[name=artEnabled]'),null);assert.equal(fields.read({}).enabled,undefined);
  }
});

test('课程总览默认待办，筛选和页签不写数据，批量选择往返保留且排除已有课时',async t=>{
  const lessons=['todo','working','published','new'].map(id=>({id,title:id,pages:[1],goals:[],questions:[],dialogueSuitable:true}));
  const plan={id:'plan',title:'课程',revision:1,writable:true,sourceAvailable:true,canCreateBatch:true,maxCourses:10,requirements:{goal:''},source:{revision:1,unready:[]},jobs:[],proposal:{lessons,notes:[],unassigned:[]},courseProgress:[{lessonId:'todo',courseId:'todo',currentState:'preparation',currentLabel:'待确认配图',currentAction:'确认配图与声音'},{lessonId:'working',courseId:'working',currentState:'running'},{lessonId:'published',courseId:'published',currentState:'published'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan}),view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);
  const click=label=>walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)===label).click();
  assert.equal(f.root.querySelectorAll('.curriculum-lesson').length,1);assert.match(text(f.root.querySelector('.curriculum-lessons')),/待确认配图/);assert.equal(f.root.querySelector('.course-selection').hidden,true);
  click('制作中 1');assert.match(text(f.root.querySelector('.curriculum-lessons')),/working/);
  click('已发布 1');assert.match(text(f.root.querySelector('.curriculum-lessons')),/published/);
  click('全部 4');const ids=walk(f.root).filter(n=>n.id?.startsWith('lesson-')||n.id?.startsWith('batch-lesson-')).map(n=>n.id);assert.equal(new Set(ids).size,ids.length,'课时锚点不能与隐藏的批量选择项重复');
  click('批量制作');const selection=f.root.querySelector('.course-selection');assert.equal(selection.hidden,false);const boxes=selection.querySelectorAll('input[name=lesson]');assert.deepEqual(boxes.map(b=>b.value),['new']);boxes[0].checked=true;boxes[0].listeners.change();
  click('← 返回课时列表');click('课程设置');click('课时');click('批量制作');assert.equal(selection.hidden,false);assert.equal(boxes[0].checked,true);assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('只读和不能创建批次时仍可查看已有课时及旧规划之外的课时',async t=>{
  const plan={id:'plan',title:'课程',revision:1,writable:false,sourceAvailable:true,canCreateBatch:false,source:{revision:1,unready:[]},jobs:[],proposal:{lessons:[{id:'l',title:'已有课时',pages:[1],goals:[],questions:[],dialogueSuitable:true}],notes:[],unassigned:[]},courseProgress:[{lessonId:'l',courseId:'course',currentState:'pending'}],otherLessons:[{id:'older',title:'旧规划课时',state:'returned',action:'按退回意见修改'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan}),view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);
  assert.equal(f.root.querySelectorAll('.curriculum-lesson').length,2);assert.ok(walk(f.root).some(n=>n.href==='/admin?view=authoring&course=course&lessonStatus=todo&overview=lessons'));assert.ok(walk(f.root).some(n=>n.href==='/admin?view=authoring&course=older&lessonStatus=todo&overview=lessons'));assert.equal(f.root.querySelector('.course-selection'),null);assert.equal(controls(f.root).includes('批量制作'),false);
});

test('来源停用或新规划尚未完成，已有课时入口及制作记录仍保留',async t=>{
  for(const sourceAvailable of [false,true]){
    const plan={id:'plan',title:'课程',revision:0,writable:true,sourceAvailable,canCreateBatch:false,source:{revision:1,unready:[]},jobs:[],proposal:null,otherLessons:[{id:'older',title:'已有课时',state:'returned'}],productionHistory:[{id:'past',status:'ready',total:1}]};
    const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan}),view=createBatchViews(f.ui);
    try{await view.view(f.root);assert.ok(walk(f.root).some(n=>n.href==='/admin?view=authoring&course=older&lessonStatus=todo&overview=lessons'));assert.ok(walk(f.root).some(n=>n.href==='/admin?view=authoring&batch=past'));assert.equal(controls(f.root).includes('批量制作'),false);assert.ok(f.calls.every(([,method])=>method==='GET'));}finally{view.clear();}
  }
});
test('同页多次恢复使用新请求编号，网络失败重发与并发点击保留幂等性',async()=>{
  const ids=[];let fail=true,release;
  const send=createPlanActionSender(async(url,{body})=>{ids.push(body.requestId);if(fail){fail=false;throw Error('network');}return new Promise(resolve=>{release=resolve;});});
  await assert.rejects(send('/resume',{retryConfirmed:true}),/network/);
  const retry=send('/resume',{retryConfirmed:true}),duplicate=send('/resume',{retryConfirmed:true});
  assert.equal(retry,duplicate);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);release({status:'queued'});await retry;
  const later=send('/resume',{retryConfirmed:true});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ids.length,3);assert.notEqual(ids[1],ids[2]);release({status:'queued'});await later;
});
function fixture(t,{path='/org',search='',serviceAvailable=true,respond}){
  globalThis.document={title:'',addEventListener(){}};globalThis.window={addEventListener(){}};globalThis.location={pathname:path,search};
  t.after(()=>{for(const [key,value]of Object.entries(originalEnvironment))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
  const calls=[],root=el('main'),ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),
    field:(label,name,attrs={})=>el('label',{class:'form-field'},label,attrs.choices?el('select',{name},...attrs.choices.map(([value,title])=>el('option',{value},title))):el('input',{name,...attrs})),
    form:(label,fields,work)=>el('form',{work},...fields,el('button',{type:'submit'},label)),
    section:(title,...nodes)=>el('section',{class:'section'},el('h2',{},title),...nodes),heading:(...s)=>el('header',{class:'page-heading'},...s),empty:(...s)=>el('div',{},...s),dateText:()=>'',
    current:()=>({tenant:{id:'alpha',name:'合成机构'},membership:{roles:['org_owner']},serviceAvailable}),render:async()=>{},notice(){},
    api:async(url,options={})=>{calls.push([url,options.method??'GET']);return url.endsWith('/authoring-batches/setup')?{analysisTokenBudget:500000,writable:true}:respond(url,options);}};
  return {root,ui,calls};
}

test('模型等待上限单独保存，用量未知仅显示记录而不再要求手填核实',async t=>{
 const c={id:'model',name:'课程文字服务',model:'default',protocol:'codex',capability:'text',timeoutSeconds:600,validations:[]};
 const config={connections:[c],bindings:[],policy:{enabled:true,default_token_budget:500000,batch_max_courses:10,batch_concurrency:2},environment:{keyRefs:[],protocol:'openai-compatible'},studentDialogue:{model:'student'}};
 let submitted;const f=fixture(t,{path:'/admin',search:'?view=models',respond:(url,options)=>{if(options.method==='PUT')submitted=options.body;return url.endsWith('/usage')?[{id:'call',budget_kind:'course',purpose:'generate',status:'unknown',token_total:null}]:config;}}),view=createAuthoringViews(f.ui);t.after(()=>view.clear());
 await view.modelView(f.root);assert.ok(controls(f.root).includes('保存等待上限'));assert.equal(controls(f.root).includes('核实 token 用量'),false);assert.match(text(f.root),/用量未返回/);
 const editor=walk(f.root).find(n=>n.tagName==='FORM'&&n.querySelector('[name=timeoutMinutes]'));assert.equal(editor.querySelector('input').value,'10');
 await editor.work({timeoutMinutes:'20'});
 const writes=f.calls.filter(([,method])=>method!=='GET');assert.equal(writes.length,1);assert.deepEqual(writes[0],['/api/platform/authoring-models/model/timeout','PUT']);assert.deepEqual(submitted,{timeoutSeconds:1200});
});

test('材料慢查询不重叠，旧页面迟到失败不会停掉新材料的进度查询',async t=>{
  const originalSet=globalThis.setInterval,originalClear=globalThis.clearInterval,ticks=[],cleared=[];
  globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=id=>cleared.push(id);
  t.after(()=>{globalThis.setInterval=originalSet;globalThis.clearInterval=originalClear;});
  let rejectOld,oldReads=0,newReads=0;
  const source=id=>({id,title:`材料 ${id}`,kind:'text',state:'active',writable:true,allowAdapt:false,revision:1,pageCount:0,files:[],pages:[],job:{status:'running'}});
  const f=fixture(t,{path:'/admin',search:'?view=materials&material=old',respond:url=>{
    if(url.endsWith('/access'))return{writable:true};
    if(url.endsWith('/duplicates'))return[];
    if(url.endsWith('/old')&&oldReads++>0)return new Promise((_,reject)=>{rejectOld=reject;});
    if(url.endsWith('/new')){newReads++;return source('new');}
    return source('old');
  }}),views=createMaterialViews(f.ui);t.after(()=>views.clear());
  await views.view(f.root);const old=ticks[0]();await ticks[0]();assert.equal(oldReads,2);
  location.search='?view=materials&material=new';f.root.replaceChildren();await views.view(f.root);
  const before=cleared.length;rejectOld(Error('late network failure'));await old;
  assert.equal(cleared.length,before);await ticks[1]();assert.equal(newReads,2);assert.doesNotMatch(text(f.root),/暂时无法获取进度/);
});

test('材料进度临时读取失败后继续检查，离开后迟到详情不再挂载',async t=>{
  const originalSet=globalThis.setInterval,originalClear=globalThis.clearInterval,ticks=[];
  globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=()=>{};
  t.after(()=>{globalThis.setInterval=originalSet;globalThis.clearInterval=originalClear;});
  let reads=0,release;
  const source={id:'m',title:'进度材料',kind:'text',state:'active',writable:true,allowAdapt:false,revision:1,pageCount:0,files:[],pages:[],job:{status:'running'}};
  const f=fixture(t,{path:'/admin',search:'?view=materials&material=m',respond:url=>{
    if(url.endsWith('/access'))return{writable:true};if(url.endsWith('/duplicates'))return[];
    reads++;if(reads===2)throw Error('temporary');if(reads===4)return new Promise(resolve=>{release=resolve;});return source;
  }}),views=createMaterialViews(f.ui);t.after(()=>views.clear());
  await views.view(f.root);await ticks[0]();assert.match(text(f.root),/正在重新检查/);
  await ticks[0]();assert.doesNotMatch(text(f.root),/正在重新检查/);assert.equal(reads,3);
  f.root.replaceChildren();const late=views.view(f.root);await new Promise(resolve=>setImmediate(resolve));
  views.clear();const before=text(f.root),count=ticks.length;release(source);await late;
  assert.equal(text(f.root),before);assert.equal(ticks.length,count);
});

test('环节模型区分未启用、测试通过待启用、已启用，不能把待启用显示为未设置',async t=>{
  for(const [purpose,purposeLabel]of [['understand','材料理解'],['generate','课程生成'],['review','内容复核']]){
  const service={id:'model',name:'合成模型',model:'synthetic',protocol:'openai-compatible',baseURL:'https://example.invalid',credentialSource:'encrypted',validations:[]};
  const passed={...service,validations:[{purpose,passed:true}]};
  for(const [connections,bindings,pending,label,display]of [
    [[],[],false,'选择模型','未启用模型'],
    [[service],[],false,'选择模型','未启用模型'],
    [[{...service,validations:[{purpose,passed:false}]}],[],false,'选择模型','未启用模型'],
    [[{...service,validations:[{purpose:purpose==='understand'?'review':'understand',passed:true}]}],[],false,'选择模型','未启用模型'],
    [[passed],[],true,'选择并启用','合成模型'],
    [[passed,{...passed,id:'second',name:'另一个模型'}],[],true,'选择并启用','多个模型可启用'],
    [[passed],[{purpose,connection_id:'model'}],false,'查看模型','合成模型'],
    [[{...passed,revoked:true}],[],false,'选择模型','未启用模型'],
    [[{...passed,replacedBy:'replacement'}],[],false,'选择模型','未启用模型'],
  ]){
    const config={connections,bindings,policy:{enabled:true,default_token_budget:500000,batch_max_courses:10,batch_concurrency:2},environment:{keyRefs:[],protocol:'openai-compatible'},studentDialogue:{model:'synthetic-student'}};
    const f=fixture(t,{path:'/admin',search:'?view=models',respond:url=>url.endsWith('/usage')?[]:config});
    await createAuthoringViews(f.ui).modelView(f.root);
    const card=walk(f.root).find(n=>n.class==='config-purpose'&&text(n.children[0])===purposeLabel);
    assert.ok(card);assert.equal(text(card).includes('测试通过 · 待启用'),pending);assert.match(text(card),new RegExp(display));
    assert.ok(controls(card).includes(label));assert.equal(text(card).includes('未设置模型'),false);
    assert.equal(controls(card).includes(`启用${purposeLabel}`),pending);assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
  }
});

test('模型管理完整流程测试仅保留一个入口，通过后隐藏；过程详情不进入界面',async t=>{
  for(const status of ['passed','failed','running']){
    const c={id:'model',name:'合成模型',model:'synthetic',protocol:'openai-compatible',baseURL:'https://example.invalid',credentialSource:'encrypted',validations:[],workflowTest:{id:'workflow',status}};
    const config={connections:[c],bindings:[],policy:{enabled:true,default_token_budget:500000,batch_max_courses:10,batch_concurrency:2},environment:{keyRefs:[],protocol:'openai-compatible'},studentDialogue:{model:'synthetic-student'}};
    const f=fixture(t,{path:'/admin',search:'?view=models',respond:url=>url.endsWith('/usage')?[]:config});
    const view=createAuthoringViews(f.ui);t.after(()=>view.clear());await view.modelView(f.root);view.clear();
    const panel=walk(f.root).find(n=>n.class==='panel-stack'&&text(n).includes('完整流程 ·'));
    assert.ok(panel);
    assert.equal(controls(panel).filter(s=>s==='测试完整流程').length,status==='failed'?1:0);
    assert.equal(controls(panel).filter(s=>s==='测试中').length,status==='running'?1:0);
    assert.match(text(panel),new RegExp(`完整流程 · ${status==='passed'?'测试通过':status==='running'?'测试中':'测试未通过'}`));
    assert.doesNotMatch(text(panel),/diagnostic|machineReview|schema/u);
    assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
});

test('完整流程失败显示本次总结果，不把历史单项复核失败冒充本次失败环节',async t=>{
  const c={id:'model',name:'合成模型',model:'synthetic',protocol:'openai-compatible',baseURL:'https://example.invalid',credentialSource:'encrypted',validations:[{purpose:'understand',passed:true},{purpose:'generate',passed:true},{purpose:'review',passed:false}],workflowTest:{id:'workflow',status:'failed'}};
  const config={connections:[c],bindings:[{purpose:'understand',connection_id:'model'},{purpose:'generate',connection_id:'model'}],policy:{enabled:true,default_token_budget:500000,batch_max_courses:10,batch_concurrency:2},environment:{keyRefs:[],protocol:'openai-compatible'},studentDialogue:{model:'synthetic-student'}};
  const f=fixture(t,{path:'/admin',search:'?view=models',respond:url=>url.endsWith('/usage')?[]:config});
  await createAuthoringViews(f.ui).modelView(f.root);
  const rendered=text(f.root);
  assert.match(rendered,/完整流程：测试未通过/u);assert.match(rendered,/完整流程 · 测试未通过/u);
  assert.doesNotMatch(rendered,/内容复核[： ·]+测试未通过|材料理解[： ·]+测试未通过/u);
  assert.match(rendered,/材料理解 · 已启用/u);assert.match(rendered,/课程生成 · 已启用/u);assert.match(rendered,/内容复核 · 未启用/u);
  assert.doesNotMatch(rendered,/vision|图像.*校验|diagnostic/u);assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('审核队列按实际权限和服务状态区分审核、发布与只读入口',async t=>{
  for(const cap of [{canReview:true,canPublish:false,writable:true},{canReview:false,canPublish:true,writable:true},{canReview:true,canPublish:true,writable:false}]){
    const f=fixture(t,{search:'?view=review',respond:()=>({capabilities:cap,items:[{id:'a',title:'待审课',approval:'pending',revision:1},{id:'b',title:'已审课',approval:'approved',revision:1}]})});
    await createPublicationViews(f.ui).view(f.root);const labels=controls(f.root,'a');
    assert.equal(labels.includes('查看并审核'),cap.canReview&&cap.writable);
    assert.equal(labels.includes('核对发布'),cap.canPublish&&cap.writable);
    assert.ok(labels.includes(cap.canReview&&cap.writable?'查看并审核':'查看审核详情'));
    assert.ok(labels.includes(cap.canPublish&&cap.writable?'核对发布':'查看审核结果'));
  }
});

test('仅审核或发布教师的空列表不引导至无权使用的制作页',async t=>{
  for(const view of ['review','published'])for(const canAuthor of [true,false]){
    const f=fixture(t,{path:'/teach',search:`?view=${view}`,respond:()=>({items:[],capabilities:{canAuthor,canReview:true,writable:true}})});
    await createPublicationViews(f.ui).view(f.root);
    assert.equal(walk(f.root).some(n=>n.href==='/teach?view=authoring'),canAuthor);
    assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
});

test('审核详情说明交接责任和服务暂停；来源失效仍可退回但不能通过',async t=>{
  for(const mode of ['publisher-pending','reviewer-approved','suspended','source-invalid']){
    const d={id:'draft',revision:1,state:mode==='reviewer-approved'?'approved':'pending',proposal:mode==='source-invalid'?null:syntheticProposal(),source:{title:'合成材料',revision:1,pages:[]},reviews:[],history:[],publications:[],latestReview:{id:'review'},writable:mode!=='suspended',capabilities:{review:mode==='source-invalid',publish:mode==='publisher-pending'}};
    const f=fixture(t,{path:'/teach',respond:()=>d});await createPublicationViews(f.ui).reviewInWorkspace(f.root,'draft',{workspace:true});
    if(mode==='publisher-pending')assert.match(text(f.root),/等待有审核权限的人员/);
    if(mode==='reviewer-approved')assert.match(text(f.root),/审核已通过，尚未上线.*有发布权限/);
    if(mode==='suspended')assert.match(text(f.root),/机构服务暂不可用/);
    if(mode==='source-invalid'){assert.match(text(f.root),/来源不可用，暂不能通过审核/);assert.ok(controls(f.root).includes('不通过，退回修改'));assert.equal(controls(f.root).includes('审核通过'),false);}
    assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
});

test('课时预算耗尽指向有权处理的人，保留记录且没有无效继续入口',async t=>{
  for(const canManageBudget of [true,false]){
    const j={id:'job',status:'waiting_service',stage:'understand',writable:true,canManageBudget,models:{enabled:true,missing:[],savedAvailable:true,currentAvailable:true,changed:false},budget:{limit:100,used:100,charged:100,remaining:0}};
    const f=fixture(t,{path:'/teach',search:'?view=authoring&job=job',respond:()=>j}),view=createAuthoringViews(f.ui);t.after(()=>view.clear());await view.view(f.root);
    assert.match(text(f.root),canManageBudget?/打开预算设置/:/联系机构负责人或教务管理员/);
    assert.ok(walk(f.root).some(n=>n.href==='/teach?view=authoring&job=job&details=production'));assert.equal(controls(f.root).includes('继续制作'),false);
    location.search+='&details=production';f.root.replaceChildren();await view.view(f.root);assert.equal(controls(f.root).includes('调整 token 预算'),canManageBudget);
  }
});

test('恢复预算后使用当前可用状态，旧暂停原因不再冒充当前故障',async t=>{
  for(const remaining of [0,100]){
    const j={id:'job',status:'waiting_service',stage:'generate',reason:'课程 token 预算已用完',writable:true,models:{enabled:true,missing:[],savedAvailable:true,currentAvailable:true,changed:false},budget:{limit:200,used:200-remaining,charged:200-remaining,remaining}};
    const f=fixture(t,{path:'/teach',search:'?view=authoring&job=job',respond:()=>j}),view=createAuthoringViews(f.ui);t.after(()=>view.clear());await view.view(f.root);
    assert.equal(controls(f.root).includes('继续制作'),remaining>0);
    if(remaining){assert.match(text(f.root),/已具备继续条件/);assert.match(text(f.root),/上次暂停原因/);assert.doesNotMatch(text(f.root),/核对来源与制作权限/);}
    else assert.doesNotMatch(text(f.root),/已具备继续条件/);
  }
});

test('机构服务停止后制作进度只读，不能继续、切模型或采用候选；恢复后入口返回',async t=>{
  for(const writable of [false,true])for(const status of ['waiting_service','failed','needs_input','reviewable']){
    const job={id:'job',title:'合成课',status,stage:'generate',writable,operation:status==='reviewable'?'revise':'create',baseRevision:1,
      understanding:status==='needs_input'?{summary:'已理解',questions:['角色是谁？'],facts:[],assumptions:[]}:null,
      candidate:status==='reviewable'?{activities:[]}:null,diff:[],models:{enabled:true,missing:[],savedAvailable:true,currentAvailable:true,changed:true}};
    const f=fixture(t,{search:'?view=authoring&job=job',respond:()=>job});await createAuthoringViews(f.ui).view(f.root);
    const labels=controls(f.root);const actionable=labels.some(s=>/继续|尝试|采用这次修改/u.test(s));assert.equal(actionable,writable,`${status} writable=${writable}`);
    if(!writable)assert.match(text(f.root),/制作记录仍可查看/u);
    assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
});

test('拆课候选在只读时保留内容但隐藏采用操作',async t=>{
  for(const writable of [false,true]){
    const f=fixture(t,{search:'?view=authoring&batchPlan=plan',respond:()=>({id:'plan',title:'合成方案',revision:1,writable,sourceAvailable:true,
      source:{revision:1,unready:[]},jobs:[{id:'j',status:'reviewable',completedSegments:1,totalSegments:1,baseRevision:1,candidate:{},diff:[]}],proposal:null})});
    await createBatchViews(f.ui).view(f.root);assert.equal(controls(f.root).includes('采用拆课修改'),writable);assert.match(text(f.root),/拆课修改候选/u);
  }
});

test('暂停的拆课只在课程管理恢复，材料页不查询或展示分析进度',async t=>{
  for(const mode of ['ready','missing','budget','unresolved','running','readonly','unknown']){
    const available=mode!=='missing';
    const plan={id:'plan',title:'合成方案',revision:0,writable:mode!=='readonly',sourceAvailable:true,
      source:{revision:1,unready:[]},proposal:null,
      budget:{id:'budget',limit:500000,used:0,remaining:mode==='budget'?0:500000,unresolved:mode==='unresolved'?1:0,running:mode==='running'?1:0},
      models:{enabled:true,currentAvailable:available,savedAvailable:false,changed:true,missing:available?[]:['understand']},
      jobs:[{id:'j',status:'waiting_service',completedSegments:0,totalSegments:17,retryMayInvoke:mode==='unknown',reason:'制作暂不可用，已完成片段保留。请核对服务状态后继续。'}]};
    const source={id:'m',title:'合成材料',kind:'pdf',state:'active',canEdit:true,writable:true,allowAdapt:true,canManage:false,revision:1,pageCount:1,files:[],
      pages:[{number:1,text:'Hello',state:'ready'}],preparation:{status:'planning',planId:'plan',excludedPages:[]}};
    const f=fixture(t,{path:'/admin',search:'?view=materials&material=m',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/duplicates')?[]:url.includes('/authoring-batches/')?plan:source});
    await createMaterialViews(f.ui).view(f.root);
    assert.equal(text(f.root).includes('模型已就绪，等待继续分析'),false,mode);
    assert.equal(controls(f.root,'a').includes('继续分析'),false,mode);
    assert.equal(controls(f.root,'a').includes('检查模型服务与课程制作开关'),false,mode);assert.equal(f.calls.some(([url])=>url.includes('authoring-batches')),false);
    const b=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});
    await createBatchViews(b.ui).view(b.root);
    assert.equal(text(b.root).includes('模型已就绪，等待继续分析'),mode==='ready',mode);
    if(mode==='ready'){
      const progress=b.root.querySelector('.curriculum-analysis-progress');
      assert.ok(controls(progress).includes('使用当前模型继续'));
      assert.ok(controls(progress).includes('更新进度'));
      assert.equal(progress.querySelector('.plan-progress-history').open,false);
      assert.ok(b.root.children.indexOf(progress)<b.root.children.indexOf(b.root.querySelector('.curriculum-tabs')));
      assert.doesNotMatch(text(b.root),/制作暂不可用|等待模型或服务就绪|检查模型服务与课程制作开关/u);
    }
    assert.ok([...f.calls,...b.calls].every(([,method])=>method==='GET'));
  }
});

test('班级归档或机构服务停止后不可调整截止时间，报告和收回操作仍保留',async t=>{
  for(const [serviceAvailable,status]of [[true,'active'],[false,'active'],[true,'archived']]){
    const f=fixture(t,{serviceAvailable,respond:url=>url.endsWith('/courses')?[]:[{id:'task',title:'合成任务',status:'active',recipients:1}]});
    await createLearningViews(f.ui).assignments(f.root,{id:'class',status,students:[]},'org');
    assert.equal(text(f.root).includes('调整截止时间'),serviceAvailable&&status==='active');
    assert.equal(text(f.root).includes('调整参加学生'),serviceAvailable&&status==='active');
    assert.ok(controls(f.root).includes('查看班级报告'));assert.ok(controls(f.root).includes('收回任务'));
  }
});

test('活动不可开始时提示与按钮一致，服务恢复后重新显示开始入口',async t=>{
  for(const [enabled,status,canStart]of [[true,'active',true],[false,'active',true],[true,'withdrawn',true],[true,'active',false]]){
    const available=enabled&&status==='active'&&canStart;
    const f=fixture(t,{path:'/learn',respond:()=>({enabled,records:[],tasks:[{id:'task',title:'合成练习',status,courseStatus:'active',classStatus:'active',enrollmentStatus:'active',availability:{canStart},
      progress:{completed:false,completedActivities:0,totalActivities:1,activities:[{id:'a',title:'问候',ready:true,blockedBy:[]}]}}]})});
    await createLearningViews(f.ui).learner(f.root);assert.equal(controls(f.root).includes('开始练习'),available);assert.equal(text(f.root).includes('可以开始'),available);
    if(!available)assert.match(text(f.root),/暂不可开始/u);
  }
});

test('学生开始完整情境前明确选角，已有练习直接续用本次身份',async t=>{
  for(const activeSessionId of [undefined,'ongoing']){
    const f=fixture(t,{path:'/learn',respond:()=>({enabled:true,records:[],tasks:[{id:'task',title:'做客',status:'active',courseStatus:'active',classStatus:'active',enrollmentStatus:'active',availability:{canStart:true,canContinue:true},
      progress:{completed:false,completedActivities:0,totalActivities:1,activities:[{id:'visit',title:'做客',ready:true,blockedBy:[],activeSessionId,roles:[{id:'host',nameZh:'主人'},{id:'guest',nameZh:'客人'}]}]}}]})});
    let submitted,navigated;f.ui.api=async(url,options={})=>options.method==='POST'?(submitted=options.body,{id:'new'}):({enabled:true,records:[],tasks:[{id:'task',title:'做客',status:'active',courseStatus:'active',classStatus:'active',enrollmentStatus:'active',availability:{canStart:true,canContinue:true},progress:{completed:false,completedActivities:0,totalActivities:1,activities:[{id:'visit',title:'做客',ready:true,blockedBy:[],activeSessionId,roles:[{id:'host',nameZh:'主人'},{id:'guest',nameZh:'客人'}]}]}}]});
    location.assign=url=>{navigated=url;};await createLearningViews(f.ui).learner(f.root);
    const start=walk(f.root).find(n=>n.tagName==='BUTTON'&&['开始练习','继续练习'].includes(text(n))),select=f.root.querySelector('[name=roleId]');
    if(activeSessionId){assert.equal(select,null);await start.work();assert.equal(submitted,undefined);assert.match(navigated,/session=ongoing/u);}
    else{assert.equal(start.disabled,true);assert.equal(select.value,'');select.value='guest';select.listeners.change();assert.equal(start.disabled,false);await start.work();assert.equal(submitted.roleId,'guest');assert.equal(submitted.activityId,'visit');assert.match(navigated,/session=new/u);}
  }
});

test('只读或停止使用的材料入口不承诺整理、选用或制作',async t=>{
  for(const writable of [false,true]){
    const f=fixture(t,{search:'?view=materials&scope=public',respond:url=>url.endsWith('/access')?{writable}:url.endsWith('/selections')?[{id:'s',materialId:'retired',title:'选用记录',state:'retired',pages:[1]}]:
      {items:[{id:'retired',title:'已停止材料',state:'retired',kind:'pdf',canEdit:true},{id:'active',title:'可用材料',state:'active',kind:'pdf',canEdit:false,allowAdapt:true}]}});
    await createMaterialViews(f.ui).view(f.root);const links=controls(f.root,'a');assert.equal(links.includes('查看与整理'),false);assert.equal(links.includes('查看并选用'),false);
    assert.equal(links.includes('前往课程制作'),false);assert.equal(links.includes('查看选用版本'),false);assert.doesNotMatch(text(f.root),/历史材料选用记录/);assert.equal(f.calls.some(([url])=>url.endsWith('/selections')),false);
  }
});

test('清空课程后只提供新建入口，旧选页链接和不存在的课程不会显示修改或直接制作表单',async t=>{
  for(const query of ['', '&selection=removed', '&curriculum=removed']){
    const f=fixture(t,{path:'/admin',search:`?view=authoring${query}`,respond:url=>url.includes('/authoring-batches')?{groups:[]}:{courses:[],writable:true}});
    const view=createAuthoringViews(f.ui);await view.view(f.root);
    assert.equal(f.root.querySelector('form'),null);assert.ok(controls(f.root,'a').includes('新建课程'));assert.doesNotMatch(text(f.root),/手动指定单课材料|调整课时划分|生成修改候选/);
    assert.equal(f.calls.some(([url])=>url.includes('/selections')),false);assert.ok(f.calls.every(([,method])=>method==='GET'));
    assert.match(text(f.root),query.includes('curriculum')?/课程记录已不存在/:/还没有课程/);view.clear();
  }
});

test('新建课程仅选择材料，不查询或引导已有课程，同一材料可重复用于新建',async t=>{
  let destination;
  const f=fixture(t,{path:'/admin',search:'?view=materials&intent=create-course',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/authoring-batches')?{groups:[{materialId:'old',current:{id:'plan'}}]}:{items:[{id:'old',title:'已有课程材料',state:'active',kind:'text',allowAdapt:true},{id:'new',title:'新材料',state:'active',kind:'text',allowAdapt:true}]}});
  globalThis.location.assign=url=>destination=url;
  const view=createMaterialViews(f.ui);await view.view(f.root);
  assert.match(text(f.root),/选择课程材料/);assert.doesNotMatch(text(f.root),/历史材料选用记录/);
  const links=walk(f.root).filter(n=>n.tagName==='A');
  assert.equal(links.filter(n=>text(n)==='使用这份材料继续').length,2);
  assert.ok(links.some(n=>n.href==='/admin?view=authoring&batchStart=old'));
  assert.ok(links.some(n=>n.href==='/admin?view=authoring&batchStart=new'));
  assert.equal(f.calls.some(([url])=>url.includes('authoring-batches')),false);
  assert.doesNotMatch(text(f.root),/继续已有课程/);
  assert.equal(links.some(n=>n.href.includes('intent=create-course&material=')),false);
  await walk(f.root).find(n=>n.tagName==='FORM'&&text(n).includes('查找材料')).work({search:'新'});
  assert.match(destination,/intent=create-course.*search=/);
  assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
});

test('新建课程上传后直接设置课程，禁止静默保存为不可改编材料',async t=>{
  let destination, payload;
  const f=fixture(t,{path:'/admin',search:'?view=materials&intent=create-course',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/authoring-batches')?{groups:[]}:{items:[]}});
  globalThis.location.assign=url=>destination=url;
  const view=createMaterialViews(f.ui);await view.view(f.root);
  const upload=walk(f.root).find(n=>n.tagName==='FORM'&&n.elements.files);
  upload.elements.files.files=[];
  const data={kind:'text',title:'测试课程',text:'Hello',usageNote:'自编',adapt:'on'};
  await assert.rejects(upload.work({...data,adapt:''}),/需要允许材料/);
  view.clear();
  const g=fixture(t,{path:'/admin',search:'?view=materials&intent=create-course',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/authoring-batches')?{groups:[]}:{items:[]}});
  globalThis.location.assign=url=>destination=url;
  const read=g.ui.api;g.ui.api=async(url,options)=>{if(options?.method==='POST'){payload=options.body;return{id:'uploaded',files:[]};}return read(url,options);};
  const next=createMaterialViews(g.ui);await next.view(g.root);
  const form=walk(g.root).find(n=>n.tagName==='FORM'&&n.elements.files);form.elements.files.files=[];await form.work(data);
  assert.equal(payload.prepareCourses,undefined);assert.equal(payload.reviewPages,undefined);
  assert.equal(destination,'/admin/authoring/new/uploaded');next.clear();
});

test('材料就绪状态在课程设置同页呈现，未就绪时可填写但不能开始分析',async t=>{
  for(const [writable,ready]of [[true,true],[true,false],[false,true]]){
    const source={id:'m',title:'共享材料',kind:'text',state:'active',canEdit:false,writable,allowAdapt:true,revision:1,pageCount:1,files:[],pages:[{number:1,text:'Hello',state:ready?'ready':'failed'}]};
    const f=fixture(t,{search:'?view=authoring&batchStart=m',respond:()=>source});
    const view=createBatchViews(f.ui);await view.view(f.root);
    assert.match(text(f.root.querySelector('.course-material-summary')),writable&&ready?/材料已就绪.*1 页可用/:writable?/尚未就绪/:/不能用于课程制作/);
    const setup=f.root.querySelector('form');assert.equal(Boolean(setup),writable);
    if(setup){assert.ok(setup.elements.title);assert.equal(setup.querySelector('button[type=submit]').disabled,!ready);}
    if(writable&&!ready)assert.match(text(f.root),/联系材料提供者/);
    assert.doesNotMatch(text(f.root),/确认课程材料|下一步：设置课程/);
    assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
  }
});

test('旧材料确认链接直接替换为课程设置，不再展示中间步骤',async t=>{
  for(const path of ['/admin','/org','/teach']){
    let destination;
    const f=fixture(t,{path,search:'?view=materials&intent=create-course&material=m',respond:()=>{throw Error('不应查询材料');}});location.replace=url=>{destination=url;};
    const view=createMaterialViews(f.ui);await view.view(f.root);assert.equal(destination,`${path}/authoring/new/m`);assert.equal(f.root.children.length,0);assert.equal(f.calls.length,0);view.clear();
  }
});

test('新建时材料状态和可选只读预览与课程信息同页，材料维护仍在材料库',async t=>{
  const source={id:'m',title:'已选教材',kind:'pdf',state:'active',canEdit:true,writable:true,allowAdapt:true,revision:4,pageCount:1,files:[],pages:[{number:1,text:'Preview only sentence.',state:'ready'}],job:{status:'succeeded',progress:{completed:1,total:1}}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>source});
  const view=createBatchViews(f.ui);await view.view(f.root);
  assert.match(text(f.root.querySelector('.course-material-summary')),/已选教材.*修订 4.*共 1 页.*材料已就绪/);
  assert.ok(f.root.querySelector('form').elements.title);assert.equal(f.root.querySelector('form').elements.title.value,'');assert.equal(f.root.querySelector('button[type=submit]').disabled,false);
  assert.equal(text(f.root).includes('重新整理全部页面'),false);assert.equal(text(f.root).includes('Preview only sentence.'),false);
  const preview=f.root.querySelector('.course-material-preview');assert.equal(preview.open,false);assert.match(text(preview.querySelector('summary')),/可选/);
  preview.open=true;await preview.listeners.toggle();assert.match(text(preview),/Preview only sentence/);assert.equal(preview.querySelector('form'),null);assert.equal(preview.querySelector('textarea'),null);assert.equal(preview.querySelector('input'),null);
  assert.ok(walk(f.root).some(n=>n.href==='/admin?view=materials&intent=create-course'&&text(n).includes('重新选择材料')));assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
  const g=fixture(t,{path:'/admin',search:'?view=materials&material=m',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/duplicates')?[]:source});
  const management=createMaterialViews(g.ui);await management.view(g.root);assert.ok(controls(g.root).includes('重新整理全部页面'));assert.ok(controls(g.root).includes('保存这页'));management.clear();
});

test('材料整理进度就地更新，保留课程输入且不会并发查询或自动开始分析',async t=>{
  const originalSet=globalThis.setInterval,originalClear=globalThis.clearInterval,ticks=[],cleared=[];
  globalThis.setInterval=fn=>{ticks.push(fn);return ticks.length;};globalThis.clearInterval=id=>cleared.push(id);
  t.after(()=>{globalThis.setInterval=originalSet;globalThis.clearInterval=originalClear;});
  let reads=0,resolveStatus;
  const source={id:'m',title:'上传教材',kind:'pdf',state:'active',canEdit:true,writable:true,allowAdapt:true,revision:1,pageCount:2,files:[{uploaded:true}],pages:[],job:{status:'running',progress:{completed:0,total:2}}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>++reads===1?source:new Promise(resolve=>{resolveStatus=resolve;})});
  const view=createBatchViews(f.ui);await view.view(f.root);t.after(()=>view.clear());
  const setup=f.root.querySelector('form'),submit=setup.querySelector('button[type=submit]');setup.elements.title.value='四年级口语';setup.elements.goal.value='完整情境表达';
  assert.equal(submit.disabled,true);await assert.rejects(setup.work({title:'四年级口语',pages:'',minutes:'10'}),/等待材料就绪/);
  const pending=ticks[0]();await ticks[0]();assert.equal(reads,2);
  resolveStatus({...source,revision:2,pages:[{number:1,state:'ready'},{number:2,state:'ready'}],job:{status:'succeeded'}});await pending;
  assert.equal(f.root.querySelector('form'),setup);assert.equal(setup.elements.title.value,'四年级口语');assert.equal(setup.elements.goal.value,'完整情境表达');assert.equal(submit.disabled,false);
  assert.match(text(f.root.querySelector('.course-material-summary')),/修订 2.*材料已就绪.*2 页可用/);assert.ok(cleared.includes(1));assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('课程设置保留缺文件、候选待确认和全部排除的阻止状态，旧方案不替代新课程表单',async t=>{
  const source={id:'m',title:'教材',kind:'pdf',state:'active',canEdit:true,writable:true,allowAdapt:true,revision:1,pageCount:1,files:[{uploaded:true}],pages:[{number:1,state:'ready'}],preparation:{id:'old',status:'planned',planId:'old-plan'}};
  for(const override of [{},{files:[{uploaded:false}]},{pages:[{number:1,state:'ready',candidateText:'待核对'}]},{pages:[{number:1,state:'ready',excluded:true}]}]){
    const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>({...source,...override})}),view=createBatchViews(f.ui);await view.view(f.root);
    const setup=f.root.querySelector('form');assert.ok(setup);assert.equal(setup.elements.title.value,'');assert.equal(setup.querySelector('button[type=submit]').disabled,Object.keys(override).length>0);assert.doesNotMatch(text(f.root),/查看本次课程分析/);assert.ok(f.calls.every(([url,method])=>method==='GET'&&!url.includes('authoring-batches')));view.clear();
  }
});

test('材料整理已完成时不指向不存在的继续按钮；可续做时显示对应指引',async t=>{
  for(const canResume of [false,true]){
    const source={id:'m',title:'合成材料',kind:'pdf',state:'active',canEdit:true,writable:true,allowAdapt:false,canManage:false,revision:1,pageCount:1,files:[],
      pages:[{number:1,text:'Hello',state:'ready'}],job:{status:canResume?'interrupted':'succeeded',canResume,progress:{completed:1,total:1}}};
    const f=fixture(t,{search:'?view=materials&material=m',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/duplicates')?[]:source});
    await createMaterialViews(f.ui).view(f.root);assert.equal(controls(f.root).includes('继续整理'),canResume);assert.equal(text(f.root).includes('上方“继续整理”'),canResume);
  }
});

test('设置课程提交独立名称与要求，沿用材料但不绑定已有课程',async t=>{
  let saved,destination;
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>({id:'m',title:'共享教材',revision:3,pageCount:10,writable:true,state:'active',allowAdapt:true,pages:Array.from({length:10},(_,i)=>({number:i+1,state:'ready'}))})});
  const read=f.ui.api;f.ui.api=async(url,options)=>{if(options?.method==='POST'){saved=options.body;return{id:'new-plan'};}return read(url,options);};globalThis.location.assign=url=>destination=url;
  const view=createBatchViews(f.ui);await view.view(f.root);
  const form=walk(f.root).find(n=>n.tagName==='FORM');await form.work({title:'口语提高班',pages:'3-6',goal:'完整回答',minutes:'10'});
  assert.equal(saved,undefined);await walk(f.root).find(n=>n.tagName==='FORM'&&text(n).includes('确认并开始分析')).work();
  assert.equal(saved.title,'口语提高班');assert.equal(saved.materialId,'m');assert.equal(saved.curriculumId,undefined);assert.deepEqual(saved.pages,[3,4,5,6]);assert.match(destination,/\/authoring\/plans\/new-plan$/);view.clear();
});

test('材料库查看与整理只维护材料，即使有关联课程记录也不查询或展示课程流程',async t=>{
  for(const preparation of [null,{id:'prep',status:'awaiting_pages',excludedPages:[1]},{id:'prep',status:'planned',planId:'plan',excludedPages:[]}]){
    const source={id:'m',title:'共享教材',kind:'text',state:'active',canEdit:true,writable:true,allowAdapt:true,revision:2,version:3,pageCount:1,files:[],pages:[{number:1,text:'Hello',state:'ready'}],preparation};
    const f=fixture(t,{path:'/admin',search:'?view=materials&material=m',respond:url=>{assert.equal(url.includes('authoring'),false);return url.endsWith('/access')?{writable:true}:url.endsWith('/duplicates')?[]:source;}});
    const view=createMaterialViews(f.ui);await view.view(f.root);
    assert.doesNotMatch(text(f.root),/课程准备|准备课程建议|课程课时|设置课程|分析范围|拆课/);assert.equal(f.root.querySelector('[name=excludedPages]'),null);
    assert.ok(controls(f.root).includes('保存这页'));assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
  }
});

test('材料库上传只安排文件整理，改编许可不创建课程意图，重试沿用同一整理请求',async t=>{
  for(const adapt of ['on','']){
    let destination,failParse=true;const writes=[];
    const f=fixture(t,{path:'/admin',search:'?view=materials',respond:url=>url.endsWith('/access')?{writable:true}:{items:[]}});
    const read=f.ui.api;f.ui.api=async(url,options={})=>{
      if(options.method){writes.push({url,method:options.method,body:options.body});
        if(url.endsWith('/parse')){if(failParse){failParse=false;throw Error('temporary local response failure');}return{id:'parse-job'};}
        return options.method==='PUT'?{ok:true}:{id:'saved',version:7,files:[{id:'file'}]};
      }return read(url,options);
    };location.assign=url=>{destination=url;};
    const view=createMaterialViews(f.ui);await view.view(f.root);const upload=walk(f.root).find(n=>n.tagName==='FORM'&&n.elements.files);
    upload.elements.files.files=[{name:'source.pdf',type:'application/pdf',size:8}];const data={kind:'pdf',title:'材料原件',usageNote:'自编',adapt};
    await assert.rejects(upload.work(data),/temporary local response/);await upload.work(data);
    const created=writes.filter(x=>x.url==='/api/platform/materials');assert.equal(created.length,1);assert.equal(created[0].body.prepareCourses,undefined);assert.equal(created[0].body.reviewPages,undefined);assert.equal(created[0].body.allowAdapt,adapt==='on');
    const parses=writes.filter(x=>x.url.endsWith('/parse'));assert.equal(parses.length,2);assert.equal(parses[0].body.requestId,parses[1].body.requestId);assert.equal(parses[0].body.version,7);assert.deepEqual(parses[0].body.pages,[]);
    assert.ok(writes.every(x=>!x.url.includes('authoring')&&!x.url.endsWith('/prepare')&&!x.url.endsWith('/scope')));assert.equal(destination,'/admin/materials?material=saved');view.clear();
  }
});

test('材料库补传原件后只进入文件整理，不进入课程准备',async t=>{
  const source={id:'m',title:'待补传材料',kind:'pdf',state:'active',canEdit:true,writable:true,allowAdapt:true,version:4,revision:1,pageCount:0,pages:[],files:[{id:'file',name:'source.pdf',expected_size:8,uploaded:false}]},writes=[];
  const f=fixture(t,{path:'/admin',search:'?view=materials&material=m',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/duplicates')?[]:source});
  const read=f.ui.api;f.ui.api=async(url,options={})=>{if(options.method){writes.push({url,...options});return{ok:true};}return read(url,options);};
  const view=createMaterialViews(f.ui);await view.view(f.root);const file=f.root.querySelector('#resume-material-files');file.files=[{name:'source.pdf',size:8}];const form=walk(f.root).find(n=>n.tagName==='FORM'&&n.contains(file));await form.work();
  assert.deepEqual(writes.map(x=>[x.url,x.method]),[['/api/platform/materials/m/files/file','PUT'],['/api/platform/materials/m/parse','POST']]);assert.equal(writes[1].body.version,4);assert.deepEqual(writes[1].body.pages,[]);view.clear();
});

test('设置课程带回已选范围，名称必填且不会用材料名替代，确认后才发送分析请求',async t=>{
  let saved,destination;const source={id:'m',title:'共享教材',revision:2,pageCount:6,writable:true,state:'active',allowAdapt:true,pages:Array.from({length:6},(_,i)=>({number:i+1,state:'ready'})),preparation:{id:'prep',status:'awaiting_pages',excludedPages:[1,6]}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m&preparation=prep',respond:()=>source});
  const read=f.ui.api;f.ui.api=async(url,options={})=>{if(options.method==='POST'){saved=options.body;return{id:'new-plan'};}return read(url,options);};location.assign=url=>{destination=url;};
  const view=createBatchViews(f.ui);await view.view(f.root);const form=walk(f.root).find(n=>n.tagName==='FORM');
  assert.equal(form.elements.title.value,'');assert.equal(form.elements.title.required,true);assert.equal(form.elements.pages.value,'2-5');assert.equal(saved,undefined);
  await assert.rejects(form.work({title:'  ',pages:'2-5',minutes:'12'}),/请先填写课程名称/);assert.equal(saved,undefined);
  await form.work({title:'完整做客口语',pages:'2-5',ageNotes:'四年级',goal:'完整情境',minutes:'12'});
  assert.equal(saved,undefined);await walk(f.root).find(n=>n.tagName==='FORM'&&text(n).includes('确认并开始分析')).work();
  assert.equal(saved.title,'完整做客口语');assert.equal(saved.preparationId,'prep');assert.deepEqual(saved.pages,[2,3,4,5]);assert.equal(saved.ageNotes,'四年级');assert.equal(saved.minutes,12);assert.match(destination,/\/authoring\/plans\/new-plan$/);view.clear();
});

test('新建课程可一次选择整课配图设置，改变画风不提前分析或生图',async t=>{
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>({id:'m',title:'教材',revision:1,pageCount:4,pages:[1,2,3,4].map(number=>({number,state:'ready'})),writable:true,state:'active',allowAdapt:true})});
  let saved;const read=f.ui.api;f.ui.api=async(url,options={})=>{if(options.method==='POST'){saved=options.body;return{id:'plan'};}return read(url,options);};location.assign=()=>{};
  const view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);const form=f.root.querySelector('form');
  assert.equal(form.elements.artEnabled,undefined);assert.match(text(form),/图片由你手动生成/);assert.equal(saved,undefined);
  await form.work({title:'课程',pages:'1-4',minutes:'10',artEnabled:'on',artStyleId:'soft-watercolor-v1',artAvatarKB:'15',artBackgroundKB:'250'});
  assert.equal(saved,undefined);await walk(f.root).find(n=>n.tagName==='FORM'&&text(n).includes('确认并开始分析')).work();
  assert.deepEqual(saved.artSettings,{styleId:'soft-watercolor-v1',limits:{avatarKB:15,backgroundKB:250}});
});

test('课程详情补设图片只更新课程设置，不重新分析或创建课时批次',async t=>{
  const artSettings={version:1,enabled:false,styleId:'warm-storybook-v1',style:'温暖儿童绘本',limits:{avatarKB:20,backgroundKB:300},styles:[{id:'warm-storybook-v1',name:'温暖儿童绘本'},{id:'clean-cartoon-v1',name:'清爽卡通'}]};
  const plan={id:'plan',title:'课程',revision:0,writable:true,sourceAvailable:true,source:{revision:1,unready:[]},jobs:[],artSettings};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});document.body=f.root;
  const writes=[],read=f.ui.api;f.ui.api=async(url,options={})=>{if(options.method==='PUT'){writes.push({url,body:options.body});plan.artSettings={...artSettings,...options.body,version:2};return plan.artSettings;}return read(url,options);};
  const view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);assert.equal(writes.length,0);
  const host=f.root.querySelector('.curriculum-settings');assert.match(text(host),/手动生成图片/);await walk(host).find(n=>n.tagName==='BUTTON'&&text(n)==='课程图片设置').click();
  const editor=host.querySelector('form');await editor.work({artEnabled:'on',artStyleId:'clean-cartoon-v1',artAvatarKB:'15',artBackgroundKB:'200'});
  assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/platform/authoring-batches/plans/plan/art-settings');assert.equal(writes[0].body.version,1);assert.equal(writes[0].body.enabled,undefined);assert.match(text(host),/手动生成图片/);
});

test('批次页专注制作进度，不提供整课图片配置表单',async t=>{
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batch=batch',respond:()=>({id:'batch',planId:'plan',title:'课程',total:1,state:'active',status:'working',sourceAvailable:true,writable:true,warnings:[],courses:[{id:'lesson',title:'课时',pages:[1,2],status:'running',jobId:'job'}]})});
  const view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);assert.match(text(f.root),/逐课进度/);assert.doesNotMatch(text(f.root),/课程图片设置|保存画风|头像上限/);assert.equal(f.root.querySelector('form'),null);
});

test('开始分析后返回原课程设置页只提供已有进度，不重复创建课程',async t=>{
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m&preparation=prep',respond:()=>({id:'m',title:'教材',revision:2,pageCount:6,writable:true,state:'active',allowAdapt:true,preparation:{id:'prep',status:'planned',planId:'saved-plan'}})});
  const view=createBatchViews(f.ui);await view.view(f.root);assert.equal(f.root.querySelector('form'),null);assert.ok(controls(f.root,'a').includes('查看本次课程分析'));assert.ok(walk(f.root).some(n=>n.href==='/admin?view=authoring&batchPlan=saved-plan'));assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
});

test('拆课结构问题可直接自动修复，无需填写人工意见',async t=>{
  const plan={id:'plan',title:'口语课',revision:0,writable:true,sourceAvailable:true,source:{revision:1,unready:[]},proposal:null,
    models:{enabled:true,savedAvailable:true,currentAvailable:true,changed:false,missing:[]},budget:{remaining:1000,running:0,unresolved:0},
    jobs:[{id:'job',status:'failed',stage:'synthesize',completedSegments:17,totalSegments:17,retryMayInvoke:true,recovery:{attempts:0,maximum:2,feedback:'',issues:['第 75 页被遗漏。']}}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});document.body=f.root;
  const writes=[],read=f.ui.api;f.ui.api=async(url,options={})=>{if(options.method==='POST')writes.push({url,body:options.body});return read(url,options);};
  const view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);const panel=f.root.querySelector('.plan-recovery');
  assert.match(text(panel),/尚未执行自动修复/);assert.equal(panel.querySelector('form').elements.feedback.value,'');assert.equal(writes.length,0);
  await walk(panel).find(n=>n.tagName==='BUTTON'&&text(n)==='自动修复并继续').click();
  assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/platform/authoring-batches/plans/plan/jobs/job/resume');assert.equal(writes[0].body.retryConfirmed,true);assert.equal(writes[0].body.feedback,undefined);
});

test('首份拆课汇总失败保留可选教学意见入口，意见确认后继续同一任务',async t=>{
  const plan={id:'plan',title:'口语课',revision:0,writable:true,sourceAvailable:true,source:{revision:1,unready:[]},proposal:null,
    models:{enabled:true,savedAvailable:true,currentAvailable:true,changed:false,missing:[]},budget:{remaining:1000,running:0,unresolved:0},
    jobs:[{id:'job',status:'failed',stage:'synthesize',completedSegments:17,totalSegments:17,retryMayInvoke:true,recovery:{attempts:1,maximum:2,feedback:'保留完整情境',issues:['第 75 页被遗漏。']}}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});document.body=f.root;
  const writes=[],read=f.ui.api;f.ui.api=async(url,options={})=>{if(options.method==='POST')writes.push({url,body:options.body});return read(url,options);};
  const view=createBatchViews(f.ui);t.after(()=>view.clear());await view.view(f.root);
  const panel=f.root.querySelector('.plan-recovery');assert.match(text(panel),/第 75 页被遗漏.*17 段材料分析已保留/);
  const launch=walk(panel).find(n=>n.tagName==='BUTTON'&&text(n)==='补充教学要求后继续（可选）');assert.ok(launch);await launch.click();
  const editor=panel.querySelector('form');assert.equal(editor.elements.feedback.value,'保留完整情境');assert.equal(writes.length,0);
  const pending=editor.work({feedback:'将第75页纳入对应主题'});assert.equal(writes.length,0);
  walk(f.root.querySelector('.confirm-dialog')).find(n=>n.tagName==='BUTTON'&&text(n)==='提交意见并继续').click();await pending;
  assert.equal(writes.length,1);assert.equal(writes[0].url,'/api/platform/authoring-batches/plans/plan/jobs/job/resume');assert.equal(writes[0].body.feedback,'将第75页纳入对应主题');assert.equal(writes[0].body.retryConfirmed,true);assert.equal(writes[0].body.useCurrentModels,false);
});

test('拆课修复只读或预算受限时仍显示问题和上次意见，不开放付费恢复入口',async t=>{
  for(const mode of ['readonly','budget','models']){
    const plan={id:'plan',title:'口语课',revision:0,writable:mode!=='readonly',sourceAvailable:true,source:{revision:1,unready:[]},proposal:null,
      models:{enabled:true,savedAvailable:mode!=='models',currentAvailable:mode!=='models',changed:false,missing:[]},budget:{remaining:mode==='budget'?0:1000,running:0,unresolved:mode==='unresolved'?1:0},
      jobs:[{id:'job',status:'failed',stage:'synthesize',completedSegments:17,totalSegments:17,recovery:{attempts:2,maximum:2,feedback:'保留原意见',issues:['需要说明共用页用途。']}}]};
    const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan}),view=createBatchViews(f.ui);await view.view(f.root);
    assert.match(text(f.root.querySelector('.plan-recovery')),/需要说明共用页用途.*保留原意见/);assert.equal(controls(f.root).includes('自动修复并继续'),false);assert.equal(controls(f.root).includes('补充教学要求后继续（可选）'),false);assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
  }
});

test('当前制作或待处理批次直接可见，已完成批次折叠且保留进度入口',async t=>{
  const plan={id:'plan',title:'课程',revision:0,writable:true,sourceAvailable:true,source:{revision:1,unready:[]},jobs:[],productionHistory:[{id:'working',total:2,working:2,status:'working'},{id:'failed',total:1,needsAttention:1,status:'needs_attention'},{id:'ready',total:3,status:'ready'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});
  const view=createBatchViews(f.ui);await view.view(f.root);
  const host=f.root.querySelector('.course-batches');assert.match(text(host.children[0]),/当前课时批次/);
  const activeLinks=walk(host.children[0]).filter(n=>n.tagName==='A');assert.deepEqual(activeLinks.map(n=>n.href),['/admin?view=authoring&batch=working','/admin?view=authoring&batch=failed']);
  assert.equal(host.children[1].tagName,'DETAILS');assert.ok(!host.children[1].open);assert.ok(text(host.children[1]).includes('已完成与已停止批次'));view.clear();
});

test('时间线追加去重，阅读历史时保持滚动位置，并提供回到最新入口',t=>{
  const f=fixture(t,{respond:()=>({})}),view=createPlanProgress(f.ui,{refresh:()=>{},actions:()=>[]});
  const plan={jobs:[{id:'j',status:'running',stage:'scan',completedSegments:1,totalSegments:17}],timeline:[{id:'a',at:'2026-10-21T01:00:00Z',kind:'completed',title:'第 1 段完成'}]};
  view.update(plan);const region=view.root.querySelector('.plan-timeline'),first=view.root.querySelector('.plan-timeline-event');
  region.scrollTop=20;region.scrollHeight=1000;region.clientHeight=300;
  plan.timeline.push({id:'b',at:'2026-10-21T01:01:00Z',kind:'completed',title:'第 2 段完成'});view.update(plan);view.update(plan);
  assert.equal(region.scrollTop,20);assert.equal(view.root.querySelector('.plan-timeline-event'),first);
  assert.equal(view.root.querySelectorAll('.plan-timeline-event').length,2);
  const latest=walk(view.root).find(n=>n.tagName==='BUTTON'&&text(n)==='查看最新进度');assert.equal(latest.hidden,false);
  latest.work();assert.equal(region.scrollTop,1000);assert.equal(latest.hidden,true);
});

test('完成后展示成果与入口并收起过程，待采用候选、只读和全部阻塞不会误导制作',t=>{
  const f=fixture(t,{respond:()=>({})});let jumps=0;
  const view=createPlanProgress(f.ui,{refresh:()=>{},actions:()=>[],showResult:()=>{jumps++;}});
  const lesson={id:'one',dialogueSuitable:true,questions:[]};
  const plan={canCreateBatch:true,proposal:{lessons:[lesson]},jobs:[{id:'job',status:'running',stage:'scan',completedSegments:1,totalSegments:2}],milestones:[]};
  view.update(plan);const history=view.root.querySelector('.plan-progress-history');assert.equal(history.open,true);
  plan.jobs[0]={...plan.jobs[0],status:'adopted',stage:'synthesize',completedSegments:2};view.update(plan);
  assert.equal(history.open,false);assert.match(text(view.root),/拆课方案已就绪/);assert.match(text(view.root),/1 节可进入制作/);
  assert.equal(view.root.querySelector('progress').hidden,true);
  const action=walk(view.root).find(n=>n.tagName==='BUTTON'&&text(n)==='查看并选择课程');action.work();assert.equal(jumps,1);
  history.open=true;view.update(plan);assert.equal(history.open,true);
  plan.jobs[0]={...plan.jobs[0],status:'reviewable',baseRevision:1,candidate:{lessons:[lesson,{...lesson,id:'two'}]}};view.update(plan);
  assert.match(text(view.root),/拆课修改待确认/);assert.match(text(view.root),/共 2 节课程建议/);assert.equal(action.textContent,'查看修改差异');
  plan.jobs[0].status='adopted';plan.proposal.lessons[0].questions=['待核对'];view.update(plan);
  assert.match(text(view.root),/课程建议有待核对/);assert.equal(action.textContent,'查看课程建议');
  plan.canCreateBatch=false;view.update(plan);assert.match(text(view.root),/当前暂不可创建制作批次/);
});

test('成果更新复用节点并移除过时暂停，后台开始完成日志不进入成果时间线',t=>{
  const f=fixture(t,{respond:()=>({})}),view=createPlanProgress(f.ui,{refresh:()=>{},actions:()=>[]});
  const plan={jobs:[{id:'j',status:'failed',stage:'scan',completedSegments:1,totalSegments:2}],timeline:[{id:'raw',kind:'started',title:'开始汇总'}],milestones:[{id:'saved',kind:'completed',title:'已理解 1 / 2 段',at:'2026-10-21T01:00:00Z'},{id:'paused',kind:'failed',title:'分析暂停',at:'2026-10-21T01:01:00Z'}]};
  view.update(plan);const row=view.root.querySelector('.plan-timeline-event');
  plan.jobs[0].status='running';plan.milestones=[{...plan.milestones[0],title:'材料理解完成'}];view.update(plan);
  assert.equal(view.root.querySelector('.plan-timeline-event'),row);assert.equal(view.root.querySelectorAll('.plan-timeline-event').length,1);
  assert.match(text(row),/材料理解完成/);assert.doesNotMatch(text(view.root),/开始汇总|分析暂停/);
});

test('课程选择实时计数，按单元与选满批次均守住上限，未选课程保留且清空后不可提交',async t=>{
  const lessons=Array.from({length:13},(_,i)=>({id:`l${i}`,title:`课程${i}`,unit:i<8?'Unit 1':'Unit 2',pages:[i+1],goals:[],questions:i===12?['待核对']:[],dialogueSuitable:true,prerequisites:[]}));
  const plan={id:'plan',title:'选择测试',revision:1,writable:true,sourceAvailable:true,canCreateBatch:true,maxCourses:10,requirements:{goal:''},source:{revision:1,unready:[]},jobs:[{id:'j',status:'adopted',completedSegments:1,totalSegments:1}],proposal:{basis:'inferred',notes:[],unassigned:[],lessons}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});await createBatchViews(f.ui).view(f.root);
  const bar=f.root.querySelector('.batch-selection-bar'),submit=bar.querySelector('button[type=submit]'),boxes=f.root.querySelectorAll('input[type=checkbox]').filter(b=>b.name==='lesson');
  const click=label=>walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)===label).onclick();
  assert.equal(submit.disabled,true);assert.match(text(bar),/已选 0 节/);assert.match(text(bar),/另有 12 节/);
  click('选入 Unit 1（8 节可选）');assert.equal(boxes.filter(b=>b.checked).length,8);assert.equal(text(submit),'开始制作所选 8 个课时');
  click('选入 Unit 2（4 节可选）');assert.equal(boxes.filter(b=>b.checked).length,10);assert.match(text(bar),/该单元另有 2 节未选/);assert.match(text(bar),/另有 2 节可制作课时未选/);assert.equal(boxes[12].checked,false);
  boxes[10].checked=true;boxes[10].listeners.change();assert.equal(boxes[10].checked,false);assert.match(text(bar),/请先取消一节/);
  boxes[0].checked=false;boxes[0].listeners.change();boxes[10].checked=true;boxes[10].listeners.change();assert.equal(count(),10);
  click('清空选择');assert.equal(count(),0);assert.equal(submit.disabled,true);
  click('选满本批（最多 10 节）');assert.equal(count(),10);assert.equal(submit.disabled,false);
  assert.equal(lessons.length,13);assert.ok(f.calls.every(([,method])=>method==='GET'));
  function count(){return boxes.filter(b=>b.checked).length;}
});

test('已有失败制作和工作稿直接回到原课程，选满本批不会重复创建',async t=>{
  const lessons=['a','b','c'].map(id=>({id,title:`课程 ${id}`,unit:'Unit 1',pages:[1],goals:[],questions:[],dialogueSuitable:true,prerequisites:[]}));
  const plan={id:'plan',title:'合成材料',revision:1,writable:true,sourceAvailable:true,canCreateBatch:true,maxCourses:10,requirements:{goal:''},source:{revision:1,unready:[]},jobs:[],proposal:{basis:'inferred',notes:[],unassigned:[],lessons},courseProgress:[{lessonId:'a',jobId:'failed',batchId:'batch',status:'failed'},{lessonId:'b',jobId:'done',draftId:'draft',batchId:'batch',status:'reviewable',approval:'unreviewed'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});await createBatchViews(f.ui).view(f.root);
  walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)==='选满本批（最多 10 节）').onclick();
  const boxes=f.root.querySelectorAll('input[type=checkbox]').filter(b=>b.name==='lesson');assert.deepEqual(boxes.filter(b=>b.checked).map(b=>b.value),['c']);
  const links=walk(f.root).filter(n=>n.tagName==='A');assert.ok(links.some(n=>n.href.includes('course=failed')));assert.ok(links.some(n=>n.href.includes('course=done')));
  assert.match(text(f.root),/制作未完成|待预演/);assert.doesNotMatch(text(f.root),/另建草稿|保留原稿/);assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('单元选择标明剩余数量，已进入批次或无可选课时时禁用，混合单元只选未开始的课时',async t=>{
  const lessons=['a','b','c','d','e'].map((id,i)=>({id,title:`课时 ${id}`,unit:i<2?'Unit 1':i<4?'Unit 2':'Unit 3',pages:[i+1],goals:[],questions:i===4?['待核对']:[],dialogueSuitable:true,prerequisites:[]}));
  const plan={id:'plan',title:'防重选择',revision:1,writable:true,sourceAvailable:true,canCreateBatch:true,maxCourses:10,requirements:{goal:''},source:{revision:1,unready:[]},jobs:[],proposal:{basis:'inferred',notes:[],unassigned:[],lessons},courseProgress:[{lessonId:'a',jobId:'running',status:'running'},{lessonId:'b',jobId:'failed',status:'failed'},{lessonId:'c',jobId:'done',status:'reviewable',approval:'unreviewed'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan}),views=createBatchViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  const control=label=>walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)===label),boxes=f.root.querySelectorAll('input[type=checkbox]').filter(b=>b.name==='lesson');
  assert.equal(control('Unit 1 · 已进入批次').disabled,true);assert.equal(control('Unit 3 · 暂无可选课时').disabled,true);
  assert.equal(control('清空选择').disabled,true);assert.equal(control('选入 Unit 2（1 节可选）').disabled,false);
  control('选入 Unit 2（1 节可选）').onclick();assert.deepEqual(boxes.filter(b=>b.checked).map(b=>b.value),['d']);
  assert.equal(control('Unit 2 · 已选完').disabled,true);assert.equal(control('选满本批（最多 10 节）').disabled,true);
  control('清空选择').onclick();assert.equal(control('选入 Unit 2（1 节可选）').disabled,false);
  // Stale/programmatic checkbox changes cannot add an already-started lesson.
  assert.deepEqual(boxes.map(b=>b.value),['d','e']);boxes[1].checked=true;boxes[1].listeners.change();assert.equal(boxes[1].checked,false);
  assert.equal(control('请先选择课时').disabled,true);
  assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('课程恢复首屏给出当前课名、单个返回入口与重试，已保存理解默认收起',async t=>{
  const job={id:'job',title:'做客基本表达',sourceTitle:'英语四年级',batchId:'batch',status:'failed',stage:'generate',writable:true,reason:'旧笼统原因',guidance:{detail:'生成内容未符合课程格式，已保存材料理解。'},understanding:{summary:'已完成的摘要',assumptions:[],facts:[]},models:{enabled:true,missing:[],savedAvailable:true,currentAvailable:true,changed:false}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&job=job',respond:()=>job});await createAuthoringViews(f.ui).view(f.root);
  assert.match(text(f.root),/做客基本表达/);assert.match(text(f.root),/生成内容未符合课程格式/);assert.doesNotMatch(text(f.root),/检查后重新尝试|供应商|旧笼统原因/);
  assert.equal(walk(f.root).filter(n=>n.tagName==='A'&&text(n)==='返回课程').length,1);
  const action=walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)==='重新生成课程');assert.ok(action);assert.equal(action.parent.tagName,'SECTION');
  const saved=walk(f.root).find(n=>n.tagName==='DETAILS'&&text(n).includes('已保存的材料理解'));assert.ok(saved);assert.ok(!saved.open);assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('首次制作暂停时直达当前工作稿和人工处理，最新状态覆盖过时列表状态',async t=>{
  const review={ready:false,summary:'疑点待核对',issues:['参观任务需要核对角色'],unverified:[{issue:'参观任务需要核对角色'}]};
  const job={id:'job',title:'合成课程',operation:'create',status:'needs_revision',stage:'review',draftId:'draft',writable:true,review};
  const draft={id:'draft',proposal:syntheticProposal(),revision:1,selectionId:'selection',review,writable:true,editable:true,approval:'unreviewed',previews:[]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&course=course',respond:url=>url.endsWith('/job')?job:url.includes('/drafts/')?draft:{courses:[{id:'course',jobId:'job',state:'running',curriculumId:'curriculum'}],jobs:[]}});
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  const handoff=f.root.querySelector('.studio-compose');assert.ok(handoff);
  assert.match(text(handoff),/处理意见并修改/);assert.match(text(f.root.querySelector('.studio-header')),/需要核对问题/);
  assert.doesNotMatch(text(f.root),/正在制作|查看课程与继续完善/);
  globalThis.location.search='?view=authoring&draft=draft&handoff=review';
  f.ui.api=async(url)=>{f.calls.push([url,'GET']);return url.includes('/drafts/')?draft:{jobs:[]};};
  f.root.replaceChildren();const draftViews=createAuthoringViews(f.ui);t.after(()=>draftViews.clear());await draftViews.view(f.root);
  const dialog=f.root.querySelector('.studio-compose');
  assert.match(text(f.root),/参观任务需要核对角色/);
  assert.ok(dialog.querySelector('textarea'));assert.match(text(dialog),/生成修改候选/);assert.equal(f.root.querySelector('.studio-handoff'),null);
  assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('修改候选暂停也有同名人工接手入口，包含最新方案与意见，打开不调用模型',async t=>{
  const review={ready:false,summary:'待确认',issues:['请核对角色'],unverified:[{issue:'请核对角色'}]};
  const job={id:'job',title:'候选课程',operation:'revise',status:'needs_revision',stage:'review',draftId:'draft',writable:true,review,candidate:syntheticProposal(),models:{savedAvailable:true,currentAvailable:true,changed:false}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&job=job',respond:()=>job});const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  const dialog=f.root.querySelector('.studio-handoff');assert.ok(dialog);dialog.querySelector('summary').click();assert.equal(dialog.open,true);
  assert.match(text(dialog),/请核对角色/);assert.match(text(dialog),/对照当前方案/);assert.match(text(dialog),/生成修改候选/);
  assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('复核用语翻译后仍展示原疑点并保留人工入口，不因技术字段改变处理流程',async t=>{
  for(const mixed of [false,true]){
    const technical='demoRules 只匹配 welcome，demoFullRules 要求全部词语。';
    const review={ready:false,summary:technical,issues:[technical,...(mixed?['伙伴回应与学生提问不对应']:[])],unverified:[{issue:technical}]};
    const draft={id:'draft',proposal:syntheticProposal(),revision:1,selectionId:'selection',review,writable:true,editable:true,approval:'unreviewed',previews:[]};
    const f=fixture(t,{path:'/admin',search:'?view=authoring&draft=draft',respond:url=>url.includes('/drafts/')?draft:{jobs:[]}});
    const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
    assert.doesNotMatch(text(f.root),/demoRules|demoFullRules|platformTextVersion|schemaVersion|系统生成结构|原始复核记录/);
    if(mixed)assert.match(text(f.root),/伙伴回应与学生提问不对应/);
    assert.match(text(f.root),/需要人工核对/);assert.match(text(f.root),/预演中的表达识别方式/);
    const dialog=f.root.querySelector('.studio-compose');assert.ok(dialog);
    assert.match(text(f.root),/只匹配 welcome/);assert.match(text(dialog),/具体修改要求/);assert.equal(f.root.querySelector('.studio-handoff'),null);
    const radios=walk(dialog).filter(n=>n.tagName==='INPUT'&&n.type==='radio');
    assert.deepEqual(radios.map(n=>n.value),['fix','keep','custom']);
    assert.ok(radios.every(n=>!n.checked));assert.doesNotMatch(text(dialog),/先重新核实|补充说明（选填）/);
    const input=dialog.querySelector('textarea');assert.equal(input.required,false);assert.equal(input.disabled,true);assert.equal(input.parent.hidden,true);
    radios[2].checked=true;radios[2].listeners.change();
    assert.equal(input.required,true);assert.equal(input.disabled,false);assert.equal(input.parent.hidden,false);
    input.value='接受其他合理表达';radios[2].checked=false;radios[0].checked=true;radios[0].listeners.change();
    assert.equal(input.required,false);assert.equal(input.disabled,true);assert.equal(input.parent.hidden,true);
    radios[0].checked=false;radios[2].checked=true;radios[2].listeners.change();
    assert.equal(input.value,'接受其他合理表达');assert.equal(input.required,true);
    assert.ok(!controls(f.root).includes('继续自动完善'));
    assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
});

test('课程制作首屏展示整门课程和制作中的课时，两类搜索互不影响',async t=>{
  const list={writable:true,courses:[{id:'lesson-a',materialId:'book',title:'Unit 1 做客',state:'unreviewed'},
    {id:'lesson-b',materialId:'book',title:'Unit 1 待客',state:'failed',needsAttention:true}]};
  const plans={groups:[{materialId:'book',title:'英语四年级',current:{id:'plan',lessonCount:25,status:'reviewable'},history:[]}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring',respond:url=>url.endsWith('/authoring-batches')?plans:list});
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  const lessons=walk(f.root).find(n=>n.tagName==='SECTION'&&text(n.querySelector('h2'))==='最近处理的课时');
  const courses=walk(f.root).find(n=>n.tagName==='SECTION'&&text(n.querySelector('h2'))==='整门课程');
  assert.ok(courses);assert.ok(!courses.closest('details'));
  assert.equal(lessons.querySelectorAll('.course-row').length,2);
  assert.match(text(f.root),/显示 1 \/ 1 门课程/);assert.match(text(f.root),/英语四年级/);
  assert.ok(walk(f.root).some(n=>n.tagName==='A'&&n.href.includes('course=lesson-a')));
  assert.ok(walk(f.root).some(n=>n.tagName==='A'&&n.href.includes('curriculum=book')));
  const search=f.root.querySelector('[aria-label="搜索制作中的课时"]');search.value='不存在';search.listeners.input();
  assert.equal(lessons.querySelectorAll('.course-row').length,0);assert.match(text(lessons),/暂无匹配课时/);
  assert.equal(courses.querySelectorAll('.course-row').length,1);
  search.value='';search.listeners.input();
  const courseSearch=f.root.querySelector('[aria-label="搜索课程"]');courseSearch.value='不存在';courseSearch.listeners.input();
  assert.equal(courses.querySelectorAll('.course-row').length,0);assert.equal(lessons.querySelectorAll('.course-row').length,2);
  assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('片段失败展示原因及对应重试入口，预算不足时不承诺可以重试，查看不调用模型',async t=>{
  for(const remaining of [500000,0]){
    const plan={id:'plan',title:'合成方案',revision:0,writable:true,sourceAvailable:true,source:{revision:1,unready:[]},proposal:null,
      budget:{remaining},models:{enabled:true,missing:[],savedAvailable:true,currentAvailable:true,changed:false},
      jobs:[{id:'j',status:'failed',stage:'scan',completedSegments:7,totalSegments:17,retryMayInvoke:true,
        reason:'拆课方案未通过来源、遗漏或依赖检查',guidance:{title:'第 8 段材料分析未完成',reason:'返回内容格式不符合要求。前 7 段已保存。',retryLabel:'重试第 8 段'}}]};
    const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});
    await createBatchViews(f.ui).view(f.root);
    assert.match(text(f.root),/第 8 段材料分析未完成/);assert.match(text(f.root),/前 7 段已保存/);
    assert.doesNotMatch(text(f.root),/需要检查|来源、遗漏或依赖检查/);
    assert.equal(controls(f.root).includes('重试第 8 段'),remaining>0);
    if(!remaining)assert.match(text(f.root),/预算已用完/);
    assert.ok(f.calls.every(([,method])=>method==='GET'));
  }
});

test('拆课轮询和手动更新只更新局部，保留表单、时间线节点且离开页面忽略迟到响应',async t=>{
  const oldSet=globalThis.setInterval,oldClear=globalThis.clearInterval;let tick,resolveNext,fetchCount=0,wholePageRenders=0;
  globalThis.setInterval=fn=>{tick=fn;return 1;};globalThis.clearInterval=()=>{};
  t.after(()=>{globalThis.setInterval=oldSet;globalThis.clearInterval=oldClear;});
  const plan={id:'plan',title:'合成方案',revision:1,writable:true,sourceAvailable:true,canCreateBatch:true,maxCourses:10,requirements:{goal:''},source:{revision:1,unready:[]},
    jobs:[{id:'j',status:'running',stage:'scan',completedSegments:1,totalSegments:17}],timeline:[{id:'a',kind:'completed',title:'第 1 段完成',at:'2026-10-21T01:00:00Z'}],
    proposal:{basis:'inferred',notes:[],unassigned:[],lessons:[]}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:async()=>{fetchCount++;if(fetchCount===3)return new Promise(resolve=>{resolveNext=resolve;});return structuredClone(plan);}});
  f.ui.render=async()=>{wholePageRenders++;};const views=createBatchViews(f.ui);await views.view(f.root);
  const form=f.root.querySelector('form'),input=form.elements.goal;input.value='保留我正在输入的内容';form.listeners.input();
  const first=f.root.querySelector('.plan-timeline-event');
  plan.revision=2;plan.jobs[0].completedSegments=2;plan.timeline.push({id:'b',kind:'completed',title:'第 2 段完成',at:'2026-10-21T01:01:00Z'});
  tick();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.root.querySelector('form'),form);assert.equal(input.value,'保留我正在输入的内容');assert.equal(f.root.querySelector('.plan-timeline-event'),first);
  assert.equal(f.root.querySelectorAll('.plan-timeline-event').length,2);assert.match(text(f.root),/已理解 2 \/ 17/);assert.equal(wholePageRenders,0);
  assert.match(text(f.root),/拆课修订 2/);
  const refresh=walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)==='更新进度');const pending=refresh.work();views.clear();
  resolveNext({...plan,jobs:[{...plan.jobs[0],completedSegments:3}]});await pending;
  assert.match(text(f.root),/已理解 2 \/ 17/);assert.equal(wholePageRenders,0);
});

test('工作台按课程合并跨状态待办，超过三项可展开且保留直达入口',async t=>{
  const items=Array.from({length:5},(_,i)=>({id:String(i),kind:'lesson',title:`课时${i}`,status:i?'待预演确认':'生成未完成',action:i?'预演并确认':'查看原因并继续',href:`/admin?view=authoring&course=${i}`}));
  const data={scopeLabel:'平台',area:'platform',capabilities:{author:true},quickLinks:[],alerts:[],recent:[],todo:[{key:'authoring',count:1,title:'制作待处理',items:[items[0]]},{key:'preview',count:4,title:'待预演确认',items:items.slice(1)}],courseTodos:[{title:'英语四年级',href:'/admin?view=authoring&curriculum=book',lessonCount:5,courseCount:0,items}]};
  const f=fixture(t,{respond:()=>data});await createWorkspaceHomeViews(f.ui).view(f.root,'platform');
  assert.doesNotMatch(text(f.root),/继续工作|运行提醒/);
  assert.ok(walk(f.root).some(n=>n.tagName==='A'&&text(n).includes('查看全部课时')&&n.href.includes('curriculum=book')));
  assert.equal(f.root.querySelectorAll('.home-task-group').length,1);
  const group=f.root.querySelector('.home-task-group');assert.match(text(group),/英语四年级/);assert.match(text(group),/5 个课时待处理/);
  assert.equal(group.tagName,'DETAILS');assert.equal(group.attrs.open,'');
  assert.match(text(group.children[0]),/英语四年级.*收起课时/);
  assert.equal(group.querySelector('.home-course-lessons').children.filter(n=>n.tagName==='A').length,3);
  const more=group.querySelector('.home-course-more');assert.ok(!more.open);assert.match(text(more),/查看全部待办/);
  assert.equal(more.querySelectorAll('a').length,2);assert.ok(more.querySelector('a').href.includes('course=3'));
});

test('工作台有运行提醒时保留提醒与处理入口，无待办时显示清晰空态',async t=>{
  const data={scopeLabel:'平台',area:'platform',capabilities:{author:true},quickLinks:[],alerts:[{title:'服务到期',detail:'需要续期',href:'/admin',items:[]}],recent:[{title:'不应再重复展示'}],todo:[],courseTodos:[]};
  const f=fixture(t,{respond:()=>data});await createWorkspaceHomeViews(f.ui).view(f.root,'platform');
  assert.match(text(f.root),/运行提醒/);assert.match(text(f.root),/服务到期/);assert.match(text(f.root),/目前没有待处理事项/);
  assert.doesNotMatch(text(f.root),/继续工作|不应再重复展示/);assert.ok(f.root.querySelector('.home-columns'));
});


test('模型服务表单按文字和图片分开选择，Codex 隐藏地址密钥并提交正确用途',async t=>{
  const posts=[],textService={id:'text',name:'Codex文字',model:'default',protocol:'codex',capability:'text',credentialSource:'codex',validations:[]},imageService={id:'image',name:'Codex配图',model:'image_gen',protocol:'codex',capability:'image',credentialSource:'codex',validations:[],imageTest:{id:'test',status:'passed'}};
  const config={connections:[textService,imageService],bindings:[],policy:{enabled:true,default_token_budget:500000,batch_max_courses:10,batch_concurrency:2},environment:{keyRefs:[],protocol:'openai-compatible',model:'gateway-model',baseURL:'https://example.invalid'},studentDialogue:{model:'student'}};
  const f=fixture(t,{path:'/admin',search:'?view=models',respond:(url,options)=>{if(options.method==='POST')posts.push(options.body);return url.endsWith('/usage')?[]:config;}});
  const view=createAuthoringViews(f.ui);t.after(()=>view.clear());await view.modelView(f.root);
  const cards=walk(f.root).filter(n=>n.class==='config-purpose'),imageCard=cards.find(c=>text(c.children[0])==='图片生成');
  assert.match(text(imageCard),/Codex配图/);assert.doesNotMatch(text(imageCard),/Codex文字/);
  for(const card of cards.filter(c=>c!==imageCard)){assert.match(text(card),/Codex文字/);assert.doesNotMatch(text(card),/Codex配图/);}
  const add=walk(f.root).find(n=>n.tagName==='FORM'&&n.elements.protocol&&n.elements.name.value===''),fields=add.elements;
  fields.protocol.value='codex';fields.protocol.listeners.change({});assert.equal(fields.baseURL.required,false);assert.equal(fields.apiKey.required,false);assert.equal(fields.model.value,'default');assert.equal(fields.baseURL.closest('.form-field').hidden,true);
  fields.capability.value='image';fields.capability.listeners.change({});assert.equal(fields.model.value,'image_gen');assert.equal(fields.model.readOnly,true);assert.equal(fields.vision.closest('.check-field').hidden,true);
  await add.work({name:'图片服务',capability:'image',model:'image_gen'});assert.deepEqual(posts.at(-1),{name:'图片服务',capability:'image',protocol:'codex',model:'image_gen',vision:false});
  fields.capability.value='text';fields.capability.listeners.change({});assert.equal(fields.model.value,'default');fields.protocol.value='openai-compatible';fields.protocol.listeners.change({});assert.equal(fields.baseURL.required,true);assert.equal(fields.apiKey.required,true);assert.equal(fields.vision.closest('.check-field').hidden,false);
});
