import test from 'node:test';
import assert from 'node:assert/strict';
import {previewEvidence,createPreviewReport} from '../public/workspace-preview-report.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

const activity={title:'迎接客人',package:{tasks:[{goals:[{id:'welcome',labelZh:'问好并请进',help:{example:'Welcome! Come on in, please.'}},{id:'drink',labelZh:'提供饮料',help:{example:'Can I get you a drink?'}}]}]}};
const view={status:'completed',outcome:{spoken:2,written:0,help:1,skipped:0},completionEvidence:[
  {id:'welcome',title:'问好并请进',completed:true,help:1,evidence:[{attemptId:'one',messageId:'2-user',text:'Welcome!',inputMode:'audio'}]},
  {id:'drink',title:'提供饮料',completed:true,help:0,evidence:[{attemptId:'two',messageId:'3-user',text:'Can I get you a drink?',inputMode:'audio'}]}],
  feedback:[{attemptId:'one',status:'succeeded',referenceText:'Welcome!',accuracy:75,fluency:80,words:[{word:'Welcome',accuracy:50,review:true}]}],
  conversation:[{id:'2-user',role:'user',text:'Welcome!',inputMode:'audio'},{id:'2-assistant',role:'assistant',text:'Thanks!'}]};
const status={passed:true,title:'本次验证已通过',missing:[],note:'仍需人工审核'};
function setup(value=view){
  const previous=globalThis.document;globalThis.document={};
  const el=(...args)=>new ViewNode(...args),ui={el,p:(text,className)=>el('p',{class:className},text),button:(label,work,style)=>el('button',{work,class:style},label)};
  const state={},feedback=[];
  const root=createPreviewReport(ui,{view:structuredClone(value),activity,status,state,onFeedback:note=>feedback.push(note)});
  return {root,state,feedback,button:name=>walkView(root).find(n=>n.tagName==='BUTTON'&&n.textContent===name),close:()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}};
}

test('表达建议对照原话、推荐和原因，绑定实际人物与目标；读取和导航不生成建议',async t=>{
  const f=setup({...view,languageReview:{status:'ready',reviewedAttempts:2,items:[{id:'r',attemptId:'one',target:'welcome',messageId:'2-user',inputMode:'audio',kind:'natural',original:'Welcome!',better:'Welcome to our home!',explanationZh:'用完整的欢迎语说明场合。',dialogue:{speakerRoleZh:'主人',addresseeRoleZh:'客人'}}]}});t.after(f.close);
  assert.match(f.root.textContent,/有 1 条重点表达建议/);await f.button('查看表达建议').work();assert.equal(f.state.section,'expression');assert.match(f.root.textContent,/主人.*客人/);assert.match(f.root.textContent,/识别原话片段.*Welcome!.*推荐表达.*Welcome to our home!.*为什么这样更合适/);assert.match(f.root.textContent,/不代表唯一正确/);
  await f.button('在完整对话中查看这次回复').work();assert.equal(f.state.messageId,'2-user');assert.equal(f.root.querySelector('.is-highlighted').getAttribute('data-message-id'),'2-user');
});

test('表达建议区分历史未生成、处理中、无可用原话、无需修改及服务失败',async t=>{
  for(const review of [null,{status:'ready',items:[],reviewedAttempts:0},{status:'ready',items:[],reviewedAttempts:2},{status:'unavailable',items:[]}]){
    const f=setup({...view,languageReview:review});try{await f.button('表达建议').work();assert.match(f.root.textContent,review===null?/历史预演不会自动调用/:review.status==='unavailable'?/未能完成或未通过检查/:review.reviewedAttempts===0?/没有可用的英文原话/:/没有发现需要明确修改/);}finally{f.close();}
  }
});

test('回复内容未对应目标时给出当前角色的参考回复，注明后来已完成，不把建议补成原始证据',async t=>{
  const f=setup({...view,expressionAttempts:[{id:'earlier',target:'welcome',text:'I like flowers.',inputMode:'text',completed:false,dialogue:{speakerRoleZh:'主人',addresseeRoleZh:'客人'}}]});t.after(f.close);
  await f.button('表达建议').work();const card=f.root.querySelector('.report-content-advice');assert.match(card.textContent,/I like flowers\./);assert.match(card.textContent,/后续回复已经完成/);assert.match(card.textContent,/按这个角色完整回应.*Welcome! Come on in, please\./);assert.match(card.textContent,/不会补写完成证据/);
  assert.equal(f.root.querySelectorAll('.report-expression-card').length,0,'课程参考不能冒充模型生成的措辞建议');
});

test('未达成目标的录音与表达修正均保留语音来源，不误标文字调试',async t=>{
  const dialogue={speakerRoleZh:'妈妈',addresseeRoleZh:'主人'};
  const f=setup({...view,expressionAttempts:[{id:'earlier',target:'welcome',text:'I glad you like it.',inputMode:'audio',completed:false,dialogue}],
    languageReview:{status:'ready',reviewedAttempts:1,items:[{id:'r',attemptId:'earlier',target:'welcome',inputMode:'audio',kind:'correction',original:'I glad you like it.',better:'I am glad you like it.',explanationZh:'glad 前需要 am。',dialogue}]}});t.after(f.close);
  await f.button('表达建议').work();
  for(const selector of ['.report-content-advice','.report-expression-card']){
    const card=f.root.querySelector(selector);assert.match(card.textContent,/妈妈 → 主人 · 自动识别，可能有误/);assert.doesNotMatch(card.textContent,/文字调试/);
  }
});

test('语音报告区分无法评测和未送评测，不将缺少评分解释为发音差或请求失败',async t=>{
  const f=setup({...view,outcome:{spoken:3},feedback:[view.feedback[0],{attemptId:'two',status:'unassessable',referenceText:'Hello.',message:'服务没有返回可用评分。'},{attemptId:'three',status:'not_requested',referenceText:'Hi!',message:'本轮未达成目标，未送评测。'}]});t.after(f.close);
  await f.button('语音反馈').work();assert.match(f.root.textContent,/3 次语音表达 · 1 段反馈已返回 · 1 段不可用 · 1 段未送评测/);assert.match(f.root.textContent,/无法评测/);assert.match(f.root.textContent,/未送评测/);assert.equal(f.root.querySelectorAll('.report-speech-card').length,3);
});

test('目标证据同时给出课程示范句与本次表达，发音反馈只按尝试ID关联',()=>{
  const data=previewEvidence(view,activity);assert.equal(data.goals[0].example,'Welcome! Come on in, please.');assert.equal(data.goals[0].feedback[0].attemptId,'one');assert.equal(data.goals[1].feedback.length,0);
  const unknown={...view,feedback:[{...view.feedback[0],attemptId:'unknown',referenceText:'Can I get you a drink?'}]};
  assert.equal(previewEvidence(unknown,activity).goals[1].feedback.length,0,'相同文本不能冒充目标和反馈的关联');
});

test('审核报告将独立折叠改成四个明确入口，总结可直达目标、语音与原始对话',async t=>{
  const f=setup();t.after(f.close);
  assert.equal(f.root.querySelectorAll('details').length,0);assert.match(f.root.textContent,/预演报告/);
  for(const name of ['验证总览','目标证据','语音反馈','完整对话'])assert.ok(f.button(name));
  await f.button('核对目标：问好并请进').work();assert.equal(f.state.section,'goals');assert.equal(f.state.goalId,'welcome');
  assert.match(f.root.textContent,/学生示范句.*Welcome! Come on in, please.*本次表达.*Welcome!/);
  await f.button('查看这次表达的发音反馈').work();assert.equal(f.state.section,'speech');assert.equal(f.state.attemptId,'one');assert.match(f.root.textContent,/评测参考文本/);
  await f.button('核对目标：问好并请进').work();await f.button('在完整对话中查看').work();assert.equal(f.state.section,'dialogue');
  const highlighted=f.root.querySelector('.is-highlighted');assert.equal(highlighted.getAttribute('data-message-id'),'2-user');
  await f.button('目标证据').work();await f.button('针对此目标提出修改').work();assert.match(f.feedback[0],/问好并请进/);
  await f.button('验证总览').work();assert.equal(document.activeElement.textContent,'验证总览');assert.equal(document.activeElement.getAttribute('aria-pressed'),'true');assert.notEqual(document.activeElement.getAttribute('tabindex'),'-1');
});

test('文字完成、空记录和等待发音反馈都有准确说明，不误称为已验证或发音差',async t=>{
  const f=setup({...view,status:'stopped',outcome:{spoken:0,written:1,help:0,skipped:1},completionEvidence:[],feedback:[],conversation:[]});t.after(f.close);
  await f.button('语音反馈').work();assert.match(f.root.textContent,/没有语音表达/);assert.doesNotMatch(f.root.textContent,/发音差|已获得.*段发音/);
  await f.button('完整对话').work();assert.match(f.root.textContent,/没有对话记录/);
});
