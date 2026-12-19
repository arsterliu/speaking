import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {sceneRoleChoices} from '../server/scene-course.mjs';
import {practiceDeviceIssue,roleEntryAdvice,roleEntryFacts} from '../public/practice-entry.js';
import {createLearningViews} from '../public/workspace-learning.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

test('角色卡按剧本计算开场与开口次数，建议不泄露答案、不代替学生选角',()=>{
  const roles=sceneRoleChoices(visitingScene());
  assert.deepEqual(roles.map(r=>[r.id,r.openingTurns,r.goals.length]),[['host',0,8],['guest',1,11],['mum',9,7]]);
  assert.equal(roleEntryFacts(roles[0]),'开口 8 次 · 你先说');
  assert.equal(roleEntryFacts(roles[2]),'开口 7 次 · 先听 9 轮');
  assert.equal(roleEntryAdvice(roles),'想早点开口，试试「主人」。想多说几次，试试「客人」。');
  assert.equal(roleEntryAdvice(roles.slice(1)),'想早点开口，试试「客人」。');
  assert.equal(roleEntryFacts({goals:['问好']}),'开口 1 次');
  assert.equal(roleEntryFacts({}),'');
  assert.doesNotMatch(roleEntryAdvice([{nameZh:'甲'},{nameZh:'乙'}]),/甲|乙/);
});

test('仅查看浏览器能力，不触发麦克风授权；合成预览不要求麦克风',()=>{
  const env={isSecureContext:true,navigator:{mediaDevices:{getUserMedia(){assert.fail('不可请求麦克风');}}},MediaRecorder:class {}};
  assert.equal(practiceDeviceIssue(false,env),'');
  assert.match(practiceDeviceIssue(false,{...env,isSecureContext:false}),/HTTPS/);
  assert.match(practiceDeviceIssue(false,{...env,MediaRecorder:undefined}),/浏览器/);
  assert.match(practiceDeviceIssue(false,{...env,navigator:{}}),/浏览器/);
  assert.equal(practiceDeviceIssue(true,{isSecureContext:false}),'');
});

function student(t,{preview=false,station=false,activeSessionId=null,recordingAllowed=true,secure=false,records,delayedReviews,search=''}={}) {
  const calls=[],visits=[];
  const area=station?'/station':'/learn';
  const mock={document:{addEventListener(){}},window:{addEventListener(){}},location:{pathname:area,protocol:secure?'https:':'http:',search,assign:v=>visits.push(v)},
    isSecureContext:secure,MediaRecorder:undefined};
  const previous=new Map(Object.keys(mock).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  for(const [k,v] of Object.entries(mock))Object.defineProperty(globalThis,k,{configurable:true,value:v});
  const activity={id:'visit',title:'到朋友家做客',ready:true,blockedBy:[],roles:sceneRoleChoices(visitingScene()),activeSessionId};
  const task={id:'home',title:'家访',courseTitle:'口语',className:'四年级',status:'active',courseStatus:'active',classStatus:'active',enrollmentStatus:'active',
    availability:{canStart:true,canContinue:true},progress:{completed:false,completedActivities:0,totalActivities:1,nextActivityId:'visit',activities:[activity]}};
  const el=(...args)=>new ViewNode(...args),main=el('main');
  const views=createLearningViews({el,p:(v,c)=>el('p',{class:c},v),button:(v,work,c)=>el('button',{class:c,work},v),
    empty:(title,message)=>el('section',{},title,message),
    field:(label,name,{choices})=>el('label',{},label,el('select',{name},...choices.map(([value,v])=>el('option',{value},v)))),
    current:()=>({tenant:{id:'alpha'}}),dateText:()=>'今天',api:async(path,options)=>{
      calls.push({path,method:options.method??'GET',body:options.body});
      if(options.method==='POST')return {id:'new'};
      return {enabled:true,recordingAllowed,preview,tasks:[task],delayedReviews,records:records??[{taskId:task.id,activityId:'visit',learnerRoleId:'guest',status:'completed',rehearsal:true,rehearsalKind:'goal',id:'earlier'}]};
    }});
  t.after(()=>{views.clear();for(const [key,d]of previous)if(d)Object.defineProperty(globalThis,key,d);else delete globalThis[key];});
  return {main,calls,visits,mount:()=>views.learner(main,station?{csrf:'stub'}:null)};
}

test('手机非安全页面不提供新练习入口，仍能查看不同角色的历史记录',async t=>{
  const {main,calls,mount}=student(t);await mount();
  assert.match(main.textContent,/HTTPS/);
  assert.match(main.textContent,/目标练习 · 客人 · 已完成/);
  assert.equal(main.querySelector('.learning-device-link').href,'/device-check?returnTo=/learn');
  assert.equal(main.querySelector('.learning-start-action'),null);
  assert.equal(calls.length,1);
});

for(const history of [false,true])test(`${history?'练习记录':'首页'}按标题区分同一天同角色的目标练习和换情境练习，链接指向各自记录`,async t=>{
  const base={taskId:'home',activityId:'visit',learnerRoleId:'guest',status:'completed',
    rehearsal:true,rehearsalKind:'goal',startedAt:'2026-12-12T09:00:00Z',review:{completedGoals:['称赞主人的家']}};
  const records=[{...base,id:'base'},{...base,id:'new',variantTitle:'称赞鲜花',review:{...base.review,focusGoals:['称赞主人的家']}}];
  const {main,mount,calls}=student(t,{records,search:history?'?view=history':''});
  await mount();
  const links=main.querySelectorAll(history?'.learning-record a':'.history-link');
  assert.deepEqual(links.map(link=>link.href),['/learn?session=base','/learn?session=new']);
  const cards=history?main.querySelectorAll('.learning-record'):links;
  assert.match(cards[0].textContent,/目标练习.*称赞主人的家.*客人/);
  assert.match(cards[1].textContent,/换情境练习.*称赞鲜花.*客人/);
  assert.doesNotMatch(cards[1].textContent,/称赞主人的家/);
  assert.equal(calls.length,1);
});

test('共享设备缺少录音能力时，设备检查返回共享入口，原有会话可继续查看',async t=>{
  const {main,calls,visits,mount}=student(t,{station:true,secure:true,activeSessionId:'existing'});await mount();
  assert.match(main.textContent,/浏览器不支持录音/);
  assert.equal(main.querySelector('.learning-device-link').href,'/device-check?returnTo=/station');
  await main.querySelector('.learning-start-action').click();
  assert.deepEqual(visits,['/station?session=existing']);
  assert.equal(calls.length,1);
});

test('尚未取得录音授权时保留授权入口，不创建练习',async t=>{
  const {main,calls,visits,mount}=student(t,{recordingAllowed:false});await mount();
  assert.equal(main.querySelector('.learning-start-action').textContent,'先确认语音用途');
  await main.querySelector('.practice-entry-roles button').click();
  await main.querySelector('.learning-start-action').click();
  assert.deepEqual(visits,['/learn?view=voice']);
  assert.equal(calls.length,1);
});

test('流程预览可选角，切换角色后显示对应目标，提交使用最后一次所选身份',async t=>{
  const {main,calls,mount}=student(t,{preview:true});await mount();
  assert.equal(main.querySelector('.practice-device-notice'),null);
  const roleCards=walkView(main.querySelector('.practice-entry-roles')).filter(n=>n.tagName==='BUTTON');
  assert.equal(roleCards.length,3);
  assert.match(roleCards[2].textContent,/开口 7 次 · 先听 9 轮/);
  const start=main.querySelector('.learning-start-action');
  assert.equal(start.disabled,true);
  assert.match(main.querySelector('.role-task-brief').textContent,/想早点开口.*主人.*多说几次.*客人/);
  await roleCards[2].click();await roleCards[0].click();
  assert.equal(roleCards[2].getAttribute('aria-pressed'),'false');
  assert.equal(roleCards[0].getAttribute('aria-pressed'),'true');
  assert.match(main.querySelector('.role-task-brief').textContent,/欢迎客人进入/);
  assert.doesNotMatch(main.textContent,/Come on in/);
  await start.click();assert.equal(calls[1].body.roleId,'host');
});

const delayed={taskId:'home',activityId:'visit',roleId:'guest',sessionId:'original',goalId:'arrival-2',
  title:'回应欢迎并称赞',days:2,practicedAt:'2026-12-10T08:00:00.000Z'};
const delayedButtons=main=>main.querySelectorAll('button').filter(b=>b.textContent==='直接开口试试');

for(const search of ['','?view=review']){
  const page=search?'待复习':'首页';
  test(`${page}展示间隔天数和目标，不提前示范，点击后才按原课目标发起复练`,async t=>{
    const {main,calls,visits,mount}=student(t,{preview:true,search,delayedReviews:[delayed]});
    await mount();
    assert.match(main.textContent,/2\s*天/u);
    assert.ok(main.textContent.includes(delayed.title));
    assert.doesNotMatch(main.textContent,/Thank you|Your home looks lovely|Come on in/iu);
    assert.deepEqual(calls.map(c=>[c.method,c.path]),[['GET','/api/learning/alpha/tasks']]);
    assert.deepEqual(visits,[]);
    const buttons=delayedButtons(main);
    assert.equal(buttons.length,1);
    await buttons[0].click();
    assert.equal(calls.length,2);
    const requestId=calls[1].body.requestId;
    assert.match(requestId,/^[a-f0-9-]{36}$/iu);
    assert.deepEqual(calls[1],{method:'POST',path:'/api/learning/alpha/sessions',body:{
      taskId:'home',activityId:'visit',requestId,retry:{sessionId:'original',goalId:'arrival-2'}
    }});
    assert.deepEqual(visits,['/learn?session=new&from=review']);
  });

  for(const [reason,options] of [['设备不支持录音',{secure:true}],['未授权录音',{preview:true,recordingAllowed:false}]]){
    test(`${page}${reason}时不能启动延时复习`,async t=>{
      const {main,calls,visits,mount}=student(t,{...options,search,delayedReviews:[delayed]});
      await mount();
      for(const button of delayedButtons(main))await button.click();
      assert.equal(calls.length,1);
      assert.equal(calls[0].method,'GET');
      assert.ok(visits.every(url=>!url.includes('session=')));
    });
  }
}

test('有进行中的练习时首页优先继续原会话，不用延时复习取代它',async t=>{
  const {main,calls,visits,mount}=student(t,{preview:true,activeSessionId:'existing',delayedReviews:[delayed]});
  await mount();
  assert.equal(delayedButtons(main).length,0);
  const resume=main.querySelector('.learning-start-action');
  assert.match(resume.textContent,/继续/u);
  await resume.click();
  assert.deepEqual(visits,['/learn?session=existing']);
  assert.equal(calls.length,1);
});
