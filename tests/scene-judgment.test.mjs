import test from 'node:test';
import assert from 'node:assert/strict';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';

const id='arrival-2',text='Thank you! Your home looks lovely.';
const original={intent:'answer',clarifyGoalId:null,meaningUnderstood:true,goalIds:[id],targetExpression:true};
const short={id,form:true,quote:text,act:'description',meaningComplete:true,rolesConsistent:true,
  points:[['thanks','Thank you'],['compliment','Your home looks lovely']]};
const full={goalId:id,targetExpression:true,evidenceText:text,speechAct:'description',meaningComplete:true,rolesConsistent:true,
  conceptEvidence:short.points.map(([conceptId,evidenceText])=>({conceptId,evidenceText}))};
const response=item=>({intent:'answer',clarifyGoalId:null,meaningUnderstood:true,goalEvidence:[item]});

function scenario(){
  const scene=visitingScene();
  scene.turns.find(t=>t.id===id).goal.practice=arrivalPractice();
  const guest=createOralCourse(scene).forRole('guest');
  return guest.context(guest.initialState());
}
function simulated(...outputs){
  const calls=[];
  const provider=createProvider({mode:'live',config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}),fetchImpl:async(url,options)=>{
    const [system,data]=JSON.parse(options.body).messages;
    calls.push({system:system.content,data:data.content});
    assert.ok(outputs.length);
    return Response.json({choices:[{message:{content:JSON.stringify(outputs.shift())}}]});
  }});
  return {provider,calls};
}

test('情境双判保留角色和要点，初判排除整课用词，已满足目标时复核不再携带追问菜单',async t=>{
  const context=scenario(),before=structuredClone(context);
  const {provider,calls}=simulated(original,response(short));
  const proposal=await provider.understandOralTask({text,context});
  const checked=await provider.verifyOralUnderstanding({text,context,proposal});
  assert.deepEqual(checked.goalEvidence,[full]);
  assert.deepEqual(context,before);
  assert.equal(calls.length,2);
  for(const {system,data} of calls){
    assert.doesNotMatch(system,/A bare destination|Invite your friends|Dad is not calling/);
    assert.match(system,/communication-meaning-v1/);
    const projected=JSON.parse(data).context;
    assert.equal(projected.vocabulary,undefined);
    assert.deepEqual(projected.learnerDialogue,context.learnerDialogue);
    assert.deepEqual(projected.goals[0].requiredPoints,context.goals[0].requiredPoints);
  }
  assert.match(calls[0].system,/How do you like it here/);
  assert.doesNotMatch(calls[0].system,/What happened next/);
  assert.doesNotMatch(calls[1].system,/问句键/);
  assert.match(calls[1].system,/"points":\[\[/);
  const inputChars=calls.reduce((sum,c)=>sum+c.system.length+c.data.length,0);
  const fullChars=JSON.stringify(response(full)).length,shortChars=JSON.stringify(response(short)).length;
  // Recorded with this fixture before the change, measured in JS characters.
  // These are payload comparisons, not token counts or elapsed times.
  t.diagnostic(`双判输入 19483 → ${inputChars} 字符，模拟完整复核输出 ${fullChars} → ${shortChars} 字符`);
  assert.ok(inputChars<19483*0.8);
  assert.ok(shortChars<fullChars*0.8);
});

test('句式不由缺项决定，初判和追问格式都显式要求可理解性',async()=>{
  const {provider,calls}=simulated({...original,targetExpression:false});
  const result=await provider.understandOralTask({context:scenario(),text});
  assert.equal(result.targetExpression,false,'不替模型补写肯定判断');
  const {system}=calls[0];
  assert.match(system,/complete relevant clause/);
  assert.match(system,/meaningUnderstood \(boolean\)/);
  assert.match(system,/"meaningUnderstood":true.*"followUp"/);
  assert.doesNotMatch(system,/Use \{"intent":"answer","goalIds":\[\],"targetExpression":false/);
  assert.ok(!system.includes(text));
});

test('无分项旧课仍由模型复核句式及含义，不能凭原句匹配或角色不符的证据得分',async()=>{
  const course=createOralCourse(visitingScene()).forRole('guest');
  const context=course.context(course.initialState());
  const {points,...evidence}=short;
  for(const [patch,ids] of [[{},[id]],[{rolesConsistent:false},[]],[{meaningComplete:false},[]],[{quote:'Someone else said it.'},[]]]){
    const {provider,calls}=simulated(original,response({...evidence,...patch}));
    const proposal=await provider.understandOralTask({text,context});
    const verified=await provider.verifyOralUnderstanding({text,context,proposal});
    assert.equal(calls.length,2);
    for(const call of calls)assert.match(call.system,/complete relevant clause/);
    assert.match(calls[1].system,/rolesConsistent/);
    assert.deepEqual(verified.goalIds,ids);
  }
});

test('独立问候使用已有表达类型，保留非整句判断和角色校验',async()=>{
  const course=createOralCourse(visitingScene()).forRole('guest');
  const context=course.context(course.initialState());
  context.goals[0].meaningZh='向主人打招呼';
  const greeting='Hi, Aiwen.';
  const proposal={...original,targetExpression:false};
  const evidence={id,form:false,quote:greeting,act:'description',meaningComplete:true,rolesConsistent:true};
  for(const [patch,ids] of [[{},[id]],[{act:'greeting'},[]],[{rolesConsistent:false},[]],[{meaningComplete:false},[]]]){
    const {provider,calls}=simulated(response({...evidence,...patch}));
    const checked=await provider.verifyOralUnderstanding({text:greeting,context,proposal});
    assert.match(calls[0].system,/Greetings, thanks, acknowledgements and farewells.*act="description"/);
    assert.deepEqual(checked.goalIds,ids);
    assert.equal(checked.targetExpression,false);
  }
});

test('复核误将 answer 用作表达类型只兼容普通回答，不能绕过问句、指定动作或要点',async()=>{
  const course=createOralCourse(visitingScene()).forRole('guest');
  const context=course.context(course.initialState());
  const quote='Sure. Go ahead.';
  const evidence={id,form:true,quote,act:'answer',meaningComplete:true,rolesConsistent:true};
  const verify=async (ctx,item)=>{
    const {provider}=simulated(response(item));
    return provider.verifyOralUnderstanding({context:ctx,text:quote,proposal:original});
  };
  for(const item of [evidence,{goalId:id,evidenceText:quote,speechAct:'answer',targetExpression:true,meaningComplete:true,rolesConsistent:true}]){
    const result=await verify(context,item);
    assert.deepEqual(result.goalIds,[id]);
    assert.equal(result.goalEvidence[0].speechAct,'description');
  }
  for(const patch of [{rolesConsistent:false},{meaningComplete:false},{quote:'You may read it.'}]){
    assert.deepEqual((await verify(context,{...evidence,...patch})).goalIds,[]);
  }
  for(const patch of [{expectedIntent:'question'},{completionCheck:{speechAct:'proposal',concepts:[]}},
    {requiredPoints:[{id:'permission',terms:['go ahead']}]}]){
    const ctx={...context,goals:[{...context.goals[0],...patch}]};
    assert.equal((await verify(ctx,evidence)).rejectedEvidence[0].reason,'speech_act');
  }
});

function dinner(){
  const context=scenario();
  const goal={id:'seating-1',expectedIntent:'answer',meaningZh:'欢迎客人，并请客人在餐桌旁坐下。',
    completionCheck:{speechAct:'request',concepts:[{id:'welcome',terms:['welcome']},
      {id:'take-seat',terms:['have a seat','take a seat','sit down']}]}};
  return {...context,taskId:goal.id,goals:[goal],goalIds:[goal.id]};
}

test('晚餐预演：同一目标返回两条或三条相同判断时只计一次，保留全部要点证据',async()=>{
  const context=dinner(),id=context.taskId;
  for(const [phrase,n] of [['Sit down',3],['Have a seat',2]]){
    const text=`Welcome. ${phrase}, please.`;
    const item={id,form:true,quote:text,act:'request',meaningComplete:true,rolesConsistent:true};
    const points=[['welcome','Welcome'],['take-seat',phrase]];
    const goalEvidence=Array.from({length:n},(_,i)=>({...item,points:[points[i%2]]}));
    const {provider,calls}=simulated({...original,goalIds:[id]},{...response(item),goalEvidence});
    const proposal=await provider.understandOralTask({text,context});
    const result=await provider.verifyOralUnderstanding({text,context,proposal});
    assert.deepEqual(result.goalIds,[id]);assert.equal(result.goalEvidence.length,1);
    assert.deepEqual(result.goalEvidence[0].conceptEvidence.map(p=>p.conceptId),['welcome','take-seat']);
    assert.equal(calls.length,2);assert.match(calls[1].system,/at most ONCE/);
  }
});

test('晚餐预演：重复输出不能拼接片段、掩盖矛盾、补足缺项或替代初判',async()=>{
  const context=dinner(),id=context.taskId,text='Welcome. Have a seat, please.';
  const item={id,form:true,quote:text,act:'request',meaningComplete:true,rolesConsistent:true,
    points:[['welcome','Welcome'],['take-seat','Have a seat']]};
  const verify=(goalEvidence,spoken=text,goalIds=[id])=>simulated({...response(item),goalEvidence}).provider
    .verifyOralUnderstanding({context,text:spoken,proposal:{...original,goalIds}});
  for(const patch of [{quote:'Welcome.'},{act:'description'},{meaningComplete:false},{rolesConsistent:false},
    {form:false},{points:[['take-seat','Sit down']]},{points:[['take-seat',null]]},{id:'other'}]){
    await assert.rejects(verify([item,{...item,...patch}]),{code:'PROVIDER_INVALID'});
  }
  const partial={...item,quote:'Welcome.',points:[['welcome','Welcome']]};
  assert.deepEqual((await verify([partial,partial],'Welcome.')).goalIds,[]);
  assert.deepEqual((await verify([item,item],text,[])).goalIds,[]);
  assert.deepEqual((await verify([item,item],'Welcome. Please stay there.')).goalIds,[]);
});

test('短字段与已有证据格式使用相同的角色、原话、缺项和双判一致性限制',async()=>{
  const context=scenario();
  for(const [item,proposal,expected] of [
    [short,original,[id]],[full,original,[id]],[short,{...original,goalIds:[]},[]],
    [{...short,rolesConsistent:false},original,[]],[{...short,meaningComplete:false},original,[]],
    [{...short,quote:'Thank you! Your garden is lovely.'},original,[]],
    [{...short,points:[short.points[0],['compliment','a wonderful place']]},original,[]]
  ]){
    const {provider}=simulated(response(item));
    const result=await provider.verifyOralUnderstanding({text,context,proposal});
    assert.deepEqual(result.goalIds,expected);
  }
});

test('补答短字段只能证明本次补充的部分，并须经初判、复核同时确认',async()=>{
  const context=scenario(),reply='Your home looks lovely.';
  context.followUp={goalId:id,missingPointId:'compliment',previousText:'Thank you!',question:'How do you like it here?'};
  const supplement={...short,quote:reply,points:[short.points[1]]};
  for(const [item,agreement,expected] of [[supplement,true,[id]],[supplement,false,[]],[short,true,[]]]){
    const {provider}=simulated({...response(item),usesFollowUp:true});
    const checked=await provider.verifyOralUnderstanding({context,text:reply,proposal:{...original,usesFollowUp:agreement}});
    assert.deepEqual(checked.goalIds,expected);
  }
});

test('短字段不能遮蔽矛盾证据，缺少角色判断、非布尔值和损坏的引用视为服务错误',async()=>{
  const context=scenario();
  for(const patch of [{form:'true'},{meaningComplete:undefined},{rolesConsistent:undefined},
    {evidenceText:'conflict'},{goalId:'different'},{points:[['thanks','Thank you','extra']]},{points:[['thanks',true]]}]){
    const {provider}=simulated(response({...short,...patch}));
    await assert.rejects(provider.verifyOralUnderstanding({text,context,proposal:original}),{code:'PROVIDER_INVALID'});
  }
});
