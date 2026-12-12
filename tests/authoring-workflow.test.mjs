import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { accountFixture } from './helpers/accounts.mjs';
import { syntheticProposal, syntheticUnderstanding, syntheticReview } from './helpers/authoring-fixture.mjs';
import { createContentMaterials } from '../server/content-materials.mjs';
import {createFixtureModels as createAuthoringModels} from './helpers/model-certification.mjs';
import { createCourseAuthoring } from '../server/course-authoring.mjs';
import { authoringWorkflowSample, authoringHttp } from '../server/authoring-http.mjs';
import { authoringPrompt } from '../server/authoring-provider.mjs';
import { authoringRules } from '../server/authoring-workflow.mjs';
import { fault } from '../server/errors.mjs';
const evidencedReview=(proposal,problem)=>({summary:'待修订',findings:[{category:'language',severity:'blocking',path:'title',quote:proposal.title,problem,impact:'课程名称不能准确说明练习内容',suggestion:'修正名称'}]});

async function harness(t, behavior, {vision=false}={}) {
  const f=await accountFixture(t),calls=[];
  const models=createAuthoringModels(f.database,{secret:f.secret,env:{},invoke:async args=>{
    calls.push(structuredClone({...args,key:undefined,signal:undefined}));
    return behavior?behavior(args,calls):{data:args.purpose==='understand'?syntheticUnderstanding:args.purpose==='generate'?syntheticProposal(args.input.sources):syntheticReview,tokens:{input:40,output:60}};
  }});
  const c=await models.save(f.platform.id,{name:'合成全流程',protocol:'openai-compatible',baseURL:'https://example.invalid',model:'synthetic',vision,apiKey:'synthetic-secret'});
  const sample=await authoringWorkflowSample();
  async function start(options={}){const input={confirmed:true,requestId:randomUUID(),...options};await models.validateWorkflow(f.platform.id,c.id,input,sample);return input;}
  async function done(id){for(let i=0;i<1500;i++){const state=await models.workflowStatus(f.platform.id,id);if(state.passed!==null)return state;await setImmediate();}throw Error('workflow did not settle');}
  return {...f,models,c,sample,calls,start,done};
}

test('理解、生成、复核共享业务规则，复核只按实际字段语义检查',()=>{
  for(const stage of ['understand','generate','review'])assert.ok(authoringPrompt(stage).includes(authoringRules));
  assert.match(authoringPrompt('review',{machineReview:{issues:['old']}}),/上一轮机器复核/u);
});

test('接入测试传递本次实际产物，独立复核并自动修订，共用预算且幂等、不自动启用',async t=>{
  let generation=0,reviews=0;
  const h=await harness(t,async args=>{
    let data;
    if(args.purpose==='understand')data={...syntheticUnderstanding,summary:'本次实际理解标记'};
    if(args.purpose==='generate'){
      assert.equal(args.input.understanding.summary,'本次实际理解标记');
      if(generation)assert.deepEqual(args.input.machineReview.issues,['修改描述']);
      else {assert.equal(args.input.proposal,undefined);assert.equal(args.input.existing,undefined);}
      data=syntheticProposal(args.input.sources);data.title=`实际生成${++generation}`;
    }
    if(args.purpose==='review'){
      assert.equal(args.input.proposal.title,`实际生成${generation}`);
      data=++reviews===1?evidencedReview(args.input.proposal,'修改描述'):syntheticReview;
    }
    return {data,tokens:{input:40,output:60}};
  });
  const input=await h.start();await h.models.validateWorkflow(h.platform.id,h.c.id,input,h.sample);
  assert.equal((await h.done(input.requestId)).passed,true);
  assert.deepEqual(h.calls.map(c=>c.purpose),['understand','generate','review','generate','review']);
  await h.models.validateWorkflow(h.platform.id,h.c.id,input,h.sample);assert.equal(h.calls.length,5);
  const records=(await h.database.query('SELECT c.purpose,c.budget_id,c.token_total,o.output FROM speaking.authoring_calls c JOIN speaking.authoring_call_outputs o ON o.call_id=c.id')).rows;
  assert.equal(records.length,5);assert.equal(new Set(records.map(c=>c.budget_id)).size,1);assert.equal(records.reduce((n,r)=>n+Number(r.token_total),0),500);
  const state=await h.models.list(h.platform.id);assert.equal(state.bindings.length,0);assert.equal(state.connections[0].validations.filter(v=>v.passed).length,3);
  assert.equal((await h.models.workflowStatus(h.platform.id,input.requestId)).status,'passed');
  await assert.rejects(h.models.workflowStatus(h.owner.id,input.requestId),{code:'AUTHORING_FORBIDDEN'});
  await assert.rejects(h.models.validateWorkflow(h.platform.id,h.c.id,{...input,purpose:'review'},h.sample),{code:'REQUEST_CONFLICT'});
});

test('完整测试能固定不同环节模型，选择复核模型不会覆盖已启用理解及生成配置',async t=>{
  const h=await harness(t);
  for(const use of ['understand','generate']){
    await h.models.certifyFixture(h.platform.id,h.c.id,use,{confirmed:true,requestId:randomUUID()},h.sample,()=>{});
    await h.models.activate(h.platform.id,h.c.id,use);
  }
  const second=await h.models.save(h.platform.id,{name:'独立复核',protocol:'openai-compatible',baseURL:'https://example.invalid',model:'reviewer',vision:false,apiKey:'synthetic-secret'});
  const before=h.calls.length,id=randomUUID();
  await h.models.validateWorkflow(h.platform.id,second.id,{confirmed:true,requestId:id,purpose:'review'},h.sample);
  assert.equal((await h.done(id)).passed,true);
  assert.deepEqual(h.calls.slice(before).map(c=>c.connection.id),[h.c.id,h.c.id,second.id]);
});

test('相同候选、重复问题、预算用尽、澄清及网络异常会停止完整测试，不无限重试',async t=>{
  for(const mode of ['unchanged','same-issues','budget','questions','network','missing-usage'])await t.test(mode,async t=>{
    let generation=0;
    const h=await harness(t,args=>{
      if(mode==='network')throw fault('AUTHORING_OUTCOME_UNKNOWN','synthetic transport failure');
      let data=args.purpose==='understand'?structuredClone(syntheticUnderstanding):args.purpose==='generate'?syntheticProposal(args.input.sources):evidencedReview(args.input.proposal,'仍缺少帮助');
      if(mode==='same-issues'&&args.purpose==='generate')data.title=`候选${++generation}`;
      if(mode==='questions'&&args.purpose==='understand')data.questions=['角色需要确认'];
      return {data,tokens:mode==='missing-usage'?{}:{input:40,output:60}};
    });
    if(mode==='budget'){const p=(await h.models.list(h.platform.id)).policy;await h.models.updatePolicy(h.platform.id,{version:p.version,enabled:false,defaultTokenBudget:100});}
    const input=await h.start();const result=await h.done(input.requestId);assert.equal(result.passed,false);
    const counts={unchanged:5,'same-issues':6,budget:1,questions:1,network:1,'missing-usage':5};assert.equal(h.calls.length,counts[mode]);
    await h.models.validateWorkflow(h.platform.id,h.c.id,input,h.sample);assert.equal(h.calls.length,counts[mode]);
    assert.equal((await h.models.list(h.platform.id)).connections[0].validations.length,0);
  });
});

test('重启后的超时测试仅核对状态，不重新派发；界面接口不返回产物和问题详情',async t=>{
  const h=await harness(t),id=randomUUID();
  const budget=(await h.database.query("INSERT INTO speaking.authoring_token_budgets(id,kind,created_by,token_limit) VALUES($1,'test',$2,500000) RETURNING id",[randomUUID(),h.platform.id])).rows[0].id;
  await h.database.query("INSERT INTO speaking.authoring_workflow_tests(id,created_by,connection_id,config_snapshot,budget_id,vision,status,updated_at) VALUES($1,$2,$3,'{}',$4,false,'queued',now()-interval '3 minutes')",[id,h.platform.id,h.c.id,budget]);
  const result=await h.models.workflowStatus(h.platform.id,id);assert.deepEqual(result,{id,status:'unknown',passed:false});assert.equal(h.calls.length,0);
});

test('文字课程完整测试不要求认色，图像能力配置不改变课程输入，逐步保存实际产物',async t=>{
  for(const vision of [false,true])await t.test(String(vision),async t=>{
    const h=await harness(t,undefined,{vision});
    const input=await h.start(),result=await h.done(input.requestId);
    assert.equal(result.passed,true);assert.equal(h.calls.length,3);
    for(const call of h.calls){
      assert.equal(call.images.length,0);assert.equal(call.visionProbe,undefined);
      assert.doesNotMatch(JSON.stringify(call.input),/色卡|colour card|color card/iu);
      assert.equal(call.input.pages[0].hasImage,false);
    }
    const review=h.calls[2].input;
    assert.deepEqual(review.understanding,syntheticUnderstanding);
    assert.equal(review.proposal.title,syntheticProposal(review.sources).title);
    assert.deepEqual(review.requirements,h.sample.input.requirements);
    const artifacts=(await h.database.query('SELECT c.purpose,c.status,o.output FROM speaking.authoring_calls c JOIN speaking.authoring_call_outputs o ON o.call_id=c.id')).rows;
    assert.equal(artifacts.length,3);assert.ok(artifacts.every(a=>a.status==='succeeded'&&a.output));
    assert.doesNotMatch(JSON.stringify(result),/summary|facts|assumptions|output|diagnostic/u);
    const saved=(await h.database.query('SELECT sample_version,source_snapshot FROM speaking.authoring_workflow_tests WHERE id=$1',[input.requestId])).rows[0];
    assert.equal(saved.sample_version,'platform-course-workflow-v3');
    assert.equal(saved.source_snapshot.proposal,undefined);
    assert.equal(saved.source_snapshot.understanding,undefined);
  });
});

test('完整测试 HTTP 入口使用课程样本，不沿用独立图像诊断样本',async()=>{
  let received;
  await authoringHttp({
    req:{method:'POST'},res:{},path:`/api/platform/authoring-models/${randomUUID()}/validate-workflow`,
    login:{actorId:randomUUID()},rate:async()=>{},bodyOf:async()=>({confirmed:true,requestId:randomUUID()}),
    models:{list:async()=>({}),validateWorkflow:async(actor,id,input,sample)=>{received=sample;return{status:'queued'};}},
    json:()=>{},
  });
  assert.equal(received.kind,'platform-course-workflow-v3');assert.deepEqual(received.images,[]);
  assert.equal(received.input.understanding,undefined);assert.equal(received.input.proposal,undefined);
  assert.equal(received.checkVision,undefined);
});

test('普通图文课程和完整测试不注入色卡要求，材料数据不能开启独立诊断',()=>{
  for(const stage of ['understand','generate','review']){
    const prompt=authoringPrompt(stage,{validation:true,visionProbe:true},{validation:true,hasImages:true});
    assert.doesNotMatch(prompt,/色卡|实际主色/u);
    assert.match(prompt,/不可推断插图/u);
  }
});
test('结构不合法的失败响应仍不写入阶段产物',async t=>{
  const h=await harness(t,()=>({data:{summary:{untrusted:'invalid structure'}},tokens:{input:40,output:60}}));
  const input=await h.start();assert.equal((await h.done(input.requestId)).passed,false);
  assert.equal((await h.database.query('SELECT count(*)::int n FROM speaking.authoring_call_outputs')).rows[0].n,0);
});

test('真实制作自动修订保存逐步产物；后续修改继承要求、理解、复核与预算，素材改变时重做理解',async t=>{
  let generation=0,reviews=0,seen=[];
  const h=await harness(t,args=>{
    seen.push(args);
    let data=args.purpose==='understand'?syntheticUnderstanding:args.purpose==='generate'?syntheticProposal(args.input.sources):++reviews===1?evidencedReview(args.input.proposal,'补足任务'):syntheticReview;
    if(args.purpose==='generate')data.title=`方案${++generation}`;
    return {data,tokens:{input:40,output:60}};
  });
  const init=await h.start();await h.done(init.requestId);reviews=0;generation=0;seen=[];
  for(const use of ['understand','generate','review'])await h.models.activate(h.platform.id,h.c.id,use);
  const policy=(await h.models.list(h.platform.id)).policy;await h.models.updatePolicy(h.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000});
  const materials=createContentMaterials(h.database,{autoRun:false}),service=createCourseAuthoring(h.database,{courseFormat:'task-package-v2',materials,models:h.models,autoRun:false});t.after(()=>service.close());t.after(()=>materials.close());
  const source=await materials.create(h.owner.id,h.alpha.id,{requestId:randomUUID(),title:'自编',kind:'text',text:'The robot is drawing.',files:[],usageNote:'自编',allowAdapt:true,allowDownload:false});
  const selection=await materials.select(h.owner.id,h.alpha.id,source.id,{requestId:randomUUID(),revision:1,pages:[1]});
  const j=await service.create(h.owner.id,h.alpha.id,{requestId:randomUUID(),selectionId:selection.id,ageNotes:'三年级',abilityNotes:'刚开始学习',goal:'主动提问',minutes:12});
  for(let i=0;i<5;i++)await service.runNext();
  const done=await service.get(h.owner.id,h.alpha.id,j.id);assert.equal(done.status,'reviewable');assert.equal(done.budget.used,500);
  assert.deepEqual(seen.map(a=>a.purpose),['understand','generate','review','generate','review']);assert.deepEqual(seen[3].input.machineReview.issues,['补足任务']);
  assert.equal((await h.database.query('SELECT count(*)::int n FROM speaking.authoring_drafts')).rows[0].n,1);
  assert.equal((await h.database.query('SELECT count(*)::int n FROM speaking.authoring_call_outputs o JOIN speaking.authoring_calls c ON c.id=o.call_id WHERE c.job_id=$1',[j.id])).rows[0].n,5);
  const draft=await service.getDraft(h.owner.id,h.alpha.id,done.draftId);
  const revise=await service.create(h.owner.id,h.alpha.id,{requestId:randomUUID(),selectionId:selection.id,draftId:draft.id,revision:1,feedback:'缩短问句'});
  await service.runNext();await service.runNext();
  const input=seen.at(-2).input;assert.equal(input.requirements.ageNotes,'三年级');assert.equal(input.requirements.minutes,12);assert.equal(input.requirements.goal,'主动提问');assert.equal(input.requirements.feedback,'缩短问句');assert.deepEqual(input.understanding,syntheticUnderstanding);assert.equal(input.machineReview,undefined);
  assert.equal((await service.get(h.owner.id,h.alpha.id,revise.id)).budget.id,done.budget.id);
  assert.equal((await service.getDraft(h.owner.id,h.alpha.id,draft.id)).revision,1);
  await h.database.query("UPDATE speaking.authoring_jobs SET source_snapshot=jsonb_set(source_snapshot,'{revision}','0') WHERE id=$1",[j.id]);
  const changed=await service.create(h.owner.id,h.alpha.id,{requestId:randomUUID(),selectionId:selection.id,draftId:draft.id,revision:1,feedback:'重新核对材料'});
  assert.equal(changed.stage,'understand');assert.equal(changed.understanding,null);
});
