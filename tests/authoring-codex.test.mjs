import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {writeFile,access} from 'node:fs/promises';
import {callCodexText} from '../server/authoring-codex.mjs';
import {callAuthoringModel} from '../server/authoring-provider.mjs';

function processStub({result='{"summary":"合成"}',code=0,usage={input_tokens:123,cached_input_tokens:100,output_tokens:24},observe=()=>{}}={}){
  return (exe,args,options)=>{
    observe(exe,args,options);
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();
    child.stdin.on('finish',async()=>{
      await writeFile(args[args.indexOf('--output-last-message')+1],result);
      child.stdout.write(JSON.stringify({type:'turn.completed',usage})+'\n');child.emit('close',code);
    });return child;
  };
}
test('Codex 适配器隔离目录、屏蔽服务密钥、回收临时文件并记录真实用量',async()=>{
  let dir,argsSeen;
  const before=process.env.SPEAKING_TEXT_API_KEY;process.env.SPEAKING_TEXT_API_KEY='test-secret-never-forward';
  try{
    const r=await callCodexText({model:'default',system:'只返回 JSON',input:{text:'合成'},images:[{sourceId:'page-1',bytes:Buffer.from('image')}],spawnImpl:processStub({observe:(exe,args,options)=>{dir=options.cwd;argsSeen=args;assert.equal(options.env.SPEAKING_TEXT_API_KEY,undefined);assert.equal(options.windowsHide,true);}})});
    assert.deepEqual(r,{data:{summary:'合成'},tokens:{input:123,output:24}});assert.equal(argsSeen.includes('--model'),false);assert.ok(argsSeen.includes('--ignore-user-config'));assert.ok(argsSeen.includes('read-only'));assert.ok(argsSeen.includes('--image'));await assert.rejects(access(dir));
  }finally{if(before===undefined)delete process.env.SPEAKING_TEXT_API_KEY;else process.env.SPEAKING_TEXT_API_KEY=before;}
});
test('Codex 缺失用量保留未知，非法输出和失败调用不降级到网关',async()=>{
  const r=await callCodexText({model:'test-model',system:'JSON',input:{},spawnImpl:processStub({usage:{}})});assert.deepEqual(r.tokens,{input:null,output:null});
  await assert.rejects(callCodexText({model:'default',system:'JSON',input:{},spawnImpl:processStub({result:'not-json'})}),e=>e.code==='AUTHORING_OUTPUT_INVALID'&&e.tokens.input===123);
  await assert.rejects(callCodexText({model:'default',system:'JSON',input:{},spawnImpl:processStub({code:1})}),{code:'AUTHORING_OUTCOME_UNKNOWN'});
});
test('文字调用按接入方式分发并保留原提示词与视觉限制',async()=>{
  let count=0;
  const invoke=async args=>{count++;assert.equal(args.model,'default');assert.equal(args.timeoutMs,1200000);assert.match(args.system,/课程制作助手/);return {data:{summary:'合成'},tokens:{input:3,output:4}};};
  const connection={protocol:'codex',capability:'text',model:'default',vision:false,timeout_seconds:1200};
  await callAuthoringModel({connection,purpose:'understand',input:{},codexInvoke:invoke,fetchImpl:()=>{throw Error('must not use gateway');}});assert.equal(count,1);
  await assert.rejects(callAuthoringModel({connection,purpose:'understand',input:{},images:[{bytes:Buffer.from('image')}],codexInvoke:invoke}),{code:'AUTHORING_VISION_REQUIRED'});
  await assert.rejects(callAuthoringModel({connection:{...connection,capability:'image'},purpose:'understand',input:{},codexInvoke:invoke}),{code:'AUTHORING_CAPABILITY'});assert.equal(count,1);
});
