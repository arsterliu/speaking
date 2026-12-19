import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setImmediate as tick} from 'node:timers/promises';
import {createRealtimeCapture,supportsRealtimeCapture} from '../public/realtime-capture.js';
import {pcmFromWave} from '../server/pronunciation-assessment.mjs';

// Exercise the actual processor with deterministic audio quanta. Only the DOM,
// Web Audio graph, permissions and the HTTP transport are simulated.
let Processor;
runInNewContext(readFileSync(new URL('../public/realtime-worklet.js',import.meta.url),'utf8'),{
  AudioWorkletProcessor:class{port={};}, ArrayBuffer,
  registerProcessor(name,ctor){assert.equal(name,'speaking-pcm16');Processor=ctor;}
});
function stream(){
  const track=Object.assign(new EventTarget(),{readyState:'live',stop(){this.readyState='ended';}});
  return {track,getTracks:()=>[track]};
}
function fixture(t,{request,validate,onFinal,getUserMedia}={}) {
  const calls=[],errors=[],partials=[],states=[],finals=[],tracks=[],nodes=[],contexts=[];
  let sent=0;
  class Context {
    constructor({sampleRate}){
      this.sampleRate=sampleRate;this.state='running';contexts.push(this);
      this.audioWorklet={addModule:async url=>assert.match(url.pathname,/realtime-worklet\.js$/)};
    }
    async resume(){}
    async close(){this.state='closed';}
    createMediaStreamSource(){return {connect(){},disconnect(){}};}
  }
  class Node {
    constructor(context,name,options){
      assert.equal(context.sampleRate,16000);assert.equal(name,'speaking-pcm16');assert.equal(options.channelCount,1);
      nodes.push(this);
      const worklet=this.worklet=new Processor();
      this.port={postMessage:data=>queueMicrotask(()=>worklet.port.onmessage({data})),close(){}};
      worklet.port.postMessage=(data,transfer=[])=>{
        const packet=structuredClone(data,{transfer});
        queueMicrotask(()=>this.port.onmessage?.({data:packet}));
      };
    }
    connect(){}
    disconnect(){}
  }
  const globals={
    isSecureContext:true,AudioContext:Context,AudioWorkletNode:Node,
    window:new EventTarget(),document:Object.assign(new EventTarget(),{hidden:false}),
    navigator:{mediaDevices:{getUserMedia:async()=>{
      const device=getUserMedia?await getUserMedia():stream();
      tracks.push(device.track);return device;
    }}}
  };
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
  }
  const capture=createRealtimeCapture({id:'sample',validate,
    request:async(path,options)=>{
      calls.push({path,...options});
      if(request)return request(options.body);
      return options.body.action==='finish'?{text:'Hello there!'}:{partial:'Hello'};
    },
    onPartial:text=>partials.push(text),onError:text=>errors.push(text),onState:s=>states.push(s),
    onSending:()=>sent++,onFinal:async data=>{finals.push(data);await onFinal?.(data);}
  });
  const push=values=>nodes.at(-1).worklet.process([[Float32Array.from(values)]]);
  const packet=()=>push(new Float32Array(3200).fill(0.5));
  const actions=()=>calls.map(c=>c.body.action);
  return {capture,calls,errors,partials,states,finals,tracks,nodes,contexts,push,packet,actions,get sent(){return sent;}};
}

test('按 200 毫秒传 PCM16LE，裁剪溢出，保留尾包，回放 WAV 逐字节匹配上传内容',async t=>{
  const f=fixture(t);
  assert.equal(supportsRealtimeCapture(),true);
  assert.equal(await f.capture.start(7),true);
  assert.equal(await f.capture.start(8),false);
  for(let i=0;i<24;i++)f.push(new Float32Array(128));
  await tick();assert.equal(f.calls.length,0);
  f.push(new Float32Array(128));await tick();assert.equal(f.calls.length,1);
  f.push([-2,-0.5,0,0.5,2]);
  f.capture.finish();f.capture.finish();
  assert.equal(f.sent,1);assert.equal(f.tracks[0].readyState,'ended');
  await tick();
  assert.deepEqual(f.actions(),['append','append','finish']);
  assert.deepEqual(f.states,['preparing','requesting','preparing','recording','stopping','idle']);
  assert.deepEqual(f.errors,[]);assert.deepEqual(f.partials,['Hello']);
  assert.equal(f.finals.length,1);assert.equal(f.finals[0].text,'Hello there!');
  const {requestId,revision,audio,isCurrent}=f.finals[0];
  assert.equal(revision,7);assert.equal(isCurrent(),false);
  assert.equal(f.calls[0].path,'sessions/sample/realtime');
  assert.ok(f.calls.every(c=>c.method==='POST'&&c.body.requestId===requestId&&c.body.revision===7));
  assert.deepEqual(f.calls.map(c=>c.body.sequence),[0,1,2]);
  assert.ok(f.calls.slice(0,2).every(c=>c.body.consent==='realtime-v1'));
  assert.deepEqual(f.calls[2].body,{requestId,revision:7,action:'finish',sequence:2});
  const [first,last]=f.calls.slice(0,2).map(c=>Buffer.from(c.body.pcm,'base64'));
  assert.equal(first.length,6400);
  assert.equal(last.toString('hex'),'008000c000000040ff7f');
  assert.equal(audio.mimeType,'audio/wav');
  assert.deepEqual(pcmFromWave(Buffer.from(audio.base64,'base64')),Buffer.concat([first,last]));
  assert.equal(f.contexts[0].state,'closed');
  assert.equal(f.capture.ready,false);
});

test('前包等待网络时不并发，恢复后合并积压，每包不超过一秒且不丢尾音',async t=>{
  const first=Promise.withResolvers();
  const f=fixture(t,{request:body=>body.sequence===0?first.promise:body.action==='finish'?{text:'Okay.'}:{partial:null}});
  await f.capture.start(1);f.packet();await tick();
  for(let i=0;i<7;i++)f.packet();
  f.push([1]);f.capture.finish();await tick();
  assert.deepEqual(f.actions(),['append']);
  first.resolve({partial:'Okay'});await tick();
  assert.deepEqual(f.actions(),['append','append','append','finish']);
  assert.deepEqual(f.calls.slice(0,3).map(c=>Buffer.from(c.body.pcm,'base64').length),[6400,32000,12802]);
  assert.equal(f.finals.length,1);
});

test('后台时钟延迟也不能超过三十秒，自动截止只计一次发送',async t=>{
  const f=fixture(t);await f.capture.start(1);
  for(let i=0;i<153;i++)f.packet();
  await tick();
  assert.equal(f.capture.state,'idle');assert.equal(f.sent,1);
  assert.equal(f.finals.length,1);
  assert.equal(pcmFromWave(Buffer.from(f.finals[0].audio.base64,'base64')).length,960000);
  assert.ok(f.calls.filter(c=>c.body.action==='append').every(c=>Buffer.from(c.body.pcm,'base64').length<=32000));
});

test('取消、离开页面、隐藏、离线和设备中断都会丢弃草稿并通知一次，迟到响应不影响新录音',async t=>{
  const blocked=Promise.withResolvers();
  const f=fixture(t,{request:body=>body.action==='append'?blocked.promise:{}});
  for (const interrupt of [
    ()=>f.capture.cancel(),()=>f.capture.releaseDevice(),()=>window.dispatchEvent(new Event('pagehide')),
    ()=>{document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));document.hidden=false;},
    ()=>window.dispatchEvent(new Event('offline')),()=>f.tracks.at(-1).dispatchEvent(new Event('ended')),
    ()=>f.nodes.at(-1).onprocessorerror()
  ]){
    await f.capture.start(1);f.packet();await tick();interrupt();f.capture.cancel();
    assert.equal(f.capture.state,'idle');assert.equal(f.tracks.at(-1).readyState,'ended');
    const [sent,cancel]=f.calls.slice(-2);
    assert.equal(sent.signal.aborted,true);assert.equal(cancel.signal.aborted,false);
    assert.deepEqual(cancel.body,{action:'cancel',requestId:sent.body.requestId,revision:1});
    assert.equal(f.partials.at(-1),'');
  }
  await f.capture.start(2);
  blocked.resolve({partial:'late'});await tick();
  assert.equal(f.capture.state,'recording');assert.equal(f.tracks.at(-1).readyState,'live');
  assert.equal(f.finals.length,0);assert.ok(!f.partials.includes('late'));
  f.capture.cancel();
});

test('连接失败不重传，少于 200 毫秒的录音也在结束时处理，拒绝显示原始报错',async t=>{
  const f=fixture(t,{request:body=>{if(body.action==='append')throw Error('SECRET');}});
  await f.capture.start(2);f.push([-1,1]);f.capture.finish();await tick();
  assert.deepEqual(f.actions(),['append','cancel']);assert.deepEqual(f.finals,[]);
  assert.match(f.errors[0],/已上传.*可能.*处理.*不计入练习.*关闭实时模式/);
  assert.doesNotMatch(f.errors[0],/SECRET/);
  assert.equal(f.capture.state,'idle');
});

test('无输入不发起识别，最终文本为空时不拿临时文本替代，不触发提交',async t=>{
  const f=fixture(t,{request:body=>body.action==='append'?{partial:'Hello'}:{text:' '}});
  await f.capture.start(1);f.capture.finish();await tick();
  assert.equal(f.calls.length,0);
  await f.capture.start(1);f.packet();await tick();f.capture.finish();await tick();
  assert.deepEqual(f.actions(),['append','finish','cancel']);
  assert.deepEqual(f.partials.slice(-2),['Hello','']);
  assert.equal(f.finals.length,0);
});

test('等待最终文本时取消并重录，原请求的迟到文本不得用于新录音',async t=>{
  const later=Promise.withResolvers();
  const f=fixture(t,{request:body=>body.action==='finish'?later.promise:{partial:null}});
  await f.capture.start(1);f.packet();f.capture.finish();await tick();
  assert.equal(f.capture.state,'stopping');
  f.capture.cancel();await f.capture.start(1);f.packet();await tick();
  assert.deepEqual(f.actions(),['append','finish','cancel','append']);
  assert.notEqual(f.calls.at(-1).body.requestId,f.calls[0].body.requestId);
  later.resolve({text:'Late!'});await tick();
  assert.equal(f.finals.length,0);assert.equal(f.capture.state,'recording');
  f.capture.cancel();
});

test('浏览器不支持或没有权限时不发音频，取消后的迟到授权马上释放',async t=>{
  const permit=Promise.withResolvers(),device=stream();
  let attempts=0;
  const f=fixture(t,{getUserMedia:()=>{
    if(++attempts===1)throw new DOMException('Denied','NotAllowedError');
    return permit.promise;
  }});
  globalThis.isSecureContext=false;
  assert.equal(supportsRealtimeCapture(),false);
  assert.equal(await f.capture.start(1),false);assert.equal(attempts,0);
  globalThis.isSecureContext=true;
  assert.equal(await f.capture.start(1),false);assert.match(f.errors.at(-1),/麦克风未获允许/);
  const start=f.capture.start(1);await tick();
  f.capture.cancel();permit.resolve(device);assert.equal(await start,false);
  assert.equal(device.track.readyState,'ended');assert.equal(f.calls.length,0);
});

test('麦克风获准后再次检查授权，失败不采集；回放交接期间释放设备不作废提交',async t=>{
  const gate=Promise.withResolvers();
  let checks=0;
  const f=fixture(t,{validate:async()=>{if(++checks===2)throw {status:403};},onFinal:()=>gate.promise});
  assert.equal(await f.capture.start(1),false);
  assert.equal(f.tracks[0].readyState,'ended');assert.equal(f.nodes.length,0);
  assert.equal(f.calls.length,0);
  await f.capture.start(2);f.packet();f.capture.finish();await tick();
  assert.equal(f.capture.state,'stopping');
  const priorErrors=[...f.errors];
  window.dispatchEvent(new Event('offline'));
  assert.deepEqual(f.errors,priorErrors);
  assert.equal(f.capture.state,'stopping');
  f.capture.releaseDevice();
  assert.equal(f.finals[0].isCurrent(),true);
  gate.resolve();await tick();assert.equal(f.capture.state,'idle');
  assert.deepEqual(f.actions(),['append','finish']);
});
