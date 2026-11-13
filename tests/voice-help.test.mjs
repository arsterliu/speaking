import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {practiceSessionView} from '../server/practice-session-view.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';

function fixture(overrides={}){
  const calls=[],provider={...createProvider({mode:'demo'}),transcribe:async(_,__,context)=>{calls.push(context);return {text:'我想说我喜欢苹果，怎么说？'};},answerTutor:async input=>{calls.push(input);return {text:'可以说 I like apples. 回去试试吧。'};},...overrides};
  return {calls,engine:createEngine({store:createStore(),providerFactory:()=>provider})};
}
const request=view=>({kind:'voice',audio:syntheticAudio,revision:view.revision,requestId:crypto.randomUUID()});

test('语音求助不推进目标、不生成作答；幂等复用、帮助证据和公开消息正确',async()=>{
  const {engine,calls}=fixture();const before=await engine.createSession('learner',{}),input=request(before);
  const after=await engine.help('learner',before.id,input);
  assert.equal(after.step,before.step);assert.deepEqual(after.attempts,before.attempts);assert.deepEqual(after.preferences,before.preferences);
  assert.equal(after.helpHistory.length,1);assert.equal(after.helpHistory[0].kind,'voice');assert.match(after.helpHistory[0].question,/苹果/);
  assert.equal(after.response.tutoring,true);assert.equal(after.practiceResponse.text,before.response.text);assert.equal(after.practiceResponse.audioUrl,null);
  assert.equal(calls[0].purpose,'tutor');assert.notEqual(calls[0].practiceLanguage,'English');assert.ok(calls[1].hints.example);
  assert.deepEqual(await engine.help('learner',before.id,input),after);assert.equal(calls.length,2);
  const view=practiceSessionView(after,{id:after.id},null);
  assert.equal(view.tutoring,true);assert.equal(view.outcome.spoken,0);assert.equal(view.outcome.help,1);assert.ok(view.conversation.some(m=>m.kind==='help'));
  const next=await engine.submit('learner',after.id,{text:'I like apples.',revision:after.revision,requestId:crypto.randomUUID()});
  assert.equal(next.attempts[0].unprompted,false);assert.equal(next.practiceResponse,undefined);assert.notEqual(next.response.tutoring,true);
});

test('求助识别或问答失败不污染目标和帮助记录，也不自动重发',async()=>{
  for(const failure of ['asr','answer']){
    let attempts=0;const {engine}=fixture(failure==='asr'?{transcribe:async()=>{attempts++;throw Error('ASR failed');}}:{answerTutor:async()=>{attempts++;throw Error('Tutor failed');}});
    const before=await engine.createSession('learner',{});
    await assert.rejects(engine.help('learner',before.id,request(before)),/failed/);
    const after=engine.get('learner',before.id);assert.equal(after.revision,before.revision);assert.equal(after.step,before.step);assert.equal(after.attempts.length,0);assert.equal(after.helpHistory.length,0);assert.equal(attempts,1);
  }
});

test('结束后迟到的求助不能写回；无效音频与旧修订拒绝执行',async()=>{
  let release,started;const ready=new Promise(resolve=>{started=resolve;});
  const {engine,calls}=fixture({transcribe:async()=>{started();return new Promise(resolve=>{release=resolve;});}});
  const before=await engine.createSession('learner',{});
  await assert.rejects(engine.help('learner',before.id,{...request(before),audio:{mimeType:'text/plain',base64:'YWJj'}}),{code:'INVALID_AUDIO'});
  await assert.rejects(engine.help('learner',before.id,{...request(before),revision:99}),{code:'STALE_TURN'});
  const pending=engine.help('learner',before.id,request(before));await ready;engine.stop('learner',before.id);release({text:'请帮帮我'});
  await assert.rejects(pending);assert.equal(engine.get('learner',before.id).helpHistory.length,0);assert.equal(calls.length,0);
});

test('语音求助识别允许中英混合，辅导输出有长度边界',async()=>{
  const bodies=[];let answer='可以说 I like apples.';
  const provider=createProvider({mode:'live',config:loadConfig({DASHSCOPE_API_KEY:'synthetic'}),fetchImpl:async(_,options)=>{
    const body=JSON.parse(options.body);bodies.push(body);return Response.json({choices:[{message:{content:body.asr_options?'apple 是什么意思？':JSON.stringify({text:answer})}}]});
  }});
  assert.equal((await provider.transcribe(syntheticAudio,undefined,{purpose:'tutor',practiceLanguage:'Chinese or English'})).text,'apple 是什么意思？');
  assert.equal(bodies[0].asr_options.language,undefined);
  assert.equal((await provider.answerTutor({question:'怎么说？',hints:{}},undefined)).text,answer);
  answer='长'.repeat(601);await assert.rejects(provider.answerTutor({question:'怎么说？',hints:{}},undefined),{code:'TUTOR_INVALID'});
});
