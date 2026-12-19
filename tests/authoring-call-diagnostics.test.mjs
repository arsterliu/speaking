import test from 'node:test';
import assert from 'node:assert/strict';

import {callAuthoringModel} from '../server/authoring-provider.mjs';
import {authoringPrompt} from '../server/authoring-provider.mjs';
import {callDiagnostic} from '../server/authoring-call-diagnostics.mjs';
import {validateReview} from '../server/authoring-contract.mjs';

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

test('新版复核按意见序号和固定字段定位，诊断不保存模型内容或任意路径',()=>{
  const item={category:'goal',severity:'blocking',path:'objectives.0',quote:'private source',problem:'问题',impact:'影响',suggestion:'建议'};
  const valid={summary:'复核',findings:[item]};
  assert.deepEqual(validateReview(valid),valid);
  for(const [input,field] of [
    [{...valid,ready:false},'review'],[{...valid,summary:''},'review.summary'],
    [{...valid,findings:{}},'review.findings'],[{...valid,findings:[null]},'review.findings.0'],
    ...Object.keys(item).map(k=>[{...valid,findings:[item,{...item,[k]:''}]},'review.findings.1.'+k])
  ])assert.throws(()=>validateReview(input),error=>{
    const d=callDiagnostic(error);
    assert.equal(d.field,field);
    assert.doesNotMatch(JSON.stringify(d),/private source/);
    return true;
  });
  for(const validationPath of ['review.findings.15.path','review.findings.1.private','review.findings.1.quote.secret'])
    assert.equal(callDiagnostic({code:'AUTHORING_INVALID',validationPath}).field,undefined);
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
