import test from 'node:test';
import assert from 'node:assert/strict';
import {createRealtimeAsr} from '../server/realtime-asr.mjs';

const prefix='conversation.item.input_audio_transcription.';
const key='test-only-private';

function setup(t,options={}) {
  const sent=[],failures=[],drafts=[],controller=new AbortController();
  let socket;
  class Socket {
    constructor() {socket=this; this.readyState=0;this.bufferedAmount=0;this.closed=0;}
    open() {this.readyState=1;this.onopen();}
    send(value) {sent.push(JSON.parse(value));}
    close() {this.closed++; this.readyState=3;this.onclose();}
    receive(type,fields={}) {this.onmessage({data:JSON.stringify({type,...fields})});}
  }
  const stream=createRealtimeAsr({key,signal:controller.signal,WebSocketClass:Socket,
    onPartial:text=>drafts.push(text),onFailure:error=>failures.push(error),...options});
  t.after(()=>stream.close());
  return {socket,stream,sent,failures,drafts,controller};
}

test('握手未完成时录音已经结束，保留分片顺序且只提交一次，完整结果才能结束',async t=>{
  const {socket,stream,sent,drafts,failures}=setup(t);
  let appended=false,settled=false;
  const first=Buffer.from([1,2]);
  const a=stream.append(first).then(()=>{appended=true;});
  first.fill(0);
  const b=stream.append(Buffer.from([3,4]));
  const final=stream.finish();
  assert.equal(stream.finish(),final);
  final.then(()=>{settled=true;});
  socket.open();
  await Promise.resolve();
  assert.equal(appended,false);
  assert.deepEqual(sent.map(e=>e.type),['session.update']);
  socket.receive('session.updated');
  await Promise.all([a,b]);
  assert.equal(appended,true);
  assert.deepEqual(sent.map(e=>e.type),['session.update','input_audio_buffer.append',
    'input_audio_buffer.append','input_audio_buffer.commit','session.finish']);
  assert.deepEqual(sent.slice(1,3).map(e=>e.audio),['AQI=','AwQ=']);
  socket.receive(prefix+'text',{text:'Thank ',stash:'you'});
  socket.receive(prefix+'text',{text:' ',stash:''});
  socket.receive(prefix+'text',{stash:'Thanks.'});
  socket.receive(prefix+'completed',{transcript:' Thank you! '});
  socket.receive(prefix+'text',{stash:'Stale'});
  assert.deepEqual(drafts,['Thank you','Thanks.']);
  await Promise.resolve();
  assert.equal(settled,false);
  socket.receive('session.finished');
  assert.equal(await final,'Thank you!');
  assert.equal(await stream.finish(),'Thank you!');
  assert.equal(sent.length,5);
  assert.deepEqual(failures,[]);
  assert.equal(socket.closed,1);
});

test('用户在连接时取消，待发音频全部作废，迟到事件不改变结果',async t=>{
  const {stream,socket,sent,failures,drafts}=setup(t);
  const a=stream.append(Buffer.alloc(800)),b=stream.finish();
  stream.close();
  stream.close();
  socket.open();
  socket.receive('session.updated');
  socket.receive(prefix+'text',{text:'Ignored'});
  socket.receive(prefix+'completed',{transcript:'Ignored'});
  await Promise.all([a,b,stream.append(Buffer.alloc(2))].map(p=>assert.rejects(p,{code:'ASR_ABORTED'})));
  assert.deepEqual(sent,[]);
  assert.deepEqual(failures,[]);
  assert.deepEqual(drafts,[]);
  assert.equal(socket.closed,1);
});

test('等定稿时授权中止、服务异常或非正常关流均失败，不采用半句或原始错误信息',async t=>{
  for(const [code,interrupt] of [
    ['ASR_ABORTED',({controller})=>controller.abort(new Error(key))],
    ['ASR_PROVIDER',({socket})=>socket.receive('error',{error:{message:key}})],
    ['ASR_EMPTY',({socket})=>socket.receive('session.finished')],
    ['ASR_TRANSPORT',({socket})=>socket.onerror(new Error(key))],
    ['ASR_TRANSPORT',({socket})=>{socket.receive(prefix+'completed',{transcript:'Only a draft'});socket.onclose();}],
  ]) {
    const probe=setup(t),{stream,socket,failures}=probe;
    socket.open();
    socket.receive('session.updated');
    await stream.append(Buffer.alloc(3200));
    const final=stream.finish();
    socket.receive(prefix+'text',{text:'Hello'});
    interrupt(probe);
    socket.onerror(new Error(key));
    await assert.rejects(final,error=>error.code===code && !error.message.includes(key));
    assert.deepEqual(failures.map(e=>e.code),[code]);
    assert.equal(socket.closed,1);
  }
});

test('未调用 finish 的闲置连接按时限关闭，异步通知失败也不会触发额外拒绝',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const errors=[];
  const {stream,socket}=setup(t,{timeoutMs:300,onFailure:async error=>{errors.push(error.code);throw Error(key);}});
  const queued=stream.append(Buffer.alloc(3200));
  t.mock.timers.tick(300);
  await assert.rejects(queued,{code:'ASR_TIMEOUT'});
  await assert.rejects(stream.finish(),{code:'ASR_TIMEOUT'});
  assert.deepEqual(errors,['ASR_TIMEOUT']);
  assert.equal(socket.closed,1);
});

test('只接收完整 PCM16 样本，累计恰好 30 秒合法，超一个采样点终止且不提交',async t=>{
  for (const invalid of [undefined,Buffer.alloc(0),Buffer.alloc(3),new Uint8Array(2)]) {
    const {stream,socket}=setup(t);
    await assert.rejects(stream.append(invalid),{code:'ASR_INPUT'});
    assert.equal(socket.closed,1);
  }
  const {stream,socket,sent}=setup(t);
  socket.open();
  socket.receive('session.updated');
  for(let i=0;i<300;i++) await stream.append(Buffer.alloc(3200));
  await assert.rejects(stream.append(Buffer.alloc(2)),{code:'ASR_INPUT'});
  await assert.rejects(stream.finish(),{code:'ASR_INPUT'});
  assert.equal(sent.length,301);
  assert.equal(socket.closed,1);
});

test('分片发送异常和背压立即结清握手期间的等待，失败不重连也不提交',async t=>{
  for (const block of [s=>{s.bufferedAmount=256*1024;},s=>{s.send=()=>{throw Error(key);};}]) {
    const {stream,socket,failures}=setup(t);
    socket.open();
    const pending=[stream.append(Buffer.alloc(3200)),stream.append(Buffer.alloc(32)),stream.finish()];
    block(socket);
    socket.receive('session.updated');
    await Promise.all(pending.map(p=>assert.rejects(p,{code:'ASR_TRANSPORT'})));
    assert.equal(failures.length,1);
    assert.equal(socket.closed,1);
  }
});
