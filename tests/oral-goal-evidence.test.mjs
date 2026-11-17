import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';

function live(results){
  const calls=[];
  const provider=createProvider({mode:'live',config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}),fetchImpl:async(url,options)=>{
    calls.push(JSON.parse(options.body));assert.ok(results.length,'标签分歧不应产生额外重试');
    return Response.json({choices:[{message:{content:JSON.stringify(results.shift())}}]});
  }});
  return {provider,calls};
}
async function submitAt(adapter,provider,step,text){
  const store=createStore(),engine=createEngine({store,courses:{get:()=>adapter},providerFactory:()=>provider});
  const first=await engine.createSession('owner',{courseId:adapter.course.id,...(adapter.selectedRoleId?{roleId:adapter.selectedRoleId}:{}),provider:'live',mode:'fixed'});
  const state=store.get(first.id);state.step=step;state.completedGoals=adapter.course.steps.slice(0,adapter.course.steps.indexOf(step));store.set(state);
  return engine.submit('owner',first.id,{revision:first.revision,requestId:crypto.randomUUID(),text});
}

test('看书请求在初判、复核的整句标签和礼貌请求分类变化下均只提交一次、正常继续',async()=>{
  const pkg=visitingScene(),turn=pkg.turns.find(t=>t.id==='tour-2');
  turn.text='Great! May I have a look at this book?';turn.goal.meaningZh='接受邀请并礼貌请求看具体书本';
  const adapter=createOralCourse(pkg).forRole('guest');
  for(const text of ['Great. May I look at this book, Aiwen?','Great. May I have a look at this book?','Great, may I have a look at this book?'])
  for(const initialIntent of ['answer','question','uncertain','out_of_scope'])for(const reviewedIntent of ['answer','question','uncertain','out_of_scope'])for(const speechAct of ['request','question']){
    const {provider,calls}=live([
      {intent:initialIntent,goalIds:[turn.id],targetExpression:true,clarifyGoalId:null},
      {intent:reviewedIntent,goalEvidence:[{goalId:turn.id,evidenceText:text,speechAct,targetExpression:true,meaningComplete:true,rolesConsistent:true}],clarifyGoalId:null}
    ]);
    const result=await submitAt(adapter,provider,turn.id,text);
    assert.equal(result.attempts[0].technicalError,null);assert.equal(result.attempts[0].ruleVersion,'oral-policy-v2');assert.ok(result.completedGoals.includes(turn.id),`${initialIntent}/${reviewedIntent}/${speechAct}`);
    assert.match(result.response.text,/Sure\. Go ahead\./);assert.equal(result.attempts.length,1);assert.equal(calls.length,2);
  }
});

test('同轮描述与提问按各自证据完成，整句标签不限制混合目标',async()=>{
  const pkg=JSON.parse(await readFile(new URL('../fixtures/oral-config-example.json',import.meta.url)));
  pkg.tasks[1].goals.push({...structuredClone(pkg.tasks[0].goals[0]),id:'draw-again'});
  const adapter=createOralCourse(pkg),text='The robot is drawing. Where are you?';
  for(const intent of ['answer','question']){
    const {provider,calls}=live([
      {intent,goalIds:['draw-again','ask-location'],targetExpression:true,clarifyGoalId:null},
      {intent,goalEvidence:[{goalId:'draw-again',evidenceText:'The robot is drawing.',speechAct:'description',targetExpression:true},
        {goalId:'ask-location',evidenceText:'Where are you?',speechAct:'question',targetExpression:true}],clarifyGoalId:null}
    ]);
    const result=await submitAt(adapter,provider,'ask-location',text);
    assert.equal(result.attempts[0].technicalError,null);assert.ok(result.completedGoals.includes('draw-again'));assert.ok(result.completedGoals.includes('ask-location'));
    assert.ok(!result.completedGoals.includes('ask-action'));assert.match(result.response.text,/classroom/);assert.equal(calls.length,2);
  }
});

test('忽略整句标签不放宽原话、角色、完整含义和交流行为；不足是未确认而非服务报错',async()=>{
  const context={sceneMode:true,goals:[{id:'book',expectedIntent:'question',meaningZh:'接受邀请并礼貌请求看具体书本'}]};
  const text='Great. May I look at this book?';
  const base={goalId:'book',evidenceText:text,speechAct:'request',targetExpression:true,meaningComplete:true,rolesConsistent:true};
  for(const evidence of [{...base,meaningComplete:false},{...base,rolesConsistent:false},{...base,evidenceText:'May I see the painting?'},{...base,speechAct:'description'}]){
    const {provider,calls}=live([{intent:'answer',goalEvidence:[evidence],clarifyGoalId:null}]);
    const result=await provider.verifyOralUnderstanding({text,context,proposal:{goalIds:['book'],clarifyGoalId:null}});
    assert.deepEqual(result.goalIds,[]);assert.equal(calls.length,1);
  }
  for(const text of ['Great.','I do not want to see the book.','He asked to look at the book.','Could I see the garden?']){
    const {provider}=live([{intent:'answer',goalEvidence:[{...base,evidenceText:text,meaningComplete:false}],clarifyGoalId:null}]);
    assert.deepEqual((await provider.verifyOralUnderstanding({text,context,proposal:{goalIds:['book'],clarifyGoalId:null}})).goalIds,[]);
  }
});

test('标签与目标脱钩后仍拒绝损坏的结构、未知目标和把停止等控制动作记为完成',async()=>{
  const context={sceneMode:true,goals:[{id:'book',expectedIntent:'question'}]};
  for(const result of [
    {intent:'answer',goalEvidence:[{goalId:'unknown',targetExpression:true}],clarifyGoalId:null},
    {intent:'answer',goalEvidence:[{goalId:'book',targetExpression:'true'}],clarifyGoalId:null},
    {intent:'stop',goalEvidence:[{goalId:'book',targetExpression:true,meaningComplete:true,rolesConsistent:true}],clarifyGoalId:null}
  ]){
    const {provider,calls}=live([result]);
    await assert.rejects(provider.verifyOralUnderstanding({text:'Stop.',context,proposal:{goalIds:['book'],clarifyGoalId:null}}),{code:'PROVIDER_INVALID'});
    assert.equal(calls.length,1);
  }
});

test('情境请求兼容问句分类时，否定、叙述和缺概念的原话仍不能通过最低证据检查',async()=>{
  const context={sceneMode:true,goals:[{id:'invite',expectedIntent:'answer',completionCheck:{speechAct:'request',concepts:[
    {id:'action',terms:['invite','invited']},{id:'people',terms:['friends']},{id:'place',terms:['home']}
  ]}}]};
  for(const [text,reason] of [['Do not invite your friends home.','negated'],['My mum invited her friends home.','narrative_request'],['Could you invite your friends?','missing_concept']]){
    const {provider}=live([{intent:'question',goalEvidence:[{goalId:'invite',targetExpression:true,evidenceText:text,speechAct:'question',meaningComplete:true,rolesConsistent:true}],clarifyGoalId:null}]);
    const result=await provider.verifyOralUnderstanding({text,context,proposal:{goalIds:['invite'],clarifyGoalId:null}});
    assert.deepEqual(result.goalIds,[],text);assert.equal(result.rejectedEvidence[0].reason,reason);
  }
});
