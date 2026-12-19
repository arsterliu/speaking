import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {verifyOralEvidence} from '../server/oral-model-contract.mjs';
import {recoveryFor} from '../server/conversation-recovery.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';

function scene(){
  const pkg=visitingScene();
  pkg.turns[0].goal.completionCheck={speechAct:'proposal',concepts:[{id:'welcome',terms:['welcome','glad to see you']},{id:'enter',terms:['come in','come on in','come inside']}]};
  const drink=pkg.turns.find(t=>t.id==='drinks-1');drink.text='Water or tea?';drink.goal.meaningZh='请客人在水和茶之间选择';
  return createOralCourse(pkg).forRole('host');
}
function live(results=[]){
  const calls=[];
  const provider=createProvider({mode:'live',config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}),fetchImpl:async(url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);
    return Response.json({choices:[{message:{content:JSON.stringify(results.shift()??{intent:'uncertain',goalIds:[],goalEvidence:[],targetExpression:false,clarifyGoalId:null})}}]});
  }});
  return {provider,calls};
}

test('当前角色的教材短选择问句忽略ASR标点稳定识别，不补全或交换目标',async()=>{
  const adapter=scene(),context=adapter.context({...adapter.initialState(),step:'drinks-1'});
  const {provider,calls}=live();
  for(const text of ['Water or tea.','water or tea','Water or tea?']){
    const proposal=await provider.understandOralTask({text,context});
    const result=await provider.verifyOralUnderstanding({text,context,proposal});
    assert.deepEqual(result.goalIds,['drinks-1']);assert.equal(result.goalEvidence[0].speechAct,'question');
    assert.equal(result.targetExpression,false,'省略问句仍不冒充完整句式');
  }
  assert.equal(calls.length,0,'明确配置的短选择问句不重复猜测');
  for(const text of ['Water.','Water and tea.','No water or tea.','Tea or coffee.','Water or tea. 都不要','Water or tea 123']){
    const result=await provider.understandOralTask({text,context});assert.deepEqual(result.goalIds,[]);
  }
  assert.equal(calls.length,6);
});
test('语义判定包含实际前文和人物；排除帮助与恢复文本，不携带学生范本',async()=>{
  const adapter=scene(),state={...adapter.initialState(),step:'drinks-1',attempts:[{response:{revision:2,recovery:{kind:'conversation'}}}],conversation:[
    {role:'assistant',kind:'submit',text:'A cup of tea, please.',dialogue:{speakerRoleId:'guest',addresseeRoleId:'host'}},
    {role:'system',kind:'help',text:'LEAKED-HELP'},
    {role:'assistant',kind:'help',text:'LEAKED-EXAMPLE'},
    {role:'system',kind:'recovery',text:'LEAKED-RECOVERY'},
    {role:'assistant',kind:'submit',revision:2,text:'LEAKED-OLD-RECOVERY',dialogue:{speakerRoleId:'guest'}}]};
  const context=adapter.context(state);
  const {provider,calls}=live();
  const proposal=await provider.understandOralTask({text:'Would you prefer water or tea?',context});
  await provider.verifyOralUnderstanding({text:'Would you prefer water or tea?',context,proposal});
  for(const call of calls){
    const data=JSON.parse(call.messages.at(-1).content);
    assert.equal(data.context.recentDialogue[0].text,'A cup of tea, please.');
    assert.equal(data.context.sceneMode,true);assert.ok(data.context.rolePlan);
    assert.equal(data.context.learnerDialogue?.speakerRoleId,'host');
    assert.equal(data.context.learnerDialogue?.addresseeRoleId,'guest');
    assert.doesNotMatch(JSON.stringify(call),/LEAKED|sampleText/);
  }
  assert.ok(calls[1].max_tokens>=1000,'复核需要容纳完整含义、角色和逐概念证据');
});
test('自然欢迎可用有原文依据的同义概念；遗漏邀请、虚构引用仍拒绝',()=>{
  const adapter=scene(),context=adapter.context(adapter.initialState()),text='Hi, Nikki. Come on in, please.';
  const evidence={goalId:'arrival-1',evidenceText:text,speechAct:'proposal',targetExpression:true,meaningComplete:true,rolesConsistent:true,
    conceptEvidence:[{conceptId:'welcome',evidenceText:'Hi, Nikki.'},{conceptId:'enter',evidenceText:'Come on in, please.'}]};
  const verify=e=>verifyOralEvidence({intent:'answer',clarifyGoalId:null,goalEvidence:[e]},{text,context});
  assert.deepEqual(verify(evidence).goalIds,['arrival-1']);
  for(const e of [{...evidence,conceptEvidence:[]},{...evidence,conceptEvidence:[{conceptId:'welcome',evidenceText:'Welcome!'}]},
    {...evidence,meaningComplete:false},{...evidence,rolesConsistent:false}])assert.deepEqual(verify(e).goalIds,[]);
});
test('收礼致谢必须复核完整含义与角色，即使初判通过也不接受遗漏或角色颠倒',async()=>{
  const context={sceneMode:true,taskType:'information_gap',goalIds:['gift'],goals:[{id:'gift',expectedIntent:'answer',meaningZh:'感谢对方送礼，并表达自己喜欢礼物'}]};
  for(const flags of [{meaningComplete:false,rolesConsistent:false},{meaningComplete:true,rolesConsistent:false}]){
    const {provider}=live([{intent:'answer',clarifyGoalId:null,goalEvidence:[{goalId:'gift',evidenceText:"I'm glad you like it.",speechAct:'description',targetExpression:true,...flags}]}]);
    const result=await provider.verifyOralUnderstanding({text:"I'm glad you like it.",context,proposal:{goalIds:['gift'],clarifyGoalId:null}});
    assert.deepEqual(result.goalIds,[]);
  }
  const text='Thank you! I love them.',{provider}=live([{intent:'answer',clarifyGoalId:null,goalEvidence:[{goalId:'gift',evidenceText:text,speechAct:'description',targetExpression:true,meaningComplete:true,rolesConsistent:true}]}]);
  assert.deepEqual((await provider.verifyOralUnderstanding({text,context,proposal:{goalIds:['gift'],clarifyGoalId:null}})).goalIds,['gift']);
});
test('情境复核缺少或伪造语义字段视为服务格式错误，不让学生为坏响应重说',async()=>{
  const context={sceneMode:true,goals:[{id:'gift',expectedIntent:'answer'}]};
  for(const flags of [{},{meaningComplete:'true',rolesConsistent:true},{meaningComplete:true,rolesConsistent:true,conceptEvidence:'yes'}]){
    const {provider}=live([{intent:'answer',clarifyGoalId:null,goalEvidence:[{goalId:'gift',evidenceText:'Thank you.',speechAct:'description',targetExpression:true,...flags}]}]);
    await assert.rejects(provider.verifyOralUnderstanding({text:'Thank you.',context,proposal:{goalIds:['gift'],clarifyGoalId:null}}),{code:'PROVIDER_INVALID'});
  }
});

test('简单问候的情境复核完整示例列出必填语义字段，保留缺字段拒绝与真实证据校验',async()=>{
  const context={sceneMode:true,goals:[{id:'greet',expectedIntent:'answer',meaningZh:'向Alex问好'}]},text='Hi, Alex.';
  const evidence={goalId:'greet',targetExpression:true,evidenceText:text,speechAct:'description'};
  const {provider,calls}=live([
    {intent:'answer',goalEvidence:[evidence],clarifyGoalId:null},
    {intent:'answer',goalEvidence:[{...evidence,meaningComplete:true,rolesConsistent:true}],clarifyGoalId:null}
  ]);
  const input={text,context,proposal:{goalIds:['greet'],clarifyGoalId:null}};
  await assert.rejects(provider.verifyOralUnderstanding(input),{code:'PROVIDER_INVALID'});
  const system=calls[0].messages[0].content;
  const example=JSON.parse(system.split('情境复核的完整输出格式如下')[1].split('：')[1].split('。以上')[0]);
  assert.equal(typeof example.goalEvidence[0].meaningComplete,'boolean');
  assert.equal(typeof example.goalEvidence[0].rolesConsistent,'boolean');
  assert.deepEqual((await provider.verifyOralUnderstanding(input)).goalIds,['greet']);
});
test('情境中未确认目标显示具体下一步，不泄露范本或指责语言错误',()=>{
  const recovery=recoveryFor({understanding:{intent:'uncertain',meaningUnderstood:true},action:{type:'uncertain'},context:scene().context(scene().initialState())});
  assert.equal(recovery.kind,'goal_unconfirmed');assert.equal(recovery.speaker,'system');
  assert.match(recovery.text,/欢迎客人进入/);assert.doesNotMatch(recovery.text,/I'm listening|Welcome!|答错/);
  const ending=recoveryFor({action:{type:'uncertain'},context:{sceneMode:true,goals:[{id:'ask',meaningZh:'说出学习困难。'}]}});
  assert.match(ending.text,/说出学习困难。可以/);
});

test('共享引擎保留未确认原话和系统指导，不推进；有依据的自然欢迎可以继续',async()=>{
  const adapter=scene(),text='Hi, Nikki. Come on in, please.';
  const {provider}=live([
    {intent:'uncertain',goalIds:[],targetExpression:false,clarifyGoalId:null},
    {intent:'uncertain',goalEvidence:[],clarifyGoalId:null},
    {intent:'answer',goalIds:['arrival-1'],targetExpression:true,clarifyGoalId:null},
    {intent:'answer',goalEvidence:[{goalId:'arrival-1',evidenceText:text,speechAct:'proposal',targetExpression:true,meaningComplete:true,rolesConsistent:true,
      conceptEvidence:[{conceptId:'welcome',evidenceText:'Hi, Nikki.'},{conceptId:'enter',evidenceText:'Come on in, please.'}]}],clarifyGoalId:null}
  ]);
  const engine=createEngine({store:createStore(),courses:{get:()=>adapter},providerFactory:()=>provider});
  let view=await engine.createSession('owner',{courseId:adapter.course.id,roleId:'host',provider:'live',mode:'fixed'});
  view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),text:'Hello.'});
  assert.equal(view.step,'arrival-1');assert.equal(view.response.speaker,'system');assert.equal(view.response.audioUrl,null);
  assert.ok(view.conversation.some(m=>m.role==='system'&&m.text.includes('欢迎客人进入')));
  assert.deepEqual(view.completedGoals,[]);
  view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),text});
  assert.deepEqual(view.completedGoals,['arrival-1']);assert.equal(view.step,'arrival-3');
  assert.equal(view.response.dialogue.speakerRoleId,'guest');
});
