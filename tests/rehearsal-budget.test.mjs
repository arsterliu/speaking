import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {skipMissingArt} from './helpers/art-preparation.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createProvider} from '../server/providers.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createInstitutionLearning} from '../server/institution-learning.mjs';
import {createServiceUsage} from '../server/service-usage.mjs';

for(const previewMode of ['formal','trial'])test('管理端'+previewMode+'演练超过旧次数、调用和时间限制仍可继续，用量记录和幂等保留',async t=>{
  const f=await accountFixture(t);let clock=Date.now(),calls=0;
  const options=previewRuntimeOptions({onCall:()=>calls++,pronunciation:true});options.config.maxCalls=1;
  const h=await publicationFixture(f,{previewOptions:options,now:()=>clock});t.after(()=>h.close());
  const c=await h.make(),actor=c.actor.id,id=c.draft.id,tenant=c.tenant;await skipMissingArt(h.db,id);
  let p=await h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',previewMode,confirmed:true,requestId:randomUUID()});
  const row=(await h.db.query('SELECT state FROM speaking.authoring_previews WHERE id=$1',[p.id])).rows[0];
  for(let i=0;i<200;i++)row.state.requests['old-'+i]={};
  await h.db.query('UPDATE speaking.authoring_previews SET state=$2::jsonb WHERE id=$1',[p.id,JSON.stringify(row.state)]);
  await h.db.query("INSERT INTO speaking.authoring_preview_usage(id,preview_id,stage,status) SELECT gen_random_uuid(),$1,'tts','completed' FROM generate_series(1,600)",[p.id]);
  clock+=2*86400000;
  p=await h.authoring.preview(actor,tenant,id,{previewId:p.id});
  assert.equal(p.status,'active');assert.equal(p.practiceView.expiresAt,null);
  assert.equal(p.practiceView.response.audioUrl,null,'会话不设时限，过期语音缓存仍须失效');
  assert.equal(p.practiceView.callBudget.limit,null);assert.equal(p.practiceView.callBudget.exhausted,false);
  await h.authoring.preview(actor,tenant,id,{previewId:p.id,action:'access'});
  const input={revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId:randomUUID(),action:'submit',audio:syntheticAudio};
  p=await h.authoring.preview(actor,tenant,id,input);await h.authoring.previewDrain();
  assert.equal(p.status,'active');assert.equal(p.practiceView.outcome.achieved,1);assert.ok(p.practiceView.response.audioUrl);
  assert.ok(p.practiceView.response.audioExpiresAt>clock);
  const n=calls;p=await h.authoring.preview(actor,tenant,id,input);assert.equal(calls,n);
  p=await h.authoring.preview(actor,tenant,id,{previewId:p.id});
  assert.equal(p.practiceView.feedback[0].status,'succeeded');assert.ok(p.practiceView.callBudget.used>600);
  assert.equal((await h.db.query('SELECT count(*)::int n FROM speaking.service_reservations')).rows[0].n,0,'管理演练不消耗学生权益');
  await h.authoring.preview(actor,tenant,id,{previewId:p.id,action:'stop'});
  await assert.rejects(h.authoring.preview(actor,tenant,id,{...input,requestId:randomUUID(),turnRevision:p.turnRevision+1}),{code:'AUTHORING_CHANGED'});
});

test('默认学生引擎仍受次数、时长控制，客户端字段不能关闭服务端限制',async()=>{
  let clock=0;
  const engine=createEngine({store:createStore({now:()=>clock}),now:()=>clock,maxTurns:1,providerFactory:()=>createProvider({mode:'demo'})});
  let p=await engine.createSession('learner',{enforceSessionLimits:false});
  assert.equal(p.expiresAt,15*60000);
  p=await engine.help('learner',p.id,{revision:p.revision,requestId:randomUUID(),kind:'keyword'});
  assert.equal(p.status,'stopped');assert.equal(p.endReason,'session_limit');
  p=await engine.createSession('learner',{});clock=15*60000;
  assert.equal(engine.get('learner',p.id).status,'stopped');
});

test('学生累计练习额度沿用服务周期账本：跨会话累计、重启不重置、重复开始不重复计数',async t=>{
  const f=await accountFixture(t),l=await seedLearning(f);t.after(()=>l.learning.close());
  const usage=createServiceUsage(f.database),period=(await usage.read(f.platform.id,f.alpha.id)).periods[0];
  await usage.savePeriod(f.platform.id,f.alpha.id,{id:period.id,startsAt:period.startsAt,endsAt:period.endsAt,enabled:true,practiceLimit:2,assessmentLimit:100,callLimit:1000});
  const input={taskId:l.task.id,requestId:randomUUID()};
  let p=await l.learning.start(l.principal,input);
  assert.equal((await l.learning.start(l.principal,input)).id,p.id);
  await l.learning.stop(l.principal,p.id);
  const restarted=createInstitutionLearning(f.database,{enabled:true,preview:true});t.after(()=>restarted.close());
  p=await restarted.start(l.principal,{taskId:l.task.id,requestId:randomUUID()});await restarted.stop(l.principal,p.id);
  await assert.rejects(restarted.start(l.principal,{taskId:l.task.id,requestId:randomUUID()}),{code:'SERVICE_ALLOWANCE'});
  assert.equal((await usage.read(f.platform.id,f.alpha.id)).periods[0].practicesUsed,2);
});
