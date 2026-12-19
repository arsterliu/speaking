import test from 'node:test';
import assert from 'node:assert/strict';
import {streamPracticeAudio} from '../scripts/practice-realtime-asr.mjs';

const pcm=Buffer.alloc(250*32);
pcm.fill(42,0,3200);
pcm.fill(3,6400);
const key='fake-key-for-tests',prefix='conversation.item.input_audio_transcription.';

function probe(t,options={}) {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const sent=[],sockets=[],controller=new AbortController();
  class Socket {
    constructor(url,init) {
      this.url=url;
      this.headers=init.headers;
      this.bufferedAmount=0;
      this.closed=0;
      sockets.push(this);
    }
    open() {this.readyState=1;this.onopen();}
    send(raw) {sent.push({...JSON.parse(raw),at:Date.now()});}
    receive(type,fields={}) {this.onmessage({data:JSON.stringify({type,...fields})});}
    close() {this.readyState=3;this.closed++;}
  }
  const result=streamPracticeAudio({key,pcm,WebSocketClass:Socket,signal:controller.signal,now:Date.now,...options});
  return {result,sockets,socket:sockets[0],sent,controller,tick:ms=>t.mock.timers.tick(ms)};
}

test('手动分句按采集时钟发包，保留静音和末尾短包，草稿、定稿及关闭时间分离',async t=>{
  const {result,sockets,socket,sent,tick}=probe(t);
  assert.equal(socket.url,'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime');
  assert.deepEqual(socket.headers,{Authorization:'Bearer '+key,'OpenAI-Beta':'realtime=v1'});
  socket.open();
  assert.equal(sent[0].type,'session.update');
  assert.deepEqual(sent[0].session,{modalities:['text'],input_audio_format:'pcm',sample_rate:16000,
    input_audio_transcription:{language:'en'},turn_detection:null});
  tick(30);
  socket.receive('session.updated',{session:{turn_detection:null}});
  tick(69);
  assert.equal(sent.length,1);
  tick(1);
  socket.receive(prefix+'text',{text:' ',stash:''});
  tick(25);
  socket.receive(prefix+'text',{text:'',stash:'Thank'});
  tick(75);
  socket.receive(prefix+'text',{text:'Thanks'});
  tick(50);
  assert.deepEqual(sent.map(e=>[e.type,e.at]),[
    ['session.update',0],['input_audio_buffer.append',100],['input_audio_buffer.append',200],
    ['input_audio_buffer.append',250],['input_audio_buffer.commit',250],['session.finish',250]
  ]);
  assert.equal(new Set(sent.map(e=>e.event_id)).size,sent.length);
  assert.deepEqual(Buffer.concat(sent.slice(1,4).map(e=>Buffer.from(e.audio,'base64'))),pcm);
  assert.equal(JSON.stringify(sent).includes(key),false);
  tick(110);
  socket.receive(prefix+'completed',{transcript:' Thank you! '});
  assert.equal(socket.closed,0);
  tick(90);
  socket.receive('session.finished');
  assert.deepEqual(await result,{text:'Thank you!',durationMs:250,readyMs:30,firstPartialMs:-125,finalMs:110});
  assert.equal(socket.closed,1);
  assert.equal(sockets.length,1);
});

test('连接慢于录音也计入结束后的等待，无临时转写不得按零计时',async t=>{
  const {result,socket,sent,tick}=probe(t);
  tick(350);
  socket.open();
  tick(100);
  assert.equal(sent.length,1);
  socket.receive('session.updated');
  assert.deepEqual(sent.slice(1).map(e=>e.at),[450,450,450,450,450]);
  tick(120);
  socket.receive(prefix+'completed',{transcript:'Final.'});
  socket.receive('session.finished');
  assert.deepEqual(await result,{text:'Final.',durationMs:250,readyMs:450,firstPartialMs:null,finalMs:320});
});

test('取消录音立即断开，后续分片、截止提交及重试都不发送',async t=>{
  const {result,sockets,socket,sent,controller,tick}=probe(t);
  socket.open();
  socket.receive('session.updated');
  tick(100);
  controller.abort(new Error(key));
  socket.receive(prefix+'completed',{transcript:'stale'});
  tick(20000);
  await assert.rejects(result,{code:'ASR_ABORTED'});
  assert.equal(socket.closed,1);
  assert.equal(sockets.length,1);
  assert.deepEqual(sent.map(e=>e.type),['session.update','input_audio_buffer.append']);
});

test('超时、提前断开、服务失败、未完成识别均只关闭一次且错误不含服务消息',async t=>{
  for(const [code,trigger] of [
    ['ASR_TIMEOUT',(socket,tick)=>tick(20000)],
    ['ASR_TRANSPORT',socket=>socket.onerror(new Error(key))],
    ['ASR_TRANSPORT',socket=>socket.onclose({reason:key})],
    ['ASR_PROVIDER',socket=>socket.receive('error',{error:{message:key}})],
    ['ASR_PROVIDER',socket=>socket.receive(prefix+'failed',{message:key})],
    ['ASR_PROTOCOL',socket=>socket.onmessage({data:key})],
    ['ASR_PROTOCOL',socket=>socket.receive('session.updated',{session:{turn_detection:{type:'server_vad'}}})],
    ['ASR_PROTOCOL',socket=>socket.receive(prefix+'completed',{transcript:'early'})],
    ['ASR_EMPTY',socket=>{socket.receive(prefix+'text',{text:'partial'});socket.receive('session.finished');}],
    ['ASR_EMPTY',(socket,tick)=>{socket.receive('session.updated');tick(250);socket.receive(prefix+'completed',{transcript:' '});}],
  ]) {
    const {result,sockets,socket,tick}=probe(t);
    socket.open();
    trigger(socket,tick);
    await assert.rejects(result,error=>error.code===code && !String(error).includes(key));
    tick(20000);
    assert.equal(socket.closed,1);
    assert.equal(sockets.length,1);
    t.mock.timers.reset();
  }
});

test('缺少鉴权、无效样本及已取消请求均不连接',async()=>{
  let opened=0;
  class Stub {constructor(){opened++;}}
  for (const patch of [{key:''},{key:'abc\r\ninjected'},{pcm:Buffer.alloc(0)},{pcm:Buffer.alloc(1)},
    {pcm:Buffer.alloc(30000*32+2)},{signal:AbortSignal.abort()}]) {
    await assert.rejects(streamPracticeAudio({key,pcm,WebSocketClass:Stub,...patch}),
      {code:patch.signal?'ASR_ABORTED':'ASR_INPUT'});
  }
  assert.equal(opened,0);
});
