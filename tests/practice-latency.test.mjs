import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,writeFile,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createFixedSpeechCache} from '../server/fixed-speech-cache.mjs';
import {pendingTranscript} from '../server/transcript-progress.mjs';
import {createTranscriptPreview} from '../public/transcript-preview.js';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {skipMissingArt} from './helpers/art-preparation.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {fruitAdapter} from '../server/courses.mjs';

const wave=()=>({bytes:Buffer.from(syntheticAudio.base64,'base64'),mimeType:'audio/wav'});
async function cacheDirectory(t){
  const prefix=join(tmpdir(),'speaking-speech-cache-'),directory=await mkdtemp(prefix);
  t.after(async()=>{assert.ok(resolve(directory).startsWith(resolve(prefix)));await rm(directory,{recursive:true,force:true});});return directory;
}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

test('固定音频跨实例持久复用；租户、课程版本、文本、音色及服务配置分别隔离',async t=>{
  const directory=await cacheDirectory(t),signal=new AbortController().signal;
  let calls=0;const produce=async()=>{calls++;return wave();},identity={scope:'tenant-a',courseId:'course',version:'v1',text:'Hello.',voice:'A',model:'model-a',endpoint:'service-a'};
  const a=createFixedSpeechCache({directory});await a.getOrCreate(identity,signal,produce);
  const b=createFixedSpeechCache({directory});const hit=await b.getOrCreate(identity,signal,produce);assert.equal(calls,1);assert.deepEqual(hit.bytes,wave().bytes);
  for(const [field,value] of Object.entries({scope:'tenant-b',courseId:'other',version:'v2',text:'Goodbye.',voice:'B',model:'model-b',endpoint:'service-b'}))await b.getOrCreate({...identity,[field]:value},signal,produce);
  assert.equal(calls,8);assert.ok((await readdir(directory)).every(name=>/^[a-f0-9]{64}\.wav$/u.test(name)));
});

test('并发缓存只生成一次，失败和取消不缓存；过期、损坏及容量上限可恢复',async t=>{
  const directory=await cacheDirectory(t),cache=createFixedSpeechCache({directory,maxBytes:wave().bytes.length}),signal=new AbortController().signal;
  let calls=0;const gate=deferred(),produce=async()=>{calls++;await gate.promise;return wave();};
  const a=cache.getOrCreate({id:1},signal,produce),b=cache.getOrCreate({id:1},signal,produce);gate.resolve();await Promise.all([a,b]);assert.equal(calls,1);
  const path=join(directory,(await readdir(directory))[0]);await writeFile(path,'broken');await cache.getOrCreate({id:1},signal,produce);assert.equal(calls,2);
  await utimes(path,new Date(0),new Date(0));await cache.getOrCreate({id:1},signal,produce);assert.equal(calls,3);
  await cache.getOrCreate({id:2},signal,produce);assert.equal((await readdir(directory)).length,1);
  await assert.rejects(cache.getOrCreate({id:3},signal,async()=>{throw Error('synthetic failure');}));
  const canceled=new AbortController();canceled.abort();await assert.rejects(cache.getOrCreate({id:4},canceled.signal,produce));assert.equal(calls,4);
});

test('真实引擎固定台词命中缓存时不再调用合成；动态回答不写入固定缓存',async t=>{
  const directory=await cacheDirectory(t),cache=createFixedSpeechCache({directory});let calls=0;
  const provider={mode:'live',usage:[],capabilities:{speech:true,text:true},synthesize:async()=>{calls++;return wave();},understand:async()=>({intent:'answer',fruit:'apples',polarity:true,targetExpression:true}),generate:async()=>({text:'Okay. Do you like bananas too?'}),check:async()=>({ok:true})};
  const make=()=>createEngine({store:createStore(),providerFactory:()=>provider,fixedSpeechCache:cache,speechCacheScope:'tenant',courses:{get:()=>fruitAdapter}});
  await make().createSession('owner',{courseId:fruitAdapter.course.id,provider:'live',mode:'fixed'});const before=calls;
  const engine=make(),first=await engine.createSession('owner',{courseId:fruitAdapter.course.id,provider:'live',mode:'dynamic'});assert.equal(calls,before);
  const result=await engine.submit('owner',first.id,{revision:first.revision,requestId:randomUUID(),text:'I like apples.'});assert.equal(result.response.source,'dynamic');assert.equal(calls,before+1);
  const another=make(),next=await another.createSession('owner',{courseId:fruitAdapter.course.id,provider:'live',mode:'dynamic'});
  await another.submit('owner',next.id,{revision:next.revision,requestId:randomUUID(),text:'I like apples.'});assert.equal(calls,before+2);
});

test('预演识别完成即能读取原话，判断仍挂起；不产生完成证据或暴露给其他账号',async t=>{
  const f=await accountFixture(t),entered=deferred(),gate=deferred();let blocking=true;
  const options=previewRuntimeOptions({beforeCall:async body=>{if(blocking&&body.messages&&!body.asr_options){const input=JSON.parse(body.messages.at(-1).content);if(input.text){entered.resolve();await gate.promise;}}}});
  const h=await publicationFixture(f,{previewOptions:options});t.after(()=>h.close());const c=await h.make();await skipMissingArt(h.db,c.draft.id);
  const actor=c.actor.id,tenant=c.tenant,id=c.draft.id;
  const p=await h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()});
  const requestId=randomUUID(),work=h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId,action:'submit',audio:syntheticAudio});
  try{
    await entered.promise;
    const progress=await h.authoring.preview(actor,tenant,id,{previewId:p.id,action:'access'});
    assert.deepEqual(progress.pendingTranscript,{requestId,revision:p.turnRevision,text:'The robot is drawing.'});
    const saved=(await h.db.query('SELECT state FROM speaking.authoring_previews WHERE id=$1',[p.id])).rows[0].state;assert.equal(saved.attempts.length,0);assert.equal(saved.completedGoals.length,0);
    assert.equal((await h.authoring.preview(actor,tenant,id,{previewId:p.id})).practiceView.pendingTranscript,undefined);
    await assert.rejects(h.authoring.preview(f.owner.id,tenant,id,{previewId:p.id,action:'access'}));
  }finally{blocking=false;gate.resolve();}
  const result=await work;assert.equal(result.practiceView.conversation.filter(m=>m.role==='user').length,1);
  assert.equal((await h.authoring.preview(actor,tenant,id,{previewId:p.id,action:'access'})).pendingTranscript,undefined);
});

test('学生入口在复核前可读取识别进度，完成后清除临时内容',async t=>{
  const f=await accountFixture(t),entered=deferred(),gate=deferred(),options=previewRuntimeOptions({asrText:'I like apples.'});
  const l=await seedLearning(f,{preview:false,config:options.config,providerFactory:args=>{
    const provider=options.providerFactory({...args,mode:'live'});provider.understand=async()=>{entered.resolve();await gate.promise;return {intent:'answer',fruit:'apples',polarity:true,targetExpression:true};};return provider;
  }});
  const p=l.principal,first=await l.learning.start(p,{taskId:l.task.id,requestId:randomUUID()}),requestId=randomUUID();
  const work=l.learning.action(p,first.id,'submit',{revision:first.revision,requestId,audio:syntheticAudio});
  try{await entered.promise;assert.deepEqual((await l.learning.access(p,first.id)).pendingTranscript,{requestId,revision:first.revision,text:'I like apples.'});
    assert.equal((await l.learning.get(p,first.id)).conversation.filter(m=>m.role==='user').length,0);
  }finally{gate.resolve();}
  const result=await work;assert.equal(result.conversation.filter(m=>m.role==='user').length,1);assert.equal((await l.learning.access(p,first.id)).pendingTranscript,undefined);
});

test('临时识别只属于有效租约和当前版本，过期与结束不可读',()=>{
  const row={lease_id:'lease',lease_until:new Date(2000),state:{status:'active',revision:2},public_view:{pendingTranscript:{requestId:'r',revision:2,text:'Hello.'}}};
  assert.equal(pendingTranscript(row,1000).text,'Hello.');
  for(const change of [{lease_id:null},{lease_until:new Date(500)},{state:{status:'stopped',revision:2}},{state:{status:'active',revision:3}}])assert.equal(pendingTranscript({...row,...change},1000),null);
});

test('浏览器仅接收当前请求原话，结束后忽略迟到响应，不重发录音',async()=>{
  const changes=[],queue=[];let response={pendingTranscript:{requestId:'old',revision:1,text:'stale'}},reads=0;
  const preview=createTranscriptPreview({read:async()=>{reads++;return response;},onChange:value=>changes.push(value),schedule:fn=>{queue.push(fn);return fn;},unschedule:fn=>{const index=queue.indexOf(fn);if(index>=0)queue.splice(index,1);}});
  preview.start('r',2);await queue.shift()();assert.equal(changes.at(-1),null);
  response={pendingTranscript:{requestId:'r',revision:2,text:'I like apples.'}};await queue.shift()();assert.equal(changes.at(-1).text,'I like apples.');assert.equal(queue.length,0);assert.equal(reads,2);
  preview.stop();assert.equal(changes.at(-1),null);
  const late=deferred(),p=createTranscriptPreview({read:()=>late.promise,onChange:value=>changes.push(value),schedule:fn=>{queue.push(fn);return fn;},unschedule:()=>{}});
  p.start('r',2);const work=queue.shift()();p.stop();late.resolve(response);await work;assert.equal(changes.at(-1),null);
});

test('发送后尽早订阅，旧服务器或断网时按普通节奏重查，最终回复会取消未完成的等待',async()=>{
  const queue=[],changes=[],reading=deferred();
  let calls=0,waiting;
  const preview=createTranscriptPreview({
    initialDelay:200,onChange:item=>changes.push(item),
    schedule:(run,ms)=>{queue.push({run,ms});return run;},unschedule:()=>{},
    read:async signal=>{
      calls++;
      if(calls===1)return {ok:true};
      if(calls===2)throw new Error('断网');
      waiting=signal;
      return reading.promise;
    }
  });
  preview.start('turn',1);
  for (const ms of [200,600]){
    const next=queue.shift();
    assert.equal(next.ms,ms);
    await next.run();
  }
  assert.equal(queue[0].ms,600);
  const pending=queue.shift().run();
  assert.equal(waiting.aborted,false);
  preview.stop();
  assert.equal(waiting.aborted,true);
  reading.resolve({pendingTranscript:{requestId:'turn',revision:1,text:'late'}});
  await pending;
  assert.deepEqual(changes,[null,null]);
  assert.equal(queue.length,0);
});
