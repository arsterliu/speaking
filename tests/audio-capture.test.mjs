import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioCapture, MAX_RECORD_MS, MAX_RECORD_BYTES } from '../public/audio-capture.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function stream() {
  const track = new EventTarget(); track.stopped = false; track.enabled = true; track.readyState = 'live';
  track.stop = () => { track.stopped = true; track.readyState = 'ended'; };
  return { track, getTracks: () => [track] };
}
function fixture(overrides = {}) {
  const audio = stream(), clips = [], errors = [], recorders = [], states = [];
  let timer, clock = 0, requests = 0;
  class Recorder {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor(input, options) { this.mimeType = options.mimeType; this.state = 'inactive'; recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['synthetic-audio']) }); void this.onstop?.(); }); }
  }
  const capture = createAudioCapture({ mediaDevices: { getUserMedia: async () => { requests++; return audio; } }, Recorder,
    secure: () => true, visible: () => true, now: () => clock,
    schedule: (fn, ms) => { assert.equal(ms, MAX_RECORD_MS); timer = fn; return 1; }, unschedule: () => {},
    onClip: (blob, info) => clips.push({ blob, info }), onError: message => errors.push(message), onState: state => states.push(state), ...overrides });
  return { capture, audio, clips, errors, recorders, states, get requests() { return requests; },
    clock: value => { clock = value; }, deadline: () => timer() };
}

test('录音在授权等待中拒绝重复启动，取消后迟到的麦克风立即释放', async () => {
  const waiting = deferred(), late = stream(); let calls = 0;
  const f = fixture({ mediaDevices: { getUserMedia: () => { calls++; return waiting.promise; } } });
  const first = f.capture.start(); await settle();
  assert.equal(f.capture.state, 'requesting'); assert.equal(await f.capture.start(), false); assert.equal(calls, 1);
  f.capture.cancel(); waiting.resolve(late); await first;
  assert.equal(late.track.stopped, true); assert.equal(f.capture.state, 'idle'); assert.equal(f.clips.length, 0);
});

test('正常结束只产出一次录音，停止麦克风；重复结束不重复提交', async () => {
  const f = fixture(); await f.capture.start(); f.clock(2000);
  f.capture.finish(); f.capture.finish(); await settle();
  assert.equal(f.audio.track.stopped, true); assert.equal(f.clips.length, 1);
  assert.equal(f.clips[0].info.durationMs, 2000); assert.equal(f.clips[0].blob.type, 'audio/webm;codecs=opus');
  assert.equal(f.capture.state, 'idle'); assert.deepEqual(f.states, ['requesting','recording','stopping','idle']);
});

test('30 秒结束且不延长录音；过大录音取消，不产生可提交片段', async () => {
  const f = fixture(); await f.capture.start(); f.clock(31000); f.deadline(); await settle();
  assert.equal(f.clips[0].info.durationMs, 30000); assert.equal(f.audio.track.stopped, true);
  const large = fixture(); await large.capture.start();
  large.recorders[0].ondataavailable({ data: { size: MAX_RECORD_BYTES + 1 } }); await settle();
  assert.equal(large.clips.length, 0); assert.equal(large.audio.track.stopped, true); assert.match(large.errors[0], /较大/);
});

test('拒绝权限、后台取消和麦克风断开均不发送，之后可以重新授权', async () => {
  let denied = true; const recording = stream();
  const f = fixture({ mediaDevices: { getUserMedia: async () => { if (denied) throw new DOMException('denied', 'NotAllowedError'); return recording; } } });
  await f.capture.start(); assert.match(f.errors[0], /未获允许/); assert.equal(f.clips.length, 0);
  denied = false; await f.capture.start(); assert.equal(f.capture.state, 'recording');
  recording.track.dispatchEvent(new Event('ended')); await settle();
  assert.match(f.errors[1], /麦克风已中断/); assert.equal(f.clips.length, 0); assert.equal(recording.track.stopped, true);
  const canceled = fixture(); await canceled.capture.start(); canceled.capture.cancel(); await settle();
  assert.equal(canceled.clips.length, 0); assert.equal(canceled.audio.track.stopped, true);
});

test('麦克风授权后再次验证访问权限，撤回授权或隐藏页面会释放设备', async () => {
  let checks = 0;
  const f = fixture({ validate: async () => { if (++checks === 2) throw new Error('授权已撤回'); } });
  await f.capture.start(); assert.equal(checks, 2); assert.equal(f.audio.track.stopped, true); assert.equal(f.clips.length, 0);
  const waiting = deferred(), audio = stream(); let visible = true;
  const hidden = fixture({ mediaDevices: { getUserMedia: () => waiting.promise }, visible: () => visible });
  const starting = hidden.capture.start(); await settle(); visible = false; waiting.resolve(audio); await starting;
  assert.equal(audio.track.stopped, true); assert.equal(hidden.capture.state, 'idle'); assert.equal(hidden.clips.length, 0);
});

test('处理录音期间取消会使发送前的有效性检查失效；设备初始化异常也释放麦克风', async () => {
  const waiting = deferred(); let canSend, submitted = false;
  const f = fixture({ onClip: async (_, info) => { canSend = info.isCurrent; await waiting.promise; if (info.isCurrent()) submitted = true; } });
  await f.capture.start(); f.capture.finish(); await settle(); assert.equal(canSend(), true);
  f.capture.cancel(); waiting.resolve(); await settle(); assert.equal(canSend(), false); assert.equal(submitted, false);
  const failed = fixture({ Recorder: class { constructor() { throw new Error('recorder failed'); } } });
  await failed.capture.start(); assert.equal(failed.audio.track.stopped, true); assert.equal(failed.clips.length, 0);
});

test('不安全页面不请求麦克风，浏览器无录音 API 时明确失败', async () => {
  const unsafe = fixture({ secure: () => false }); await unsafe.capture.start(); assert.equal(unsafe.requests, 0); assert.match(unsafe.errors[0], /正式练习入口/);
  const unsupported = fixture({ mediaDevices: undefined }); await unsupported.capture.start(); assert.equal(unsupported.clips.length, 0); assert.match(unsupported.errors[0], /浏览器/);
});

test('同次练习两轮只获取一次麦克风；等待与提交期间禁用输入，每轮保持独立录音', async () => {
  let checks=0;const f=fixture({reuseStream:true,validate:async()=>{checks++;}});
  await f.capture.start();assert.equal(checks,2);assert.equal(f.audio.track.enabled,true);
  f.capture.finish();await settle();
  assert.equal(f.capture.ready,true);assert.equal(f.audio.track.enabled,false);assert.equal(f.audio.track.stopped,false);
  const before=f.states.length;
  await f.capture.start();assert.equal(f.requests,1);assert.equal(checks,3,'复用无需重复授权后的第二次检查，但仍检查当前访问权限');
  assert.deepEqual(f.states.slice(before),['preparing','recording']);assert.equal(f.audio.track.enabled,true);
  f.capture.finish();await settle();
  assert.equal(f.recorders.length,2);assert.equal(f.clips.length,2);
  assert.equal(await f.clips[0].blob.text(),'synthetic-audio');assert.equal(await f.clips[1].blob.text(),'synthetic-audio');
  f.capture.cancel();assert.equal(f.audio.track.stopped,true);assert.equal(f.capture.ready,false);
});

test('复用时校验失败会释放空闲设备，不录音也不上传',async()=>{
  let revoked=false;const f=fixture({reuseStream:true,validate:async()=>{if(revoked)throw Object.assign(Error('访问已撤回'),{status:403});}});
  await f.capture.start();f.capture.finish();await settle();revoked=true;
  await f.capture.start();assert.equal(f.requests,1);assert.equal(f.recorders.length,1);assert.equal(f.clips.length,1);
  assert.equal(f.audio.track.stopped,true);assert.equal(f.capture.ready,false);assert.match(f.errors[0],/返回练习列表/);
});

test('空闲设备断开或已结束后，下次获取新设备，不影响已提交录音',async()=>{
  for(const endedEvent of [true,false]){
    const first=stream(),second=stream();let calls=0;
    const f=fixture({reuseStream:true,mediaDevices:{getUserMedia:async()=>++calls===1?first:second}});
    await f.capture.start();f.capture.finish();await settle();first.track.readyState='ended';
    if(endedEvent)first.track.dispatchEvent(new Event('ended'));
    await f.capture.start();assert.equal(calls,2);assert.equal(second.track.enabled,true);assert.equal(f.clips.length,1);
    f.capture.cancel();assert.equal(second.track.stopped,true);
  }
});

test('取消后的迟到授权与旧回调不会关闭新录音设备',async()=>{
  const waiting=deferred(),old=stream(),next=stream();let calls=0;
  const f=fixture({reuseStream:true,mediaDevices:{getUserMedia:()=>++calls===1?waiting.promise:Promise.resolve(next)}});
  const pending=f.capture.start();await settle();f.capture.cancel();await f.capture.start();
  waiting.resolve(old);await pending;
  assert.equal(old.track.stopped,true);assert.equal(next.track.stopped,false);assert.equal(f.capture.state,'recording');
  f.capture.finish();await settle();const stale=f.recorders[0];await f.capture.start();
  await stale.onstop();assert.equal(next.track.enabled,true);assert.equal(next.track.stopped,false);assert.equal(f.clips.length,1);
  f.capture.cancel();
});

test('录音处理期间结束练习只释放设备，不丢弃已经形成的提交；清理后不能复用',async()=>{
  const waiting=deferred();let current;
  const f=fixture({reuseStream:true,onClip:async(_,info)=>{current=info.isCurrent;await waiting.promise;}});
  await f.capture.start();f.capture.finish();await settle();
  assert.equal(f.audio.track.enabled,false);f.capture.releaseDevice();assert.equal(f.audio.track.stopped,true);assert.equal(current(),true);
  waiting.resolve();await settle();assert.equal(f.capture.state,'idle');assert.equal(f.capture.ready,false);
});

test('复用录音取消、页面隐藏及设备故障均释放设备，不提交未发送片段',async()=>{
  for(const reason of ['cancel','hidden','device']){
    let visible=true;const f=fixture({reuseStream:true,visible:()=>visible});
    await f.capture.start();f.capture.finish();await settle();await f.capture.start();
    if(reason==='cancel')f.capture.cancel();
    if(reason==='hidden'){visible=false;f.capture.finish();}
    if(reason==='device')f.audio.track.dispatchEvent(new Event('ended'));
    await settle();assert.equal(f.audio.track.stopped,true);assert.equal(f.clips.length,1);assert.equal(f.capture.ready,false);assert.equal(f.capture.state,'idle');
  }
});
