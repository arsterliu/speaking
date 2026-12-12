import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { accountFixture } from './helpers/accounts.mjs';
import { createContentMaterials } from '../server/content-materials.mjs';
import {createFixtureModels as createAuthoringModels} from './helpers/model-certification.mjs';
import { createCourseAuthoring } from '../server/course-authoring.mjs';
import { validateProposal } from '../server/authoring-contract.mjs';
import { callAuthoringModel } from '../server/authoring-provider.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { fault } from '../server/errors.mjs';
import sharp from 'sharp';
import {skipMissingArt} from './helpers/art-preparation.mjs';

const pkg = JSON.parse(await readFile(new URL('../fixtures/oral-authoring-example.json',import.meta.url),'utf8'));
export function syntheticProposal(sources=[{id:'page-1',kind:'self-authored'}]) {
  const pack=JSON.parse(JSON.stringify(pkg).replaceAll('self-1',sources[0].id)); pack.sources=sources;
  return {schemaVersion:'course-proposal-v1',title:'教室对话',description:'合成课程制作验证',objectives:['描述动作','主动询问'],learnerNotes:'小学英语基础',assumptions:['电话设定为教学模拟'],
    activities:[{id:'first',title:'教室对话',type:'dialogue',minutes:10,prerequisites:[],package:pack}],samples:[{activityId:'first',kind:'normal',inputs:['The robot is drawing.','Where are you?','What are you doing?'],expected:'完成三个目标'}]};
}
const understanding={summary:'自编教室材料',facts:[{text:'The robot is drawing.',sourceId:'page-1',certainty:'explicit'}],questions:[],assumptions:['电话场景为模拟']};
const review={ready:true,issues:[],summary:'来源与流程检查通过，仍需人工审阅。'};
const fail=(work,code)=>assert.rejects(work,e=>e.code===code);

test('I8a2 independent model protocol bounds: image attribution, no redirects, no retry, secret-safe failures',async()=>{
  for(const protocol of ['openai-compatible','anthropic']) {
    let calls=0;
    const result=await callAuthoringModel({connection:{protocol,base_url:'https://example.com/v1',model:'fixture-model',vision:true},key:'fixture-secret',purpose:'understand',input:{sources:[{id:'page-1'}]},images:[{sourceId:'page-1',bytes:Buffer.from('fixture-image')}],signal:AbortSignal.timeout(1000),fetchImpl:async(url,options)=>{
      calls++;assert.equal(options.redirect,'error');const body=JSON.parse(options.body);assert.equal(body.max_tokens,4000);assert.match(JSON.stringify(body),/page-1/);assert.match(JSON.stringify(body),/base64/);assert.doesNotMatch(JSON.stringify(body),/fixture-secret/);
      return new Response(JSON.stringify(protocol==='anthropic'?{content:[{type:'text',text:JSON.stringify(understanding)}],usage:{input_tokens:20,output_tokens:10}}:{choices:[{message:{content:JSON.stringify(understanding)},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:10}}));
    }});assert.equal(calls,1);assert.equal(result.tokens.input,20);
  }
  let calls=0;await fail(callAuthoringModel({connection:{protocol:'openai-compatible',base_url:'https://example.com',model:'fixture'},key:'secret',purpose:'generate',input:{},fetchImpl:async()=>{calls++;throw new Error('secret with transport');}}),'AUTHORING_OUTCOME_UNKNOWN');assert.equal(calls,1);
});

test('I8a2 durable private course making, pinned configurations, localized revisions and actual engine preview',async t=>{
  const f=await accountFixture(t),db=f.database,materials=createContentMaterials(db,{autoRun:false});t.after(()=>materials.close());
  let calls=0,behavior;
  const invoke=async args=>{calls++;if(behavior)return behavior(args);return {data:args.purpose==='understand'?structuredClone(understanding):args.purpose==='generate'?syntheticProposal(args.input.sources):structuredClone(review),tokens:{input:100,output:200}};};
  const models=createAuthoringModels(db,{secret:f.secret,env:{SPEAKING_TEXT_API_KEY:'fixture-environment-key'},invoke});
  const service=createCourseAuthoring(db,{courseFormat:'task-package-v2',materials,models,previewOptions:previewRuntimeOptions(),autoRun:false});t.after(()=>service.close());
  let connection,selection,courseJob,d;
  await t.test('platform only saves immutable secret references, validates then explicitly activates; save never calls',async()=>{
    await fail(models.list(f.owner.id),'AUTHORING_FORBIDDEN');
    connection=await models.save(f.platform.id,{name:'Fixture connection',protocol:'openai-compatible',baseURL:'https://example.com/v1',model:'fixture',vision:false,envRef:'SPEAKING_TEXT_API_KEY'});assert.equal(calls,0);
    assert.doesNotMatch(JSON.stringify(await models.list(f.platform.id)),/fixture-environment-key|digest|encrypted.*data/);
    await fail(models.activate(f.platform.id,connection.id,'generate'),'AUTHORING_VALIDATION_REQUIRED');
    for(const use of ['understand','generate','review']){const validator=data=>assert.ok(data),request={confirmed:true,requestId:randomUUID()},sample={input:{sources:[{id:'page-1',kind:'self-authored'}]}};const validated=await models.certifyFixture(f.platform.id,connection.id,use,request,sample,validator);const repeated=await models.certifyFixture(f.platform.id,connection.id,use,request,sample,validator);assert.deepEqual(repeated,validated);await models.activate(f.platform.id,connection.id,use);}
    const p=(await models.list(f.platform.id)).policy;await models.updatePolicy(f.platform.id,{version:p.version,enabled:true,defaultTokenBudget:500000});assert.equal(calls,3);
  });
  await t.test('material selection and private tenant isolation; duplicate request only one job',async()=>{
    const source=await materials.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:'Synthetic classroom',kind:'text',text:'The robot is drawing.',files:[],usageNote:'Self-authored fixture',allowAdapt:true,allowDownload:false});
    selection=await materials.select(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),revision:1,pages:[1]});
    const input={requestId:randomUUID(),selectionId:selection.id,ageNotes:'三年级',minutes:10};const results=await Promise.all([service.create(f.owner.id,f.alpha.id,input),service.create(f.owner.id,f.alpha.id,input)]);assert.equal(results[0].id,results[1].id);courseJob=results[0];
    await fail(service.get(f.other.id,f.beta.id,courseJob.id),'AUTHORING_NOT_FOUND');await fail(service.get(f.platform.id,null,courseJob.id),'AUTHORING_NOT_FOUND');await fail(service.list(f.student.id,f.alpha.id),'MATERIAL_FORBIDDEN');
    await fail(service.create(f.owner.id,f.alpha.id,{...input,goal:'different'}),'REQUEST_CONFLICT');
    assert.doesNotMatch(JSON.stringify(await service.get(f.owner.id,f.alpha.id,courseJob.id)),/fixture-environment-key|reserved_cny|connection_id|config_snapshot/);
  });
  await t.test('complete understanding -> generation -> independent review persists exactly one draft',async()=>{
    assert.equal(await service.runNext(),true);assert.equal((await service.get(f.owner.id,f.alpha.id,courseJob.id)).stage,'generate');
    assert.equal(await service.runNext(),true);assert.equal(await service.runNext(),true);assert.equal(await service.runNext(),false);
    const completed=await service.get(f.owner.id,f.alpha.id,courseJob.id);assert.equal(completed.status,'reviewable');assert.ok(completed.draftId);d=await service.getDraft(f.owner.id,f.alpha.id,completed.draftId);assert.equal(d.revision,1);assert.equal(d.approval,'unreviewed');assert.equal(calls,6);
    assert.equal((await db.query('SELECT count(*)::integer AS n FROM speaking.authoring_drafts')).rows[0].n,1);
  });
  await t.test('live preview with synthetic transport runs engine, persists across restart and isolates student records',async()=>{
    await skipMissingArt(db,d.id);
    let preview=await service.preview(f.owner.id,f.alpha.id,d.id,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()});assert.match(preview.response,/robot/);
    const args={revision:1,activityId:'first',previewId:preview.id,turnRevision:preview.turnRevision,action:'help',kind:'example',requestId:randomUUID()};preview=await service.preview(f.owner.id,f.alpha.id,d.id,args);assert.match(preview.response,/drawing/);
    const repeat=await service.preview(f.owner.id,f.alpha.id,d.id,args);assert.deepEqual(repeat,preview);
    const restarted=createCourseAuthoring(db,{courseFormat:'task-package-v2',materials,models,previewOptions:previewRuntimeOptions(),autoRun:false});t.after(()=>restarted.close());
    preview=await restarted.preview(f.owner.id,f.alpha.id,d.id,{revision:1,activityId:'first',previewId:preview.id});
    for(const input of ['wrong content','The robot is drawing.','Where are you?','What are you doing?'])preview=await restarted.preview(f.owner.id,f.alpha.id,d.id,{revision:1,activityId:'first',previewId:preview.id,turnRevision:preview.turnRevision,action:'submit',text:input,requestId:randomUUID()});
    assert.equal(preview.status,'completed');assert.equal(preview.practiceView.completionEvidence.filter(g=>g.completed).length,3);assert.equal(calls,6);assert.equal((await db.query('SELECT count(*)::integer AS n FROM speaking.learning_sessions')).rows[0].n,0);
  });
  await t.test('localized candidate preserves unrelated course fields, old revision cannot override new, adoption invalidates approval',async()=>{
    behavior=async args=>{if(args.purpose==='review')return{data:review,tokens:{input:100,output:200}};const candidate=syntheticProposal(args.input.sources);candidate.title='unexpected rewrite';candidate.activities[0].title='缩短版对话';return{data:candidate,tokens:{input:100,output:200}};};
    const j=await service.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id,draftId:d.id,revision:1,targetActivity:'first',feedback:'缩短这个活动'});await service.runNext();await service.runNext();
    const candidate=await service.get(f.owner.id,f.alpha.id,j.id);assert.equal(candidate.candidate.title,d.proposal.title);assert.deepEqual(candidate.diff.map(x=>x.field),['activity:first']);assert.equal((await service.getDraft(f.owner.id,f.alpha.id,d.id)).revision,1);
    const adopted=await service.adopt(f.owner.id,f.alpha.id,j.id,{revision:1});assert.equal(adopted.revision,2);assert.equal((await service.getDraft(f.owner.id,f.alpha.id,d.id)).approval,'unreviewed');
    await fail(service.preview(f.owner.id,f.alpha.id,d.id,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()}),'AUTHORING_CHANGED');behavior=null;
  });
  await t.test('review choices bind to the current revision and survive into generation without changing the working draft',async()=>{
    const heldReview={ready:false,issues:['核对主人与客人角色'],summary:'需要核对'};
    await db.query('UPDATE speaking.authoring_revisions SET review=$3::jsonb WHERE draft_id=$1 AND revision=$2',[d.id,2,JSON.stringify(heldReview)]);
    const input={requestId:randomUUID(),selectionId:selection.id,draftId:d.id,revision:2,feedback:'保留角色轮换',reviewDecisions:[{issueIndex:0,action:'keep'}]};
    let observed;
    behavior=async args=>{observed=args.input;return {data:syntheticProposal(args.input.sources),tokens:{input:100,output:200}};};
    await fail(service.create(f.owner.id,f.alpha.id,{...input,revision:1}),'AUTHORING_CHANGED');
    const j=await service.create(f.owner.id,f.alpha.id,input);const same=await service.create(f.owner.id,f.alpha.id,input);assert.equal(same.id,j.id);
    await service.runNext();assert.deepEqual(observed.requirements.reviewDecisions,[{issueIndex:0,action:'keep',issue:'核对主人与客人角色'}]);assert.equal(observed.machineReview,undefined);
    assert.equal((await service.getDraft(f.owner.id,f.alpha.id,d.id)).revision,2);await service.cancel(f.owner.id,f.alpha.id,j.id);behavior=null;
  });
  await t.test('paused revision accepts human feedback on the same candidate and still requires review',async()=>{
    let observed;
    behavior=async args=>{observed=args.input;return {data:args.purpose==='review'?{ready:false,issues:['核对轮次'],summary:'待修订'}:syntheticProposal(args.input.sources),tokens:{input:100,output:200}};};
    const j=await service.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id,draftId:d.id,revision:2,feedback:'核对课程'});
    for(let i=0;i<6;i++){if((await service.get(f.owner.id,f.alpha.id,j.id)).status==='needs_revision')break;await service.runNext();}
    assert.equal((await service.get(f.owner.id,f.alpha.id,j.id)).status,'needs_revision');
    await fail(service.resume(f.owner.id,f.alpha.id,j.id,{feedback:'保留角色轮换'}),'AUTHORING_CONFIRM_REQUIRED');
    await fail(service.adopt(f.owner.id,f.alpha.id,j.id,{revision:2}),'AUTHORING_CHANGED');
    await service.resume(f.owner.id,f.alpha.id,j.id,{feedback:'保留角色轮换，修正赠礼顺序',retryConfirmed:true});
    await service.runNext();assert.equal(observed.requirements.feedback,'保留角色轮换，修正赠礼顺序');assert.ok(observed.existing);assert.ok(observed.understanding);
    assert.equal((await service.getDraft(f.owner.id,f.alpha.id,d.id)).revision,2);
    await service.cancel(f.owner.id,f.alpha.id,j.id);behavior=null;
  });
  await t.test('失败的场景修改可补充意见并沿用失败依据，原稿只在检查通过并采用后更新',async()=>{
    const original=await service.getDraft(f.owner.id,f.alpha.id,d.id),seen=[];
    let invalid=true;
    behavior=async args=>{
      seen.push({purpose:args.purpose,input:structuredClone(args.input)});
      const candidate=syntheticProposal(args.input.sources);
      if(invalid)candidate.activities[0].package.tasks[1].learnerRoleZh='客人';
      else candidate.activities[0].title='已按补充意见调整';
      return {data:args.purpose==='review'?structuredClone(review):candidate,tokens:{input:100,output:200}};
    };
    const j=await service.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id,draftId:d.id,revision:2,targetActivity:'first',feedback:'主人先介绍妈妈，再由妈妈问候客人'});
    await service.runNext();await service.runNext();
    const failed=await service.get(f.owner.id,f.alpha.id,j.id);
    assert.equal(failed.status,'failed');assert.equal(failed.stage,'generate');assert.equal(failed.candidate,null);
    assert.match(failed.guidance.detail,/第 1 个场景、第 2 个任务/);assert.doesNotMatch(failed.guidance.detail,/NaN|nameZh|课程尚未形成可运行工作稿/);
    assert.match(failed.guidance.saved,/原工作稿.*保留/);assert.match(failed.guidance.nextStep,/调整修改意见/);
    const before=(await db.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[j.id])).rows[0].outputs;
    const feedback='主人先介绍妈妈，妈妈询问姓名，客人回答；学生始终扮演客人';
    await fail(service.resume(f.owner.id,f.alpha.id,j.id,{feedback}),'AUTHORING_CONFIRM_REQUIRED');
    await fail(service.resume(f.other.id,f.beta.id,j.id,{feedback,retryConfirmed:true}),'AUTHORING_NOT_FOUND');
    await fail(service.resume(f.owner.id,f.alpha.id,j.id,{feedback:' ',retryConfirmed:true}),'AUTHORING_INVALID');
    await db.query('UPDATE speaking.authoring_jobs SET base_revision=1 WHERE id=$1',[j.id]);
    await fail(service.resume(f.owner.id,f.alpha.id,j.id,{feedback,retryConfirmed:true}),'AUTHORING_CHANGED');
    await db.query('UPDATE speaking.authoring_jobs SET base_revision=2 WHERE id=$1',[j.id]);
    const resumed=await service.resume(f.owner.id,f.alpha.id,j.id,{feedback,retryConfirmed:true});
    assert.equal(resumed.id,j.id);assert.equal(resumed.targetActivity,'first');assert.equal(resumed.requirements.feedback,feedback);
    const retained=(await db.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[j.id])).rows[0].outputs;
    assert.deepEqual(retained,before,'补充意见保留失败候选、原材料理解及人工复核依据');
    await service.runNext();assert.equal((await service.get(f.owner.id,f.alpha.id,j.id)).status,'failed');
    assert.equal(await service.runNext(),false,'再次失败仍暂停，不无限重试');
    invalid=false;await service.resume(f.owner.id,f.alpha.id,j.id,{feedback,retryConfirmed:true});await service.runNext();
    assert.equal(seen.at(-1).purpose,'generate');assert.equal(seen.at(-1).input.requirements.feedback,feedback);
    assert.equal(seen.at(-1).input.targetActivity,'first');assert.ok(seen.at(-1).input.understanding);assert.ok(seen.at(-1).input.existing);
    assert.ok(seen.at(-1).input.structureRepair.validationIssues.some(i=>i.path.endsWith('tasks.1.learnerRoleZh')));
    await fail(service.adopt(f.owner.id,f.alpha.id,j.id,{revision:2}),'AUTHORING_CHANGED');
    await service.runNext();assert.equal(seen.at(-1).purpose,'review');assert.equal((await service.get(f.owner.id,f.alpha.id,j.id)).status,'reviewable');
    const unchanged=await service.getDraft(f.owner.id,f.alpha.id,d.id);assert.equal(unchanged.revision,2);assert.deepEqual(unchanged.proposal,original.proposal);
    assert.equal(seen.filter(x=>x.purpose==='understand').length,0);behavior=null;
  });
  await t.test('critical questions pause; absence of models saves waiting job without invocation',async()=>{
    behavior=async()=>({data:{...understanding,questions:['这份材料的角色是谁？']},tokens:{input:100,output:200}});
    const j=await service.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id});await service.runNext();assert.equal((await service.get(f.owner.id,f.alpha.id,j.id)).status,'needs_input');
    await service.resume(f.owner.id,f.alpha.id,j.id,{answers:'角色是教室里的机器人。'});behavior=null;await service.runNext();await service.runNext();
    await models.revoke(f.platform.id,connection.id);const before=calls;
    const waiting=await service.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id});await service.runNext();assert.equal((await service.get(f.owner.id,f.alpha.id,waiting.id)).status,'waiting_service');assert.equal(calls,before);
    // Old persisted status messages must not tell an institution owner to contact themselves.
    const legacyReason='制作暂不可用，材料和进度已保存。请联系负责人后继续。';
    await db.query('UPDATE speaking.authoring_jobs SET reason=$2 WHERE id=$1',[waiting.id,legacyReason]);
    assert.doesNotMatch((await service.get(f.owner.id,f.alpha.id,waiting.id)).reason,/联系负责人/);
    assert.equal((await db.query('SELECT reason FROM speaking.authoring_jobs WHERE id=$1',[waiting.id])).rows[0].reason,legacyReason);
    for(const use of ['understand','generate','review'])await fail(models.activate(f.platform.id,connection.id,use),'AUTHORING_MODEL_UNAVAILABLE');
  });
  await t.test('HTTP platform-only model configuration and tenant selection / CSRF boundaries',async()=>{
    const server=createWorkspaceApp({...f,database:db,materials,authoring:service,authoringModels:models});server.listen(new URL(f.baseURL).port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
    for(const path of ['workspace-learning.js','dialogue-label.js']) {
      const asset=await fetch(f.baseURL+'/'+path);assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/javascript/);
    }
    const login=await f.signIn(f.owner),headers={cookie:login.cookie};assert.equal((await fetch(`${f.baseURL}/api/platform/authoring-models`,{headers})).status,403);
    assert.equal((await fetch(`${f.baseURL}/api/org/${f.alpha.id}/authoring`,{headers})).status,409);
    assert.equal((await fetch(`${f.baseURL}/api/org/${f.alpha.id}/authoring`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'})).status,403);
  });
});

test('I8a2 server preserves a second activity, rejects unsupported types, malformed provenance and oversized task packages',()=>{
  const base=syntheticProposal(),second=structuredClone(base.activities[0]);second.id='second';second.title='原活动';base.activities.push(second);
  const changed=structuredClone(base);changed.activities[0].title='候选';changed.activities[1].title='unwanted change';
  const result=validateProposal(changed,[{id:'page-1',kind:'self-authored'}],{existing:base,targetActivity:'first'});assert.equal(result.activities[1].title,'原活动');
  changed.activities[0].type='retell';assert.throws(()=>validateProposal(changed,[{id:'page-1'}]),e=>e.code==='AUTHORING_INVALID');
  changed.activities[0].type='dialogue';changed.activities[0].package.sources=[{id:'not-selected'}];assert.throws(()=>validateProposal(changed,[{id:'page-1'}]),e=>e.code==='SOURCE_INVALID');
});

test('I8a2 unknown/cancellation recovery, immutable stage model binding, image capability and quota',async t=>{
  const f=await accountFixture(t),db=f.database,materials=createContentMaterials(db,{autoRun:false});t.after(()=>materials.close());let mode='okay',enter,release,calls=0;const seen=[],inputs=[];
  const invoke=async args=>{calls++;seen.push(args.connection.name);inputs.push(args.input);if(mode==='unknown')throw fault('AUTHORING_OUTCOME_UNKNOWN','synthetic unknown');
    if(mode==='hold'){enter();await new Promise(resolve=>{release=resolve;});}
    if(mode==='invalid')return{data:{not:'a proposal'},tokens:{input:100,output:200}};
    return{data:args.purpose==='understand'?understanding:args.purpose==='generate'?syntheticProposal(args.input.sources):review,tokens:{input:100,output:200}};};
  const models=createAuthoringModels(db,{secret:f.secret,env:{},invoke}),one=createCourseAuthoring(db,{courseFormat:'task-package-v2',materials,models,previewOptions:previewRuntimeOptions(),autoRun:false}),two=createCourseAuthoring(db,{courseFormat:'task-package-v2',materials,models,previewOptions:previewRuntimeOptions(),autoRun:false});t.after(()=>one.close());t.after(()=>two.close());
  async function config(name){const c=await models.save(f.platform.id,{name,protocol:'openai-compatible',baseURL:'https://example.com',model:'fixture',vision:false,apiKey:'fixture-encrypted-key'});for(const use of ['understand','generate','review']){await models.certifyFixture(f.platform.id,c.id,use,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await models.activate(f.platform.id,c.id,use);}return c;}
  const c1=await config('first-model'),policy=(await models.list(f.platform.id)).policy;await models.updatePolicy(f.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000});
  const source=await materials.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:'Fixture',kind:'text',text:'The robot is drawing.',files:[],usageNote:'Self authored',allowAdapt:true,allowDownload:false}),selection=await materials.select(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),revision:1,pages:[1]});
  const start=()=>one.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id});
  await t.test('two workers only invoke claimed stage once; activation affects new jobs, not pinned existing stages',async()=>{
    const j=await start(),before=calls;await Promise.all([one.runNext(),two.runNext()]);assert.equal(calls,before+1);
    await config('replacement-model');await one.runNext();await one.runNext();assert.deepEqual(seen.slice(-2),['first-model','first-model']);assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).status,'reviewable');
    await models.revoke(f.platform.id,c1.id);assert.doesNotMatch(JSON.stringify(await models.list(f.platform.id)),/fixture-encrypted-key|"tag"|"iv"/);
  });
  await t.test('transport unknown remains reserved, is never retried by worker, explicit retry resumes only current stage',async()=>{
    const j=await start();mode='unknown';const before=calls;await one.runNext();assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).status,'unknown');await one.runNext();assert.equal(calls,before+1);
    const usage=await models.usage(f.platform.id);assert.equal(usage[0].status,'unknown');assert.equal(usage[0].token_total,null);assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).budget.remaining,480000);await models.reconcile(f.platform.id,usage[0].id,{input:100,output:200,note:'Synthetic provider request usage verified'});
    await fail(one.resume(f.owner.id,f.alpha.id,j.id,{}),'AUTHORING_CONFIRM_REQUIRED');mode='okay';await one.resume(f.owner.id,f.alpha.id,j.id,{retryConfirmed:true});await one.runNext();await one.runNext();await one.runNext();assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).status,'reviewable');
  });
  await t.test('invalid generation gets one contextual repair then pauses, retains private evidence and resumes without repeating understanding',async()=>{
    const j=await start();await one.runNext();mode='invalid';const before=calls;
    await one.runNext();assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).status,'queued');
    await one.runNext();const failed=await one.get(f.owner.id,f.alpha.id,j.id);assert.equal(failed.status,'failed');assert.ok(failed.understanding);assert.equal(failed.candidate,null);
    assert.deepEqual(inputs.at(-1).structureRepair.candidate,{not:'a proposal'});assert.equal(inputs.at(-1).structureRepair.field,'proposal');assert.ok(inputs.at(-1).understanding);
    assert.equal(failed.guidance.action,'修复并继续');assert.doesNotMatch(JSON.stringify(failed),/"not":"a proposal"/);
    assert.equal(await one.runNext(),false);assert.equal(calls,before+2);assert.equal(failed.budget.used,900);
    await fail(one.resume(f.owner.id,f.alpha.id,j.id,{feedback:'保留本课范围，补充完整场景'}),'AUTHORING_CONFIRM_REQUIRED');
    mode='okay';await one.resume(f.owner.id,f.alpha.id,j.id,{feedback:'保留本课范围，补充完整场景',retryConfirmed:true});await one.runNext();await one.runNext();
    const done=await one.get(f.owner.id,f.alpha.id,j.id);assert.equal(done.status,'reviewable');assert.ok(done.draftId);assert.equal(calls,before+4);
    const row=(await db.query('SELECT outputs FROM speaking.authoring_jobs WHERE id=$1',[j.id])).rows[0];assert.equal(row.outputs.failedResponse,undefined);
  });
  await t.test('cancel while remote call is in progress cannot create draft from late output',async()=>{
    const j=await start();mode='hold';const entered=new Promise(resolve=>{enter=resolve;});const run=one.runNext();await entered;await one.cancel(f.owner.id,f.alpha.id,j.id);release();await run;assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).status,'canceled');assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).candidate,null);mode='okay';
  });
  await t.test('lease expiration marks unknown, preserves previous stages and never queues a repeated paid call',async()=>{
    const j=await start();await one.runNext();const claim=randomUUID(),callId=randomUUID(),snapshot=(await db.query('SELECT config_snapshot FROM speaking.authoring_jobs WHERE id=$1',[j.id])).rows[0].config_snapshot;
    await db.transaction(async tx=>{await models.beginCall(tx,{id:callId,connectionId:snapshot.generate,purpose:'generate',jobId:j.id,tenant:f.alpha.id,actor:f.owner.id});await tx.query("UPDATE speaking.authoring_jobs SET status='running',claim_id=$2,active_call=$3,lease_until=now()-interval '1 minute' WHERE id=$1",[j.id,claim,callId]);});
    const before=calls;await two.recover();const recovered=await one.get(f.owner.id,f.alpha.id,j.id);assert.equal(recovered.status,'unknown');assert.ok(recovered.understanding);await one.runNext();assert.equal(calls,before);assert.equal((await db.query('SELECT status FROM speaking.authoring_calls WHERE id=$1',[callId])).rows[0].status,'unknown');await one.cancel(f.owner.id,f.alpha.id,j.id);
  });
  await t.test('token budget stops only this course and preserves completed stages',async()=>{
    const j=await start();let budget=(await one.get(f.owner.id,f.alpha.id,j.id)).budget;
    await one.updateBudget(f.owner.id,f.alpha.id,j.id,{version:budget.version,limit:300});
    await one.runNext();const before=calls;await one.runNext();const paused=await one.get(f.owner.id,f.alpha.id,j.id);
    assert.equal(paused.status,'waiting_service');assert.equal(paused.stage,'generate');assert.equal(paused.budget.used,300);assert.equal(calls,before);await one.cancel(f.owner.id,f.alpha.id,j.id);
  });
  await t.test('image source is retained and text-only connections cannot silently ignore the image',async()=>{
    const png=await sharp({create:{width:64,height:64,channels:3,background:'#ff0000'}}).png().toBuffer();
    const source=await materials.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),title:'Image fixture',kind:'images',files:[{name:'red.png',mimeType:'image/png',size:png.length}],usageNote:'Self-authored red image',allowAdapt:true,allowDownload:false});
    await materials.upload(f.owner.id,f.alpha.id,source.id,source.files[0].id,png);await materials.start(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),version:source.version,pages:[1]});await materials.runNext();
    const parsed=await materials.get(f.owner.id,f.alpha.id,source.id),selection=await materials.select(f.owner.id,f.alpha.id,source.id,{requestId:randomUUID(),revision:parsed.revision,pages:[1]});
    const before=calls,j=await one.create(f.owner.id,f.alpha.id,{requestId:randomUUID(),selectionId:selection.id});await one.runNext();assert.equal(calls,before);assert.equal((await one.get(f.owner.id,f.alpha.id,j.id)).status,'waiting_service');
    assert.equal((await materials.getSelection(f.owner.id,f.alpha.id,selection.id)).pages[0].text,'');
  });
});
