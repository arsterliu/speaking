import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createCoursePublication} from '../server/course-publication.mjs';
import {createPublicationSpeech} from '../server/publication-speech.mjs';
import {createFixedSpeechCache,withPublishedSpeech,publicationScope} from '../server/fixed-speech-cache.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {courseExampleReview} from '../server/course-example-review.mjs';
import {inspectPublishedSpeech} from '../server/published-lines.mjs';
import {publicationHttp} from '../server/course-publication-http.mjs';

async function storage(t){
  const directory=await mkdtemp(join(tmpdir(),'speaking-publication-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return createFixedSpeechCache({directory});
}

test('存量语音先检查再确认，限定用量，网络重试不重发，预演过期不能改为付费合成',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f);
  t.after(()=>h.close());
  const course=await h.make(),{tenant,draft}=course,actor=f.owner.id;
  await h.preview(course);
  const decision=await h.approve(course);
  const {publicationId:id}=await h.publication.publish(actor,tenant,draft.id,h.publishInput(draft.revision,decision.reviewId,tenant));
  const stored=await storage(t),calls=[],gate=Promise.withResolvers();
  const options=previewRuntimeOptions({beforeCall:async body=>{
    calls.push(body.input.text);
    await gate.promise;
  }});
  let preview=true,expire=false;
  const cache={...stored,
    hasReady:async(key,s)=>key.scope.startsWith('published:')?stored.hasReady(key,s):preview&&key.text==='Hello!',
    read:async key=>preview&&!expire&&key.text==='Hello!'?{mimeType:'audio/wav',bytes:Buffer.from(syntheticAudio.base64,'base64')}:null};
  const worker=createPublicationSpeech(f.database,{...options,cache});
  t.after(async()=>{gate.resolve();await worker.close();});
  const service=createCoursePublication(f.database,{speechWorker:worker});
  async function http(suffix,body){
    let result;
    const path=`/api/org/${tenant}/content/publications/${id}/speech-${suffix}`;
    await publicationHttp({req:{method:body?'POST':'GET',headers:{'x-tenant-id':tenant}},path,login:{actorId:actor},
      service,tenants:{getAccess:async()=>({membership:{roles:['org_owner']}})},selected:async()=>tenant,
      json:(_,value)=>{result=value;},rate:async()=>{},bodyOf:async()=>body});
    return result;
  }
  const check=()=>http('check');
  const input=plan=>({requestId:randomUUID(),confirmed:true,token:plan.refill.token});
  const first=await check();
  assert.deepEqual(first.cache,{status:'checked',ready:0,total:2});
  assert.equal(first.refill.calls,1);
  assert.equal(first.refill.characters,'What is the robot doing?'.length);
  assert.equal(first.refill.reusable,1);
  const approval=input(first);
  await assert.rejects(http('refill',{...approval,confirmed:false}),{code:'CONTENT_CONFIRM_REQUIRED'});
  await assert.rejects(http('refill',{...approval,calls:999}),{code:'AUTHORING_INVALID'});
  await assert.rejects(service.refillSpeech(f.teacher.id,tenant,id,approval),{code:'CONTENT_NOT_FOUND'});
  preview=false;
  await assert.rejects(http('refill',approval),{code:'SPEECH_PLAN_CHANGED'});
  assert.deepEqual(calls,[]);
  preview=true;
  const accepted=await http('refill',approval);
  assert.deepEqual(await http('refill',approval),accepted);
  await assert.rejects(http('refill',input(first)),{code:'SPEECH_PLAN_CHANGED'});
  assert.equal((await http('refill')).progress.id,accepted.jobId);
  expire=true;
  gate.resolve();
  await worker.drain();
  assert.deepEqual(calls,['What is the robot doing?']);
  const partial=await check();
  assert.equal(partial.cache.ready,1);
  assert.equal(partial.progress.status,'interrupted');
  assert.equal(partial.refill.calls,0);
  assert.equal(partial.refill.reusable,1);
  assert.deepEqual(await http('refill',approval),accepted);
  expire=false;
  await http('refill',input(partial));
  await worker.drain();
  const done=await check();
  assert.equal(done.cache.ready,2);
  assert.equal(done.progress.reused,1);
  assert.equal(done.progress.status,'finished');
  assert.equal(done.refill,undefined);
  assert.equal(calls.length,1);
  const audit=await f.database.query("SELECT actor_id FROM speaking.audit_events WHERE target_id=$1 AND action='course.speech_prepared'",[id]);
  assert.deepEqual(audit.rows.map(r=>r.actor_id),[actor,actor]);

  const cold=await storage(t);
  const noService=createPublicationSpeech(f.database,{...options,cache:cold,config:{...options.config,speechKey:''}});
  t.after(()=>noService.close());
  const disabled=await createCoursePublication(f.database,{speechWorker:noService}).inspectSpeech(actor,tenant,id);
  assert.deepEqual(disabled.refill,{available:false,token:null,calls:0,reusable:0,characters:0,deferred:2});
  const limited=createPublicationSpeech(f.database,{...options,cache:cold,config:{...options.config,maxCalls:1}});
  t.after(()=>limited.close());
  const batch=createCoursePublication(f.database,{speechWorker:limited});
  const offer=await batch.inspectSpeech(actor,tenant,id);
  assert.equal(offer.refill.calls,1);
  assert.equal(offer.refill.deferred,1);
  const before=calls.length;
  await batch.refillSpeech(actor,tenant,id,input(offer));
  await limited.drain();
  assert.equal(calls.length,before+1);
  const remainder=await batch.inspectSpeech(actor,tenant,id);
  assert.equal(remainder.cache.ready,1);
  assert.equal(remainder.refill.characters,'Hello!'.length);
  assert.equal(remainder.refill.deferred,0);
  assert.notEqual(offer.refill.token,remainder.refill.token);

  // The first line is already stored. A transport failure on the other
  // line may still be billable, so a retry needs a fresh confirmation.
  const sent=[];
  const unstable=createPublicationSpeech(f.database,{cache:cold,...previewRuntimeOptions({beforeCall:async body=>{
    sent.push(body.input.text);
    if(sent.length===1)throw Error('Synthetic connection loss');
  }})});
  t.after(()=>unstable.close());
  const retry=createCoursePublication(f.database,{speechWorker:unstable});
  const approved=input(await retry.inspectSpeech(actor,tenant,id));
  const failed=await retry.refillSpeech(actor,tenant,id,approved);
  await unstable.drain();
  const outstanding=await retry.inspectSpeech(actor,tenant,id);
  assert.equal(outstanding.progress.status,'interrupted');
  assert.equal(outstanding.progress.calls,1);
  assert.equal(outstanding.progress.generated,0);
  assert.equal(outstanding.cache.ready,1);
  assert.equal(outstanding.refill.calls,1);
  assert.deepEqual(await retry.refillSpeech(actor,tenant,id,approved),failed);
  await assert.rejects(retry.refillSpeech(actor,tenant,id,{...approved,requestId:randomUUID()}),{code:'SPEECH_PLAN_CHANGED'});
  assert.deepEqual(sent,['Hello!']);
  await retry.refillSpeech(actor,tenant,id,input(outstanding));
  await unstable.drain();
  assert.deepEqual(sent,['Hello!','Hello!']);
  assert.equal((await retry.inspectSpeech(actor,tenant,id)).cache.ready,2);

  const interrupted=createPublicationSpeech(f.database,{cache:await storage(t),...previewRuntimeOptions({beforeCall:async body=>{
    calls.push(body.input.text);
    await service.changeState(actor,tenant,id,{requestId:randomUUID(),action:'stop',version:1,confirmed:true,reason:'停止本次测试'});
  }})});
  t.after(()=>interrupted.close());
  const second=createCoursePublication(f.database,{speechWorker:interrupted});
  const estimate=await second.inspectSpeech(actor,tenant,id);
  assert.equal(estimate.refill.calls,2);
  await second.refillSpeech(actor,tenant,id,input(estimate));
  await interrupted.drain();
  assert.equal(calls.length,before+2);
  assert.equal((await second.inspectSpeech(actor,tenant,id)).refill,undefined);
  await assert.rejects(second.refillSpeech(actor,tenant,id,input(estimate)),{code:'CONTENT_UNAVAILABLE'});
});

test('正式预演台词跨发布复用，只补缺失的音频，发布重试不重复计费，学生首次进入多角色场景不调用合成',async t=>{
  const f=await accountFixture(t),cache=await storage(t),scene=visitingScene(),calls=[];
  let transcript;
  const options=previewRuntimeOptions({asrText:()=>transcript,onCall:body=>{if(body.input?.text)calls.push(body.input);},
    goalExamples:Object.fromEntries(scene.turns.map(x=>[x.id,x.text]))});
  const h=await publicationFixture(f,{scene:true,previewOptions:{...options,speechCache:cache}});
  t.after(()=>h.close());
  const course=await h.make(),{draft,tenant}=course;
  for(const role of scene.roles.filter(r=>r.playable)){
    transcript=scene.turns.find(x=>x.speakerRoleId===role.id).text;
    assert.equal((await h.preview(course,'first',role.id)).verification.complete,true);
  }
  assert.ok(calls.length>5);
  const decision=await h.approve(course);
  let missed=false,queued=0;
  const worker=createPublicationSpeech(f.database,{...options,cache:{...cache,read:async(...args)=>{
    if(!missed){missed=true;return null;}
    return cache.read(...args);
  }}});
  t.after(()=>worker.close());
  const service=createCoursePublication(f.database,{config:options.config,speechCache:cache,onPublished:id=>{queued++;worker.enqueue(id);}});
  const publishInput=h.publishInput(draft.revision,decision.reviewId,tenant);
  calls.length=0;
  const publish=()=>service.publish(f.owner.id,tenant,draft.id,publishInput);
  const release=await publish();
  await worker.drain();
  assert.deepEqual(await publish(),release);
  assert.equal(queued,1);
  const report=(await f.database.query("SELECT details FROM speaking.audit_events WHERE target_id=$1 AND action='course.speech_prepared'",[release.publicationId])).rows[0]?.details;
  assert.ok(report?.complete,JSON.stringify(report));
  assert.ok(report.reused>=5,JSON.stringify(report));
  assert.equal(report.calls,1);
  assert.equal(calls.length,1);
  const inspection=await service.inspectSpeech(f.owner.id,tenant,release.publicationId);
  assert.equal(inspection.examples.checked,scene.turns.length);
  assert.equal(inspection.cache.status,'checked');
  assert.ok(inspection.cache.ready>5);
  assert.equal(inspection.cache.ready,inspection.cache.total);
  const cold=createCoursePublication(f.database,{config:options.config,speechCache:await storage(t)});
  const missing=await cold.inspectSpeech(f.owner.id,tenant,release.publicationId);
  assert.deepEqual(missing.cache,{...inspection.cache,ready:0});
  await assert.rejects(service.inspectSpeech(f.teacher.id,tenant,release.publicationId),{code:'CONTENT_NOT_FOUND'});
  assert.equal(calls.length,1);
  const seeded=await seedLearning(f,{config:options.config,preview:false,speechCache:cache,
    providerFactory:opts=>options.providerFactory({...opts,mode:'live'})});
  t.after(()=>seeded.learning.close());
  const task=await seeded.catalog.assign(f.teacher.id,tenant,{classId:seeded.group.id,publicationId:release.publicationId,
    activityIds:['first'],studentIds:null,title:'有声家访',dueAt:null,suitableConfirmed:true,requestId:randomUUID()});
  calls.length=0;
  const start=await seeded.learning.start(seeded.principal,{taskId:task.id,activityId:'first',roleId:'mum',requestId:randomUUID()});
  assert.ok(start.response.audioUrl);
  assert.ok(start.response.dialogueTurns.length>1);
  assert.equal(calls.length,0);
  transcript=scene.turns.find(x=>x.speakerRoleId==='mum').text;
  const next=await seeded.learning.action(seeded.principal,start.id,'submit',{requestId:randomUUID(),revision:start.revision,audio:syntheticAudio});
  assert.ok(next.response.audioUrl);
  assert.equal(calls.length,0);
  assert.equal((await f.database.query("SELECT count(*)::int AS n FROM speaking.provider_usage WHERE stage='tts'")).rows[0].n,0);
});

test('已发布台词只读复用，版本、活动与音色隔离，课堂缓存未命中不会反写发布缓存',async t=>{
  const cache=await storage(t),signal=new AbortController().signal,wave={mimeType:'audio/wav',bytes:Buffer.from(syntheticAudio.base64,'base64')};
  const key={scope:'original',courseId:'test',version:'1',text:'Hi.',voice:'A'};
  let calls=0;
  const fill=async()=>{calls++;return wave;};
  await cache.getOrCreate({...key,scope:publicationScope('a','1')},signal,fill);
  await withPublishedSpeech(cache,'a','1').getOrCreate(key,signal,fill);
  assert.equal(calls,1);
  for(const [id,activity,voice] of [['b','1','A'],['a','2','A'],['a','1','B']]){
    await withPublishedSpeech(cache,id,activity).getOrCreate({...key,scope:randomUUID(),voice},signal,fill);
    assert.equal(await cache.read({...key,scope:publicationScope(id,activity),voice},signal),null);
  }
  assert.equal(calls,4);
});

test('学生与发布后台同时请求相同台词，合成只执行一次',async t=>{
  const cache=await storage(t),signal=new AbortController().signal;
  const original={scope:'student',courseId:'abc',version:'1',text:'Good day.',voice:'A'};
  const key={...original,scope:publicationScope('same','first')};
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  const worker=cache.getOrCreate(key,signal,()=>{started.resolve();return gate.promise;});
  await started.promise;
  assert.equal(await cache.hasReady(key,signal),false);
  let duplicate=false;
  const classroom=withPublishedSpeech(cache,'same','first').getOrCreate(original,signal,()=>{
    duplicate=true;return gate.promise;
  });
  await new Promise(r=>setImmediate(r));
  gate.resolve({mimeType:'audio/wav',bytes:Buffer.from(syntheticAudio.base64,'base64')});
  const [first,second]=await Promise.all([worker,classroom]);
  assert.deepEqual(first.bytes,second.bytes);
  assert.notEqual(first.bytes,second.bytes);
  assert.equal(duplicate,false);
  assert.equal(await cache.hasReady(key,signal),true);
});

test('语音体检区分旧版本、配置变更和参考文本风险，不修改示范',async()=>{
  const scene=visitingScene(),proposal={activities:[{title:'家访',package:scene}]};
  const rows=scene.turns;
  rows[0].text='Welcome at 5.';
  rows[1].text='Thank you / thanks.';
  rows[2].text='How '.repeat(31).trim()+'?';
  const copy=structuredClone(proposal);
  const result=courseExampleReview(proposal);
  assert.deepEqual(proposal,copy);
  assert.equal(result.references.length,3);
  assert.match(result.references[0].problem,/数字/);
  assert.match(result.references[1].problem,/字符/);
  assert.match(result.references[2].problem,/31/);
  assert.equal((await inspectPublishedSpeech('v',[],null,{},{})).status,'unconfigured');
  assert.equal((await inspectPublishedSpeech('v',[{id:'a'}],{profile:{activities:{},model:'old'}},{ttsModel:'new'},{})).status,'mismatch');
});
