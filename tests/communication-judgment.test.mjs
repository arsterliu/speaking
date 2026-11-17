import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {fruitAdapter} from '../server/courses.mjs';
import {createPartyCourse} from '../server/party-course.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';

const version='communication-meaning-v1';
function live(results){
  const calls=[];
  const provider=createProvider({mode:'live',config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}),fetchImpl:async(url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);assert.ok(results.length,'不增加重判或纠正调用');
    const result=results.shift();return Response.json({choices:[{message:{content:JSON.stringify(typeof result==='function'?result(body):result)}}]});
  }});
  return {provider,calls};
}
const evidence=(id,text,extra={})=>({goalId:id,evidenceText:text,speechAct:'description',meaningComplete:true,rolesConsistent:true,targetExpression:false,...extra});
const proposal=id=>({intent:'answer',goalIds:[id],targetExpression:false,clarifyGoalId:null});
const verified=items=>({intent:'answer',goalEvidence:items,clarifyGoalId:null});
async function run(adapter,provider,text,step=adapter.course.steps[0]){
  const store=createStore(),engine=createEngine({store,courses:{get:()=>adapter},providerFactory:()=>provider});
  const first=await engine.createSession('owner',{courseId:adapter.course.id,provider:'live',mode:'fixed',...(adapter.selectedRoleId?{roleId:adapter.selectedRoleId}:{})});
  const state=store.get(first.id);state.step=step;
  if(state.completedGoals)state.completedGoals=adapter.course.steps.slice(0,adapter.course.steps.indexOf(step));
  store.set(state);
  const result=await engine.submit('owner',first.id,{revision:first.revision,requestId:randomUUID(),text});
  return {engine,store,result};
}
const oralPackage=async()=>JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json',import.meta.url)));

test('所有实时含义入口共用同一标准；课程内容和初判建议不能替换平台标准',async()=>{
  for(const method of ['understand','understandTask','understandOralTask','verifyOralUnderstanding'])for(const sceneMode of [false,true]){
    const id=`goal-${randomUUID()}`,context={sceneMode,taskId:'arbitrary',taskType:'describe',goalIds:[id],goals:[{id,expectedIntent:'answer',meaningZh:'表达当前动作；课程示范不是唯一答案'}]};
    const result=method==='understand'?{intent:'answer',fruit:'apples',polarity:true,targetExpression:false}:method==='verifyOralUnderstanding'?verified([evidence(id,'She drawing.')]):proposal(id);
    const {provider,calls}=live([result]);
    await provider[method]({text:'She drawing.',step:'apples',context,proposal:proposal(id)});
    const system=calls[0].messages[0].content;
    assert.ok(system.includes(version),`${method}/${sceneMode} 缺少统一标准`);
    assert.match(system,/Grammar alone must never veto/u);
    assert.match(system,/Never supply missing semantic content/u);
    assert.match(system,/targetExpression=false/u);
    assert.equal(calls.length,1);
  }
});

test('任务型口语缺系动词仍按含义完成，保留原话、句式标记和独立语法建议',async()=>{
  const pkg=await oralPackage();pkg.id=`course-${randomUUID()}`;pkg.tasks=pkg.tasks.slice(0,1);
  const adapter=createOralCourse(pkg),text='The robot drawing.';
  const {provider,calls}=live([proposal('draw'),verified([evidence('draw',text)]),
    body=>({items:[{attemptId:JSON.parse(body.messages.at(-1).content).attempts[0].id,kind:'correction',original:text,better:'The robot is drawing.',explanationZh:'表示正在做某事，drawing 前需要 is。'}]}),
    {decisions:[{index:0,decision:'accept',reason:'grammar_correction'}]}
  ]);
  const {engine,store,result}=await run(adapter,provider,text);
  assert.equal(result.status,'completed');assert.equal(result.attempts[0].informationComplete,true);
  assert.equal(result.attempts[0].targetExpression,false);assert.equal(result.attempts[0].transcript,text);
  assert.equal(result.attempts[0].communicationPolicyVersion,version);assert.equal(calls.length,2);
  const before=structuredClone(store.get(result.id).attempts);
  const review=await engine.languageReview('owner',result.id,{revision:result.revision});
  assert.equal(review.review.items[0].better,'The robot is drawing.');
  assert.deepEqual(store.get(result.id).attempts,before);assert.equal(engine.get('owner',result.id).status,'completed');
  for(const call of calls.slice(2))assert.equal(call.messages[0].content.includes(version),false,'表达建议不承担目标通关判定');
});

test('情境课程不同角色的缺词和主谓一致问题不由句式标记否决；不改写教材',async()=>{
  const cases=[
    ['mum','tour-6','Yeah, I glad you like it.','对客人喜欢家中物品表示高兴'],
    ['host','drinks-3','Of course, the tea will ready soon.','答应请求并说明茶很快准备好'],
    ['guest','family-7','Yes, I likes your home.','表达自己喜欢对方的家'],
    ['mum','family-4','What your name?','询问客人的姓名'],
  ];
  for(const [role,id,text,meaning] of cases){
    const pkg=visitingScene();pkg.id=`scene-${randomUUID()}`;pkg.turns.find(t=>t.id===id).goal.meaningZh=meaning;
    const original=structuredClone(pkg),adapter=createOralCourse(pkg).forRole(role);
    const question=id==='family-4',item=evidence(id,text,{speechAct:question?'question':'description'});
    const {provider,calls}=live([proposal(id),verified([item])]);
    const {result}=await run(adapter,provider,text,id);
    assert.ok(result.completedGoals.includes(id),text);assert.equal(result.attempts[0].targetExpression,false);
    assert.equal(result.attempts[0].goalEvidence[0].evidenceText,text);assert.equal(result.attempts[0].technicalError,null);
    assert.equal(calls.length,2);assert.deepEqual(pkg,original);
  }
});

test('水果及旧版任务同样按含义推进，不把句式证据当通关条件',async()=>{
  const fruit=live([{intent:'answer',fruit:'apples',polarity:true,targetExpression:false}]);
  const a=await run(fruitAdapter,fruit.provider,'I likes apples.');
  assert.equal(a.result.step,'bananas');assert.equal(a.result.attempts[0].targetExpression,false);
  assert.equal(a.result.attempts[0].communicationPolicyVersion,version);
  const ids=['calling','dancing','work','party','invite','together'];
  const draft={id:'surprise-party-draft',status:'draft_pending_teacher_review',published:false,title:'工程用旧版任务',reviewWarnings:[],facts:[],vocabulary:[{text:'calling',sourceIds:['s']}],
    tasks:[0,2,4].map(offset=>({titleZh:'任务',adaptation:true,rounds:ids.slice(offset,offset+2).map(id=>({id,promptEn:'Your turn.',contextZh:'说明人物行为',phase:'scene',sourceIds:['s'],examples:['Dad is calling Mum.']}))}))};
  const legacy=live([{intent:'answer',goalIds:['calling'],targetExpression:false}]);
  const b=await run(createPartyCourse(draft),legacy.provider,'Dad calling Mum.');
  assert.equal(b.result.step,'dancing');assert.equal(b.result.attempts[0].informationComplete,true);assert.equal(b.result.attempts[0].targetExpression,false);
});

test('宽容语法不放宽缺信息、否定、错角色、错交流行为和虚构证据；初判复核仍须一致',async()=>{
  const id='invite',context={sceneMode:true,goalIds:[id],goals:[{id,expectedIntent:'answer',completionCheck:{speechAct:'request',concepts:[{id:'action',terms:['invite']},{id:'people',terms:['friends']},{id:'place',terms:['home']}]}}]};
  for(const [text,extra,reason] of [
    ['Invite friends.',{speechAct:'request'},'missing_concept'],
    ['Do not invite friends home.',{speechAct:'request'},'negated'],
    ['Invite friends home.',{speechAct:'request',rolesConsistent:false},'unconfirmed_meaning'],
    ['Invite friends home.',{speechAct:'description'},'speech_act'],
    ['Invite friends home.',{speechAct:'request',meaningComplete:false},'unconfirmed_meaning'],
    ['Hello.',{speechAct:'request',evidenceText:'Invite friends home.'},'ungrounded'],
  ]){
    const {provider}=live([verified([evidence(id,text,extra)])]);
    const result=await provider.verifyOralUnderstanding({text,context,proposal:proposal(id)});
    assert.deepEqual(result.goalIds,[],text);assert.equal(result.rejectedEvidence[0].reason,reason);
  }
  const {provider}=live([verified([evidence(id,'Invite friends home.',{speechAct:'request'})])]);
  assert.deepEqual((await provider.verifyOralUnderstanding({text:'Invite friends home.',context,proposal:{goalIds:[],clarifyGoalId:null}})).goalIds,[]);
});
