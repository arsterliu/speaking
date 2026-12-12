import test from 'node:test';
import assert from 'node:assert/strict';
import {callAuthoringModel} from '../server/authoring-provider.mjs';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import sharp from 'sharp';
const sampleInput=async()=>({input:{proposal:syntheticProposal()},images:[{sourceId:'page-1',bytes:await sharp({create:{width:8,height:8,channels:3,background:'#cccccc'}}).png().toBuffer()}]});
import {callDiagnostic} from '../server/authoring-call-diagnostics.mjs';

const connection={protocol:'openai-compatible',base_url:'https://api.deepseek.com',model:'deepseek-flash',vision:true};

test('DeepSeek 的课程生成与样本测试给完整 JSON 留出输出空间，不受默认思考模式挤占',async()=>{
  const sample=await sampleInput(),proposal=structuredClone(sample.input.proposal);
  proposal.assumptions.push('图中独立色卡的主色为红色。');
  for(const validation of [false,true]){
    let calls=0,request;
    const result=await callAuthoringModel({connection,key:'synthetic-key',purpose:'generate',input:sample.input,images:sample.images,validation,
      fetchImpl:async(url,options)=>{
        calls++;request=JSON.parse(options.body);
        // Reproduce the recorded failure if the old request limits return.
        const complete=request.max_tokens>=32768&&request.thinking?.type==='disabled'&&request.response_format?.type==='json_object';
        return Response.json({choices:[{message:{content:complete?JSON.stringify(proposal):'{"schemaVersion":'},finish_reason:complete?'stop':'length'}],usage:{prompt_tokens:2754,completion_tokens:complete?9000:8192}});
      }});
    assert.equal(calls,1);assert.equal(request.max_tokens,32768);assert.match(request.messages[0].content,/JSON/u);
    assert.ok(request.messages[1].content.some(p=>p.type==='image_url'));
    assert.deepEqual(result.data,proposal);assert.deepEqual(result.tokens,{input:2754,output:9000});
  }
});

test('DeepSeek 材料理解与复核使用相同 JSON 策略，正式制作与测试都不会沿用 4000 的截断请求',async()=>{
  const sample=await sampleInput();
  for(const purpose of ['understand','review'])for(const validation of [false,true]){
    const data=purpose==='review'?{ready:true,issues:[],summary:'色卡是红色；已核对给定方案。'}:{summary:'色卡是红色，机器人绘画为给定事实。',facts:[{text:'The robot is drawing.',sourceId:'page-1',certainty:'explicit'}],questions:[],assumptions:[]};
    let calls=0;
    const result=await callAuthoringModel({connection,key:'synthetic-key',purpose,input:sample.input,images:sample.images,validation,fetchImpl:async(url,options)=>{
      calls++;const request=JSON.parse(options.body),complete=request.max_tokens>=8192&&request.thinking?.type==='disabled'&&request.response_format?.type==='json_object';
      return Response.json({choices:[{message:{content:complete?JSON.stringify(data):'{"summary":'},finish_reason:complete?'stop':'length'}],usage:{prompt_tokens:1462,completion_tokens:complete?350:4000}});
    }});
    assert.equal(calls,1);assert.deepEqual(result.data,data);assert.deepEqual(result.tokens,{input:1462,output:350});
  }
});

test('课程输出仍被截断时拒绝结果、保留全部用量，不能自动重试或转成通过',async()=>{
  let calls=0;
  await assert.rejects(callAuthoringModel({connection,key:'synthetic-key',purpose:'generate',input:{},fetchImpl:async()=>{
    calls++;return Response.json({choices:[{message:{content:'{}'},finish_reason:'length'}],usage:{prompt_tokens:2754,completion_tokens:32768}});
  }}),error=>{assert.equal(callDiagnostic(error).kind,'truncated');assert.deepEqual(error.tokens,{input:2754,output:32768});return true;});
  assert.equal(calls,1);
});

test('DeepSeek JSON 策略覆盖所有制作环节与拆课，不泄漏到其他供应商或协议',async()=>{
  for(const [base_url,protocol,model,purpose,special,workflow]of [
    ['https://api.deepseek.com/v1','openai-compatible','deepseek-flash','generate',true],
    ['https://api.deepseek.com','openai-compatible','deepseek-v4-pro','generate',true],
    ['https://example.invalid','openai-compatible','deepseek-flash','generate',false],
    ['https://api.deepseek.com.example.invalid','openai-compatible','deepseek-flash','generate',false],
    ['https://api.deepseek.com/anthropic','anthropic','deepseek-flash','generate',false],
    ['https://api.deepseek.com','openai-compatible','synthetic-model','generate',false],
    ['https://api.deepseek.com','openai-compatible','deepseek-flash','understand',true],
    ['https://api.deepseek.com','openai-compatible','deepseek-flash','review',true],
    ['https://api.deepseek.com','openai-compatible','deepseek-flash','understand',true,'batch-scan'],
    ['https://api.deepseek.com','openai-compatible','deepseek-flash','understand',true,'batch-plan'],
    ['https://example.invalid','openai-compatible','deepseek-flash','understand',false,'batch-plan'],
  ]){
    let request;
    await callAuthoringModel({connection:{base_url,protocol,model},key:'synthetic-key',purpose,input:workflow?{workflow}:{},fetchImpl:async(url,options)=>{
      request=JSON.parse(options.body);
      return Response.json(protocol==='anthropic'?{content:[{type:'text',text:'{}'}],stop_reason:'end_turn'}:{choices:[{message:{content:'{}'},finish_reason:'stop'}]});
    }});
      const body=request,large=purpose==='generate'||workflow==='batch-plan';assert.equal(body.max_tokens,special?(large?32768:8192):large?8192:4000);
      if(special){assert.deepEqual(body.thinking,{type:'disabled'});assert.deepEqual(body.response_format,{type:'json_object'});}
      else{assert.equal(body.thinking,undefined);assert.equal(body.response_format,undefined);}
  }
});
