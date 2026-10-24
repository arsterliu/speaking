import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {createAuthoringModels} from '../server/authoring-models.mjs';
import {authoringValidationSample} from '../server/authoring-http.mjs';
import {callAuthoringModel} from '../server/authoring-provider.mjs';
import {authoringPrompt} from '../server/authoring-provider.mjs';
import {callDiagnostic} from '../server/authoring-call-diagnostics.mjs';
import sharp from 'sharp';
import {validateProposal,validateUnderstanding,validateReview} from '../server/authoring-contract.mjs';

test('复核格式失败定位固定字段，不把原文写入诊断；提示明确全部格式和一致性约束',()=>{
  const valid={ready:false,issues:['待修订。'],summary:'完整结论。'};
  for(const [data,path]of [
    [{...valid,extra:'private source'},'review'],
    [{...valid,ready:'false'},'review.ready'],
    [{...valid,issues:[{text:'private source'}]},'review.issues'],
    [{...valid,issues:Array(16).fill('问题')},'review.issues'],
    [{...valid,issues:['x'.repeat(501)]},'review.issues'],
    [{...valid,summary:'x'.repeat(2001)},'review.summary'],
    [{...valid,ready:true},'review.consistency'],
  ]){
    assert.throws(()=>validateReview(data),error=>{const d=callDiagnostic(error);assert.equal(d.kind,'schema');assert.equal(d.field,path);assert.doesNotMatch(JSON.stringify(d),/private source/);return true;});
  }
  assert.deepEqual(validateReview(valid),valid);assert.doesNotThrow(()=>validateReview({ready:true,issues:[],summary:'通过。'}));
  const prompt=authoringPrompt('review');assert.match(prompt,/最多15条/u);assert.match(prompt,/500/u);assert.match(prompt,/2000/u);assert.match(prompt,/findings.*空数组/u);assert.match(prompt,/summary.*findings/u);assert.match(prompt,/不要输出ready、issues/u);assert.match(prompt,/本次proposal真实原文/u);
});

test('平台复核样本具备材料理解、完整目标和正常/负向/求助样例，不提供色卡颜色答案',async()=>{
  for(const vision of [false,true]){
    const sample=await authoringValidationSample(vision),{input}=sample;
    assert.ok(input.understanding);assert.doesNotThrow(()=>validateUnderstanding(input.understanding,input.sources));
    assert.doesNotThrow(()=>validateProposal(input.proposal,input.sources,{generated:true}));
    const goals=input.proposal.activities.flatMap(a=>a.package.tasks.flatMap(t=>t.goals));
    for(const goal of goals)assert.ok(input.proposal.objectives.includes(goal.labelZh));
    for(const kind of ['normal','negative','help'])assert.ok(input.proposal.samples.some(s=>s.kind===kind));
    for(const fact of input.proposal.activities[0].package.facts){
      assert.ok(input.understanding.facts.some(f=>f.text===fact.textEn&&f.certainty===fact.certainty));
      assert.ok(input.pages[0].text.includes(fact.textEn));
    }
    assert.doesNotMatch(JSON.stringify(input),/\bred\b|红/iu);
    assert.throws(()=>sample.validator('review')({ready:false,issues:['需要修改。'],summary:'存在内容问题。'}),e=>e.code==='AUTHORING_VALIDATION_REVIEW');
  }
});

test('自编样本的已校验复核问题只写后台审计，脱敏并幂等保留，不自动通过或重试',async t=>{
  const f=await accountFixture(t),sample=await authoringValidationSample(false),secret='synthetic-review-secret-key';let calls=0,invalid=false;
  const models=createAuthoringModels(f.database,{secret:f.secret,env:{},invoke:async()=>{
    calls++;return{data:{ready:invalid?'invalid':false,issues:['缺少负向和求助样例。',`不应保留 ${secret}。`],summary:'本段模型结论不应整体保存。'},tokens:{input:20,output:30}};
  }});
  const c=await models.save(f.platform.id,{name:'复核诊断合成服务',protocol:'openai-compatible',baseURL:'https://example.invalid',model:'synthetic',vision:false,apiKey:secret}),request={confirmed:true,requestId:randomUUID()};
  const result=await models.validate(f.platform.id,c.id,'review',request,sample,sample.validator('review'));
  assert.equal(result.passed,false);assert.equal(result.diagnostic.kind,'review');assert.equal(calls,1);
  assert.deepEqual(await models.validate(f.platform.id,c.id,'review',request,sample,sample.validator('review')),result);assert.equal(calls,1);
  const report=(await f.database.query("SELECT details FROM speaking.audit_events WHERE action='authoring.sample_review_failed' AND target_id=$1",[request.requestId])).rows;
  assert.equal(report.length,1);assert.equal(report[0].details.issues[0],'缺少负向和求助样例。');
  assert.doesNotMatch(JSON.stringify(report),new RegExp(`${secret}|本段模型结论`));assert.doesNotMatch(JSON.stringify(result),/缺少负向/u);
  await assert.rejects(models.activate(f.platform.id,c.id,'review'),e=>e.code==='AUTHORING_VALIDATION_REQUIRED');
  await assert.rejects(models.usage(f.owner.id),e=>e.code==='AUTHORING_FORBIDDEN');
  invalid=true;await models.validate(f.platform.id,c.id,'review',{confirmed:true,requestId:randomUUID()},sample,sample.validator('review'));assert.equal(calls,2);
  assert.equal((await f.database.query("SELECT count(*)::int n FROM speaking.audit_events WHERE action='authoring.sample_review_failed'")).rows[0].n,1);
});

test('图像样本检查要求来自可信测试上下文，进入两种协议的系统提示，不泄露答案也不影响普通制作',async()=>{
  const sample=await authoringValidationSample(true);assert.equal(sample.input.validationInstruction,undefined);
  const pixel=await sharp(sample.images[0].bytes).raw().toBuffer();assert.deepEqual([...pixel.subarray(0,3)],[255,0,0]);
  for(const protocol of ['openai-compatible','anthropic'])for(const purpose of ['understand','generate','review']){
    let system;
    await callAuthoringModel({connection:{protocol,base_url:'https://example.invalid',model:'synthetic',vision:true},key:'synthetic-test-key',purpose,input:sample.input,images:sample.images,visionProbe:true,fetchImpl:async(url,options)=>{
      const body=JSON.parse(options.body);system=protocol==='anthropic'?body.system:body.messages[0].content;
      assert.match(system,/必须描述色卡实际主色/);assert.match(system,purpose==='generate'?/写入assumptions/:/写入summary/);assert.doesNotMatch(system,/红色|\bred\b/iu);
      const data={summary:'红色色卡',facts:[],questions:[],assumptions:[]};return Response.json(protocol==='anthropic'?{content:[{type:'text',text:JSON.stringify(data)}],usage:{input_tokens:10,output_tokens:20}}:{choices:[{message:{content:JSON.stringify(data)},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20}});
    }});
    assert.doesNotMatch(authoringPrompt(purpose,{...sample.input,validation:true}),/必须描述色卡实际主色/);
  }
  const base={summary:'材料说明',facts:[],questions:['图片是否为红色？'],assumptions:[]};
  assert.throws(()=>sample.validator('understand')(base),e=>e.code==='AUTHORING_VALIDATION_VISION');
  assert.doesNotThrow(()=>sample.validator('understand')({...base,summary:'色卡是红色'}));
});

test('供应商错误区分 HTTP、网络、截断、空文本与 JSON，保留用量且不重试、不泄露响应',async()=>{
  for(const item of [{http:401,kind:'auth'},{http:404,kind:'missing'},{http:429,kind:'limit'},{http:503,kind:'http'},{raw:'',kind:'empty'},{raw:'sensitive model content',kind:'json'},{raw:'{}',finish:'length',kind:'truncated'},{network:true,kind:'network'}]){
    let calls=0,error;
    try{await callAuthoringModel({connection:{protocol:'openai-compatible',base_url:'https://example.invalid',model:'synthetic'},key:'sensitive-key',purpose:'understand',input:{},fetchImpl:async()=>{
      calls++;if(item.network)throw new Error('sensitive-key and private source');
      if(item.http)return new Response('sensitive-key private error body',{status:item.http});
      return Response.json({choices:[{message:{content:item.raw},finish_reason:item.finish??'stop'}],usage:{prompt_tokens:1387,completion_tokens:3027}});
    }});}catch(e){error=e;}
    assert.ok(error);assert.equal(calls,1);const diagnostic=callDiagnostic(error);assert.equal(diagnostic.kind,item.kind);assert.doesNotMatch(JSON.stringify(diagnostic),/sensitive|private/);
    if(item.http)assert.equal(diagnostic.httpStatus,item.http);else if(!item.network)assert.deepEqual(error.tokens,{input:1387,output:3027});
  }
});

test('样本失败诊断持久化、幂等回放、使用量与权限边界；不保存模型内容或异常原文',async t=>{
  const f=await accountFixture(t);let mode='vision',calls=0;
  const models=createAuthoringModels(f.database,{secret:f.secret,env:{},invoke:async args=>{
    assert.equal(args.validation,true);
    calls++;if(mode==='transport')throw Object.assign(new Error('sensitive-key and private material'),{code:'AUTHORING_OUTCOME_UNKNOWN',providerHttpStatus:401});
    return{data:{summary:mode==='questions-pass'?'红色色卡':'平台样本',facts:mode==='source'?[{text:'private fact',sourceId:'unselected-secret-source',certainty:'explicit'}]:[],questions:mode==='questions-pass'?['private question']:[],assumptions:[]},tokens:{input:1387,output:3027}};
  }});
  const c=await models.save(f.platform.id,{name:'诊断合成模型',protocol:'openai-compatible',baseURL:'https://example.invalid',model:'synthetic',vision:true,apiKey:'sensitive-key'}),sample=await authoringValidationSample(true);
  for(const [value,expected] of [['vision','vision'],['source','source'],['transport','auth']]){
    mode=value;const request={confirmed:true,requestId:randomUUID()},before=calls,result=await models.validate(f.platform.id,c.id,'understand',request,sample,sample.validator('understand'));
    assert.equal(result.passed,false);assert.equal(result.diagnostic.kind,expected);assert.deepEqual(await models.validate(f.platform.id,c.id,'understand',request,sample,sample.validator('understand')),result);assert.equal(calls,before+1);
    const row=(await models.usage(f.platform.id)).find(x=>x.id===request.requestId);assert.deepEqual(row.diagnostic,result.diagnostic);assert.equal(row.connection_name,c.name);assert.equal(row.model_name,'synthetic');assert.equal(Number(row.token_total),value==='transport'?0:4414);if(value==='transport')assert.equal(row.token_total,null);
    if(value==='source')assert.equal(row.diagnostic.field,'facts.source');
  }
  mode='questions-pass';const questionRequest={confirmed:true,requestId:randomUUID()},questionResult=await models.validate(f.platform.id,c.id,'understand',questionRequest,sample,sample.validator('understand'));
  assert.equal(questionResult.passed,true);assert.equal(questionResult.warnings.length,1);assert.deepEqual(await models.validate(f.platform.id,c.id,'understand',questionRequest,sample,sample.validator('understand')),questionResult);
  assert.equal((await models.usage(f.platform.id)).find(x=>x.id===questionRequest.requestId).warnings.length,1);
  await assert.rejects(models.usage(f.owner.id),e=>e.code==='AUTHORING_FORBIDDEN');
  const saved=(await f.database.query("SELECT details FROM speaking.audit_events WHERE action='authoring.call_failed'")).rows;assert.equal(saved.length,3);assert.doesNotMatch(JSON.stringify(saved),/sensitive-key|private|unselected-secret-source/);
  const restarted=createAuthoringModels(f.database,{secret:f.secret,env:{}});assert.equal((await restarted.usage(f.platform.id)).filter(x=>x.diagnostic).length,3);
});
