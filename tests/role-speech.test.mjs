import test from 'node:test';
import assert from 'node:assert/strict';
import {roleVoices,synthesizeRoleSpeech} from '../server/role-speech.mjs';
import {waveFromPcm} from '../server/pronunciation-assessment.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
const config={ttsModel:'qwen3-tts-flash',ttsVoice:'Cherry'};
const roles=[{id:'host',nameZh:'小主人',relationshipZh:'妈妈的孩子'},{id:'guest',nameZh:'小客人',relationshipZh:'来做客的朋友'},{id:'mum',nameZh:'主人的妈妈'}];

test('多句固定台词最多并行两句，逆序到达仍按原顺序播放，失败不再请求下一组',async()=>{
  const response={dialogueTurns:roles.map(r=>({text:r.id,dialogue:{speakerRoleId:r.id}}))};
  const gates=roles.map(()=>Promise.withResolvers()),calls=[],signal=new AbortController().signal;
  const generate=async({text})=>{calls.push(text);return gates[calls.length-1].promise;};
  const joined=synthesizeRoleSpeech({synthesize:generate},response,roles,config,signal);
  assert.deepEqual(calls,['host','guest']);
  const resolve=i=>gates[i].resolve({bytes:waveFromPcm(Buffer.alloc(3200,i+1))});
  resolve(1);
  await new Promise(r=>setImmediate(r));
  assert.equal(calls.length,2);
  resolve(0);resolve(2);
  const audio=await joined;
  assert.deepEqual(audio.segments.map(s=>s.speakerRoleId),['host','guest','mum']);
  assert.deepEqual(audio.segments.map(s=>audio.bytes[44+Math.round(s.start*32000)]),[1,2,3]);
  let attempts=0;
  await assert.rejects(synthesizeRoleSpeech({synthesize:async()=>{attempts++;throw Error('no service');}},response,roles,config,signal),/no service/);
  assert.equal(attempts,2);
});

test('按同一角色长短句、提问、换人、完整段落和跨阶段安排停顿，逐句缓存不包含停顿',async()=>{
  const bytes=waveFromPcm(Buffer.alloc(3200,1)),original=Buffer.from(bytes);
  const turns=['Thanks.','I have a very interesting book for you.','Would you like it?',
    'Yes!','Wonderful. I will get it.','Here it is.','Goodbye!'].map((text,i)=>({
      text,turnId:String(i),dialogue:{speakerRoleId:i===3?'guest':'host'}}));
  const script=turns.map(({turnId},i)=>({id:turnId,stageId:i<6?'books':'leaving'}));
  const {segments}=await synthesizeRoleSpeech({synthesize:async()=>({bytes})},{dialogueTurns:turns},
    roles,config,new AbortController().signal,script);
  assert.deepEqual(segments.slice(1).map((t,i)=>Math.round(1000*(t.start-segments[i].end))),[600,825,1125,900,1500,1500]);
  assert.deepEqual(bytes,original);
});

test('整个人物表稳定分配不同音色，提到妈妈的孩子不误用母亲音色，未知模型保留原配置',()=>{
  const voices=roleVoices(roles,config);assert.equal(voices.get('mum'),'Serena');assert.notEqual(voices.get('host'),'Serena');assert.equal(new Set(voices.values()).size,3);
  assert.deepEqual(roleVoices([...roles].reverse(),config),voices);assert.equal(roleVoices(roles,{...config,ttsModel:'custom'}).size,0);
});

test('逐句合成使用对应音色，停顿和定位来自实际 WAV，损坏数据不能伪装成成功音频',async()=>{
  const calls=[],bytes=waveFromPcm(Buffer.alloc(3200,1)),response={dialogueTurns:roles.map(r=>({text:r.id,dialogue:{speakerRoleId:r.id}}))};
  const audio=await synthesizeRoleSpeech({synthesize:async input=>{calls.push(input);return {bytes};}},response,roles,config,new AbortController().signal);
  assert.equal(calls.length,3);assert.equal(new Set(calls.map(c=>c.voice)).size,3);
  assert.deepEqual(audio.segments.map(t=>[t.start,t.end]),[[0,0.1],[1,1.1],[2,2.1]]);assert.equal(audio.bytes.readUInt32LE(40),67200);
  assert.ok(audio.bytes.subarray(44+3200,44+3200+28800).every(b=>b===0));
  await assert.rejects(synthesizeRoleSpeech({synthesize:async()=>({bytes:Buffer.from('bad')})},response,roles,config,new AbortController().signal));
  const cancelled=new AbortController();cancelled.abort();let invoked=false;
  await assert.rejects(synthesizeRoleSpeech({synthesize:async()=>{invoked=true;}},response,roles,config,cancelled.signal));assert.equal(invoked,false);
});

test('真实引擎和供应商协议逐句使用角色音色，公开媒体携带准确定位；切换练习角色不改变其他人物声音',async()=>{
  const adapter=createOralCourse(visitingScene()),bodies=[],options=previewRuntimeOptions({onCall:b=>{if(b.input?.text)bodies.push(b);}});
  const engine=createEngine({store:createStore(),config:options.config,courses:{get:()=>adapter},providerFactory:()=>options.providerFactory({mode:'live'})});
  const session=await engine.createSession('owner',{provider:'live',courseId:adapter.course.id,roleId:'mum'});
  assert.ok(session.response.dialogueTurns.length>1);assert.equal(bodies.length,session.response.dialogueTurns.length);
  assert.equal(session.response.audioSegments.length,bodies.length);assert.equal(new Set(bodies.map(b=>b.input.voice)).size,2);
  const media=engine.getMedia('owner',session.id,session.response.audioUrl.split('/').at(-1));assert.ok(media.bytes.length>44);
  const voice=body=>body.input.voice,hostTurn=session.response.dialogueTurns.findIndex(t=>t.dialogue.speakerRoleId==='host'),hostVoice=voice(bodies[hostTurn]);
  bodies.length=0;const guest=await engine.createSession('owner',{provider:'live',courseId:adapter.course.id,roleId:'guest'});
  const index=guest.response.dialogueTurns.findIndex(t=>t.dialogue.speakerRoleId==='host');assert.equal(voice(bodies[index]),hostVoice);
});
