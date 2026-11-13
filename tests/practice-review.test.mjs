import test from 'node:test';
import assert from 'node:assert/strict';
import {practiceReview,simulationStatus,practiceIdentity,createLearningViews} from '../public/workspace-learning.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

const goals=[{id:'welcome',title:'迎接客人',completed:true,evidence:[{text:'Welcome! Come on in, please.',inputMode:'audio'}],help:0},{id:'drink',title:'提供饮料',completed:true,evidence:[{text:'Can I get you a drink?',inputMode:'audio'}],help:1}];
const completed={status:'completed',taskComplete:true,outcome:{spoken:3,written:0,help:1,skipped:0},completionEvidence:goals,simulation:{complete:true,interaction:true,speechInput:true,speechOutput:true,pronunciation:true,pronunciationRequired:true}};

test('完成语音预演后清楚显示本次验证已通过，并有真实成果及针对提示的改进建议',()=>{
  const status=simulationStatus(completed);
  assert.match(status.title,/本次验证已通过/);assert.equal(status.passed,true);assert.equal(status.missing.length,0);
  assert.match(status.checks.map(c=>c.text).join(' '),/2 \/ 2/);
  const review=practiceReview(completed);
  assert.equal(review.completed,2);assert.match(JSON.stringify(review.positives),/迎接客人/);assert.match(JSON.stringify(review.positives),/Welcome!/);
  assert.match(review.suggestions.join(' '),/提示.*独立/);assert.doesNotMatch(JSON.stringify(review),/发音优秀|流利|满分/);
});

test('纯文字完成保留对话成果，明确缺少录音和发音反馈，不能伪装为全部验证通过',()=>{
  const view={...completed,outcome:{spoken:0,written:2,help:0,skipped:0},simulation:{...completed.simulation,complete:false,speechInput:false,pronunciation:false}};
  const status=simulationStatus(view);assert.equal(status.passed,false);assert.match(status.title,/对话练习已完成/);assert.match(status.missing.join(' '),/录.*一句/);
  const review=practiceReview(view);assert.equal(review.completed,2);assert.match(review.suggestions.join(' '),/一句.*开口/);assert.doesNotMatch(review.suggestions.join(' '),/验证语音|调试/);assert.doesNotMatch(review.positives.map(p=>p.text).join(' '),/开口/);
});

test('重新开始空预演不抹掉当前修订已验证的成果，结束也不冒充完成目标',()=>{
  const view={status:'stopped',outcome:{spoken:0,written:0},completionEvidence:goals.map(g=>({...g,completed:false,evidence:[],help:0})),simulation:{speechOutput:true,pronunciationRequired:true}};
  const status=simulationStatus(view,{previouslyVerified:true});assert.equal(status.passed,false);assert.match(status.title,/本次预演已结束/);assert.match(status.note,/本课情境已通过验证/);
  assert.match(status.checks[0].text,/0 \/ 2/);assert.match(status.missing.join(' '),/迎接客人/);
  const review=practiceReview(view);assert.equal(review.positives.length,0);assert.match(review.empty,/没有可用于回顾的表达/);assert.match(review.suggestions.join(' '),/迎接客人/);
});

test('部分完成和发音低分词有具体建议，等待或失败的反馈不会被解释成能力不足',()=>{
  const view={...completed,status:'stopped',taskComplete:false,completionEvidence:[goals[0],{...goals[1],completed:false,evidence:[]}],feedback:[{status:'succeeded',referenceText:'Can I get you a drink?',words:[{word:'drink',review:true}]},{status:'unknown',words:[{word:'bad',review:true}]}],simulation:{interaction:false,speechInput:true,speechOutput:true,pronunciation:false,pronunciationRequired:true}};
  const review=practiceReview(view);assert.match(review.suggestions.join(' '),/提供饮料/);assert.match(review.suggestions.join(' '),/drink/);assert.doesNotMatch(review.suggestions.join(' '),/bad/);
  const status=simulationStatus({...view,feedback:[{status:'pending'}]});assert.match(status.checks.at(-1).text,/处理中/);assert.equal(status.passed,false);
  const unconfigured=simulationStatus({...view,simulation:{...view.simulation,pronunciationRequired:false}});assert.match(unconfigured.checks.at(-1).text,/未配置/);assert.doesNotMatch(unconfigured.missing.join(' '),/发音/);
});

test('结束时角色从实际对话记录恢复，活跃任务切换人物时优先当前明确角色',()=>{
  const conversation=[{role:'user',dialogue:{speakerRoleZh:'客人',addresseeRoleZh:'妈妈'}},{role:'assistant',dialogue:{speakerRoleZh:'练习提示',addresseeRoleZh:'客人'}}];
  assert.equal(practiceIdentity({status:'completed',conversation}).learnerRoleZh,'客人');assert.equal(practiceIdentity({status:'completed',conversation}).partnerRoleZh,'妈妈');
  assert.equal(practiceIdentity({conversation,taskView:{learnerRoleZh:'客人',partnerRoleZh:'主人'}}).partnerRoleZh,'主人');
  assert.equal(practiceIdentity({conversation:[]}),null);
});

test('完成页继续下一活动先选角色，反馈刷新保留选择；旧活动和已开始的活动仍可直达',async t=>{
  for(const mode of ['choose','legacy','resume','retry'])await t.test(mode,async t=>{
    let learning;const before=new Map(['document','window','location','setInterval','clearInterval'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
    t.after(()=>{learning?.clear();for(const[key,descriptor]of before)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
    const ticks=[],visits=[],posts=[];globalThis.document={hidden:false,addEventListener(){},removeEventListener(){}};globalThis.window={addEventListener(){}};
    globalThis.location={pathname:'/learn',assign:url=>visits.push(url)};globalThis.setInterval=fn=>(ticks.push(fn),ticks.length);globalThis.clearInterval=()=>{};
    const el=(...args)=>new ViewNode(...args),main=el('main'),roles=[{id:'host',nameZh:'主人'},{id:'guest',nameZh:'客人'}];
    const next={id:'next',title:'下一情境',...(mode==='legacy'?{}:{roles}),...(mode==='resume'?{activeSessionId:'existing'}:{})};
    const view={id:'done',taskId:'task',status:'completed',revision:1,taskComplete:true,response:{text:'完成'},conversation:[],outcome:{spoken:1},feedback:[{status:'pending',message:'准备中'}],completionEvidence:[],taskProgress:{nextActivityId:'next',completedActivities:1,activities:[next]},availability:{canStart:true}};
    if(mode==='retry')Object.assign(view,{status:'stopped',taskComplete:false,activityId:'next',learnerRoleId:'host',completionEvidence:[{title:'问候',completed:false,evidence:[]}]});
    const ui={el,p:(s,c)=>el('p',{class:c},s),button:(s,work)=>el('button',{work},s),field:(label,name,{choices,...attrs}={})=>el('label',{},label,el(choices?'select':'input',{name,...attrs},...(choices??[]).map(([value,text])=>el('option',{value},text)))),form:(label,children,work)=>el('form',{work},...children,el('button',{},label)),current:()=>({}),notice(){}};
    const request=async(_path,options)=>{if(options?.method==='POST'){posts.push(options.body);return{id:'new'};}return structuredClone(view);};
    learning=createLearningViews(ui);await learning.practice(main,request,'done',false,false);
    const start=()=>walkView(main).find(n=>n.tagName==='BUTTON'&&n.textContent===(mode==='retry'?'再练这个情境':'继续：下一情境'));
    if(mode==='choose'){
      assert.equal(start().disabled,true);await start().click();assert.equal(posts.length,0);
      const picker=main.querySelector('[name=roleId]');picker.value='guest';picker.listeners.change();assert.equal(start().disabled,false);
      await ticks[0]();assert.equal(main.querySelector('[name=roleId]'),picker);assert.equal(picker.value,'guest');
    }else assert.equal(main.querySelector('[name=roleId]'),null);
    await start().click();assert.equal(visits[0],`/learn?session=${mode==='resume'?'existing':'new'}`);
    assert.equal(posts.length,mode==='resume'?0:1);
    if(posts.length){assert.equal(posts[0].taskId,'task');assert.equal(posts[0].activityId,'next');assert.equal(posts[0].roleId,mode==='choose'?'guest':mode==='retry'?'host':undefined);}
  });
});
