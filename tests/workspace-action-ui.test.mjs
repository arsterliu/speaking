import {createWorkspaceHomeViews} from '../public/workspace-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuthoringViews} from '../public/workspace-authoring.js';
import {createBatchViews,createPlanActionSender} from '../public/workspace-batches.js';
import {createMaterialViews} from '../public/workspace-materials.js';
import {createLearningViews} from '../public/workspace-learning.js';
import {createPublicationViews} from '../public/workspace-publication.js';
import {createPlanProgress} from '../public/workspace-plan-progress.js';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';

// Render the production views with in-memory element and HTTP boundaries.
// No browser session, persistent database, or external model is involved.
import {ViewNode as Node,walkView as walk} from './helpers/view-dom.mjs';
const el=(...args)=>new Node(...args);
const text=node=>node instanceof Node?node.textContent:String(node??'');
const controls=(root,tag='button')=>walk(root).filter(n=>n.tagName===tag.toUpperCase()).map(text);
const originalEnvironment={document:globalThis.document,window:globalThis.window,location:globalThis.location};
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
    api:async(url,options={})=>{calls.push([url,options.method??'GET']);return respond(url);}};
  return {root,ui,calls};
}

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

test('旧拆课暂停在模型启用后显示等待继续；预算、权限与未知用量不会被当作可恢复',async t=>{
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
    assert.equal(text(f.root).includes('模型已就绪，等待继续分析'),mode==='ready',mode);
    assert.equal(controls(f.root,'a').includes('继续分析'),mode==='ready',mode);
    assert.equal(controls(f.root,'a').includes('检查模型服务与课程制作开关'),!available,mode);
    const b=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});
    await createBatchViews(b.ui).view(b.root);
    assert.equal(text(b.root).includes('模型已就绪，等待继续分析'),mode==='ready',mode);
    if(mode==='ready'){
      assert.ok(controls(b.root).includes('使用当前模型继续'));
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
    assert.ok(controls(f.root).includes('查看班级报告'));assert.ok(controls(f.root).includes('收回任务'));
  }
});

test('活动不可开始时提示与按钮一致，服务恢复后重新显示开始入口',async t=>{
  for(const [enabled,status,canStart]of [[true,'active',true],[false,'active',true],[true,'withdrawn',true],[true,'active',false]]){
    const available=enabled&&status==='active'&&canStart;
    const f=fixture(t,{path:'/learn',respond:()=>({enabled,records:[],tasks:[{id:'task',title:'合成练习',status,courseStatus:'active',classStatus:'active',enrollmentStatus:'active',availability:{canStart},
      progress:{completed:false,completedActivities:0,totalActivities:1,activities:[{id:'a',title:'问候',ready:true,blockedBy:[]}]}}]})});
    await createLearningViews(f.ui).learner(f.root);assert.equal(controls(f.root).includes('开始活动'),available);assert.equal(text(f.root).includes('可以开始'),available);
    if(!available)assert.match(text(f.root),/暂不可开始/u);
  }
});

test('只读或停止使用的材料入口不承诺整理、选用或制作',async t=>{
  for(const writable of [false,true]){
    const f=fixture(t,{search:'?view=materials&scope=public',respond:url=>url.endsWith('/access')?{writable}:url.endsWith('/selections')?[{id:'s',materialId:'retired',title:'选用记录',state:'retired',pages:[1]}]:
      {items:[{id:'retired',title:'已停止材料',state:'retired',kind:'pdf',canEdit:true},{id:'active',title:'可用材料',state:'active',kind:'pdf',canEdit:false,allowAdapt:true}]}});
    await createMaterialViews(f.ui).view(f.root);const links=controls(f.root,'a');assert.equal(links.includes('查看与整理'),false);assert.equal(links.includes('查看并选用'),writable);
    assert.equal(links.includes('前往课程制作'),writable);assert.ok(links.includes('查看选用版本'));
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
  assert.ok(links.some(n=>n.href.includes('intent=create-course&material=old')));
  assert.ok(links.some(n=>n.href.includes('intent=create-course&material=new')));
  assert.equal(f.calls.some(([url])=>url.includes('authoring-batches')),false);
  assert.doesNotMatch(text(f.root),/继续已有课程/);
  assert.ok(links.filter(n=>text(n).includes('材料')&&!text(n).includes('返回课程')).every(n=>n.href.includes('intent=create-course')));
  await walk(f.root).find(n=>n.tagName==='FORM'&&text(n).includes('查找材料')).work({search:'新'});
  assert.match(destination,/intent=create-course.*search=/);
  assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
});

test('新建课程上传后保留新建上下文并要求确认范围，禁止静默保存为不可改编材料',async t=>{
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
  assert.equal(payload.prepareCourses,true);assert.equal(payload.reviewPages,true);
  assert.equal(destination,'/admin?view=materials&intent=create-course&material=uploaded');next.clear();
});

test('共享材料按可用状态提供下一步，准备入口在材料详情之前，查看不触发模型',async t=>{
  for(const [writable,ready]of [[true,true],[true,false],[false,true]]){
    const source={id:'m',title:'共享材料',kind:'text',state:'active',canEdit:false,writable,allowAdapt:true,revision:1,pageCount:1,files:[],pages:[{number:1,text:'Hello',state:ready?'ready':'failed'}]};
    const f=fixture(t,{search:'?view=materials&intent=create-course&material=m',respond:url=>url.endsWith('/access')?{writable}:source});
    const view=createMaterialViews(f.ui);await view.view(f.root);
    assert.equal(controls(f.root,'a').includes('设置课程名称与分析范围'),writable&&ready);
    const sections=f.root.children.filter(n=>n.tagName==='SECTION');assert.match(text(sections[0]),/^下一步：设置课程/);
    if(writable&&!ready)assert.match(text(f.root),/联系材料提供者/);
    assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
  }
});

test('新建时忽略材料已有方案，始终进入本次课程设置且不调用旧方案',async t=>{
  for(const planned of [false,true]){
    const source={id:'m',title:'新课程',kind:'text',state:'active',canEdit:true,writable:true,allowAdapt:true,revision:1,pageCount:1,files:[],pages:[{number:1,text:'Hello',state:'ready'}],preparation:{status:planned?'planning':'awaiting_pages',excludedPages:[],...(planned?{planId:'plan'}:{})}};
    const f=fixture(t,{path:'/admin',search:'?view=materials&intent=create-course&material=m',respond:url=>url.endsWith('/access')?{writable:true}:url.endsWith('/duplicates')?[]:url.includes('/authoring-batches/')?{id:'plan',jobs:[],proposal:{lessons:[{id:'lesson'}]}}:source});
    const view=createMaterialViews(f.ui);await view.view(f.root);
    assert.ok(controls(f.root,'a').includes('设置课程名称与分析范围'));
    assert.equal(controls(f.root,'a').includes('查看课程小节'),false);
    assert.equal(f.calls.some(([url])=>url.includes('authoring-batches')),false);
    assert.match(text(f.root.children.find(n=>n.tagName==='SECTION')),/^下一步：设置课程/);
    assert.ok(f.calls.every(([,method])=>method==='GET'));view.clear();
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
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchStart=m',respond:()=>({id:'m',title:'共享教材',revision:3,pageCount:10,writable:true,state:'active',allowAdapt:true})});
  const read=f.ui.api;f.ui.api=async(url,options)=>{if(options?.method==='POST'){saved=options.body;return{id:'new-plan'};}return read(url,options);};globalThis.location.assign=url=>destination=url;
  const view=createBatchViews(f.ui);await view.view(f.root);
  const form=walk(f.root).find(n=>n.tagName==='FORM');await form.work({title:'口语提高班',pages:'3-6',goal:'完整回答',minutes:'10'});
  assert.equal(saved.title,'口语提高班');assert.equal(saved.materialId,'m');assert.equal(saved.curriculumId,undefined);assert.deepEqual(saved.pages,[3,4,5,6]);assert.match(destination,/batchPlan=new-plan/);view.clear();
});

test('当前制作或待处理批次直接可见，已完成批次折叠且保留进度入口',async t=>{
  const plan={id:'plan',title:'课程',revision:0,writable:true,sourceAvailable:true,source:{revision:1,unready:[]},jobs:[],productionHistory:[{id:'working',total:2,working:2,status:'working'},{id:'failed',total:1,needsAttention:1,status:'needs_attention'},{id:'ready',total:3,status:'ready'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan});
  const view=createBatchViews(f.ui);await view.view(f.root);
  const host=f.root.querySelector('.course-batches');assert.match(text(host.children[0]),/当前小节批次/);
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
  click('选入 Unit 1（8 节可选）');assert.equal(boxes.filter(b=>b.checked).length,8);assert.equal(text(submit),'开始制作所选 8 个小节');
  click('选入 Unit 2（4 节可选）');assert.equal(boxes.filter(b=>b.checked).length,10);assert.match(text(bar),/该单元另有 2 节未选/);assert.match(text(bar),/另有 2 节可制作小节未选/);assert.equal(boxes[12].checked,false);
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

test('单元选择标明剩余数量，已进入批次或无可选小节时禁用，混合单元只选未开始的小节',async t=>{
  const lessons=['a','b','c','d','e'].map((id,i)=>({id,title:`小节 ${id}`,unit:i<2?'Unit 1':i<4?'Unit 2':'Unit 3',pages:[i+1],goals:[],questions:i===4?['待核对']:[],dialogueSuitable:true,prerequisites:[]}));
  const plan={id:'plan',title:'防重选择',revision:1,writable:true,sourceAvailable:true,canCreateBatch:true,maxCourses:10,requirements:{goal:''},source:{revision:1,unready:[]},jobs:[],proposal:{basis:'inferred',notes:[],unassigned:[],lessons},courseProgress:[{lessonId:'a',jobId:'running',status:'running'},{lessonId:'b',jobId:'failed',status:'failed'},{lessonId:'c',jobId:'done',status:'reviewable',approval:'unreviewed'}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&batchPlan=plan',respond:()=>plan}),views=createBatchViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  const control=label=>walk(f.root).find(n=>n.tagName==='BUTTON'&&text(n)===label),boxes=f.root.querySelectorAll('input[type=checkbox]').filter(b=>b.name==='lesson');
  assert.equal(control('Unit 1 · 已进入批次').disabled,true);assert.equal(control('Unit 3 · 暂无可选小节').disabled,true);
  assert.equal(control('清空选择').disabled,true);assert.equal(control('选入 Unit 2（1 节可选）').disabled,false);
  control('选入 Unit 2（1 节可选）').onclick();assert.deepEqual(boxes.filter(b=>b.checked).map(b=>b.value),['d']);
  assert.equal(control('Unit 2 · 已选完').disabled,true);assert.equal(control('选满本批（最多 10 节）').disabled,true);
  control('清空选择').onclick();assert.equal(control('选入 Unit 2（1 节可选）').disabled,false);
  // Stale/programmatic checkbox changes cannot add an already-started lesson.
  boxes[0].checked=true;boxes[0].listeners.change();assert.equal(boxes[0].checked,false);
  assert.equal(control('请先选择小节').disabled,true);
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
  const handoff=f.root.querySelector('.studio-handoff');assert.ok(handoff);handoff.querySelector('summary').click();
  assert.equal(handoff.open,true);assert.match(text(f.root.querySelector('.studio-header')),/需要核对问题/);
  assert.doesNotMatch(text(f.root),/正在制作|查看课程与继续完善/);
  globalThis.location.search='?view=authoring&draft=draft&handoff=review';
  f.ui.api=async(url)=>{f.calls.push([url,'GET']);return url.includes('/drafts/')?draft:{jobs:[]};};
  f.root.replaceChildren();const draftViews=createAuthoringViews(f.ui);t.after(()=>draftViews.clear());await draftViews.view(f.root);
  const dialog=f.root.querySelector('.studio-handoff');
  assert.equal(dialog.open,true);assert.match(text(dialog),/参观任务需要核对角色/);
  assert.ok(dialog.querySelector('textarea'));assert.match(text(dialog),/提交处理意见/);
  assert.ok(f.calls.every(([,method])=>method==='GET'));
});

test('修改候选暂停也有同名人工接手入口，包含最新方案与意见，打开不调用模型',async t=>{
  const review={ready:false,summary:'待确认',issues:['请核对角色'],unverified:[{issue:'请核对角色'}]};
  const job={id:'job',title:'候选课程',operation:'revise',status:'needs_revision',stage:'review',draftId:'draft',writable:true,review,candidate:syntheticProposal(),models:{savedAvailable:true,currentAvailable:true,changed:false}};
  const f=fixture(t,{path:'/admin',search:'?view=authoring&job=job',respond:()=>job});const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  const dialog=f.root.querySelector('.studio-handoff');assert.ok(dialog);dialog.querySelector('summary').click();assert.equal(dialog.open,true);
  assert.match(text(dialog),/请核对角色/);assert.match(text(dialog),/对照当前方案/);assert.match(text(dialog),/提交处理意见/);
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
    const dialog=f.root.querySelector('.studio-handoff');assert.ok(dialog);dialog.querySelector('summary').click();assert.equal(dialog.open,true);
    assert.match(text(dialog),/只匹配 welcome/);assert.match(text(dialog),/修改意见（必填）/);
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

test('课程制作首屏可直接进入课时，课程规划保留独立入口和筛选',async t=>{
  const list={writable:true,courses:[{id:'lesson-a',materialId:'book',title:'Unit 1 做客',state:'unreviewed'},
    {id:'lesson-b',materialId:'book',title:'Unit 1 待客',state:'failed',needsAttention:true}]};
  const plans={groups:[{materialId:'book',title:'英语四年级',current:{id:'plan',lessonCount:25,status:'reviewable'},history:[]}]};
  const f=fixture(t,{path:'/admin',search:'?view=authoring',respond:url=>url.endsWith('/authoring-batches')?plans:list});
  const views=createAuthoringViews(f.ui);t.after(()=>views.clear());await views.view(f.root);
  assert.equal(f.root.querySelector('.section').querySelectorAll('.course-row').length,2);
  assert.match(text(f.root),/显示 1 \/ 1 门课程/);assert.match(text(f.root),/英语四年级/);
  assert.ok(walk(f.root).some(n=>n.tagName==='A'&&n.href.includes('course=lesson-a')));
  assert.ok(walk(f.root).some(n=>n.tagName==='A'&&n.href.includes('curriculum=book')));
  const search=f.root.querySelector('input');search.value='不存在';search.listeners.input();
  assert.equal(f.root.querySelector('.section').querySelectorAll('.course-row').length,0);assert.match(text(f.root),/暂无匹配课时/);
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
  const items=Array.from({length:5},(_,i)=>({id:String(i),kind:'lesson',title:`小节${i}`,status:i?'待预演确认':'生成未完成',action:i?'预演并确认':'查看原因并继续',href:`/admin?view=authoring&course=${i}`}));
  const data={scopeLabel:'平台',area:'platform',capabilities:{author:true},quickLinks:[],alerts:[],recent:[],todo:[{key:'authoring',count:1,title:'制作待处理',items:[items[0]]},{key:'preview',count:4,title:'待预演确认',items:items.slice(1)}],courseTodos:[{title:'英语四年级',href:'/admin?view=authoring&curriculum=book',lessonCount:5,courseCount:0,items}]};
  const f=fixture(t,{respond:()=>data});await createWorkspaceHomeViews(f.ui).view(f.root,'platform');
  assert.doesNotMatch(text(f.root),/继续工作|运行提醒/);
  assert.ok(walk(f.root).some(n=>n.tagName==='A'&&text(n).includes('查看全部小节')&&n.href.includes('curriculum=book')));
  assert.equal(f.root.querySelectorAll('.home-task-group').length,1);
  const group=f.root.querySelector('.home-task-group');assert.match(text(group),/英语四年级/);assert.match(text(group),/5 个小节待处理/);
  assert.equal(group.tagName,'DETAILS');assert.equal(group.attrs.open,'');
  assert.match(text(group.children[0]),/英语四年级.*收起小节/);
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
