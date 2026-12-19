import {microphoneError,MAX_RECORD_MS} from './audio-capture.js';

const rate=16000,bytesPerSecond=rate*2,maxBytes=bytesPerSecond*MAX_RECORD_MS/1000;
const interrupted='实时识别中断。已上传的部分可能已被处理，本句不计入练习。可以关闭实时模式后重新录音。';
const unsupported='当前浏览器无法使用实时识别，请关闭实时模式后再录音。';

export function supportsRealtimeCapture() {
  return Boolean(globalThis.isSecureContext && globalThis.navigator?.mediaDevices?.getUserMedia &&
    globalThis.crypto?.randomUUID && globalThis.AudioContext && globalThis.AudioWorkletNode);
}

function encode(bytes) {
  let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}

// Local replay only. The submit request refers to the server's exact PCM
// sequence. It must not upload a second copy or rely on client-supplied text.
function replay(pcm) {
  const bytes=new Uint8Array(44+pcm.length),view=new DataView(bytes.buffer);
  const tag=(offset,name)=>bytes.set(new TextEncoder().encode(name),offset);
  tag(0,'RIFF');view.setUint32(4,bytes.length-8,true);tag(8,'WAVEfmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,rate,true);view.setUint32(28,bytesPerSecond,true);
  view.setUint16(32,2,true);view.setUint16(34,16,true);
  tag(36,'data');view.setUint32(40,pcm.length,true);bytes.set(pcm,44);
  return {mimeType:'audio/wav',base64:encode(bytes)};
}

export function createRealtimeCapture({request,id,validate=async()=>{},onState=()=>{},onError=()=>{},
  onPartial=()=>{},onFinal,onSending=()=>{}}) {
  const path='sessions/'+id+'/realtime';
  let active=null,state='idle';
  const setState=next=>{state=next;onState(next);};
  const current=item=>active===item&&!globalThis.document?.hidden;
  function stopTracks(item) {
    for(const track of item.stream?.getTracks()??[]){
      track.removeEventListener('ended',item.interrupt);
      track.stop();
    }
    item.stream=null;
  }
  function release(item) {
    clearTimeout(item.timer);
    stopTracks(item);
    item.source?.disconnect();
    if(item.node){
      item.node.onprocessorerror=null;
      item.node.port.onmessage=null;
      item.node.port.close();
      item.node.disconnect();
    }
    if(item.context){
      item.context.onstatechange=null;
      item.context.close().catch(()=>{});
    }
    item.node=item.source=item.context=null;
  }
  async function cancelRemote(key) {
    // Cancellation gets its own signal. If offline, the server's idle timer
    // discards the draft. A new recording always starts with a fresh id.
    try {
      await request(path,{method:'POST',keepalive:true,signal:AbortSignal.timeout(3000),
        body:{...key,action:'cancel'}});
    } catch {}
  }
  function end(item,cancelled) {
    if(active!==item)return;
    active=null;
    item.controller.abort();
    clearTimeout(item.deadline);
    release(item);
    item.pcm=null;
    if(cancelled){
      onPartial('');
      if(item.started&&!item.handedOff)void cancelRemote(item.key);
    }
    setState('idle');
  }
  function cancel(){if(active)end(active,true);}
  function fail(item,message=interrupted){
    if(active!==item)return;
    const stage=item.handedOff?'submit':state==='recording'||state==='stopping'?'recognition':'device';
    cancel();
    onError(item.handedOff?'本次回应尚未确认，请查看练习进度。':message,stage);
  }
  async function send(item,body) {
    item.started=true;
    item.deadline=setTimeout(item.interrupt,12000);
    try{
      return await request(path,{method:'POST',signal:item.controller.signal,body:{...item.key,sequence:item.sequence,...body}});
    } finally {clearTimeout(item.deadline);}
  }
  // One request in flight. While it runs the worklet can fill more of the
  // bounded replay buffer. Consume that backlog in packets of at most 1 s.
  async function pump(item) {
    if(!current(item)||item.busy)return;
    item.busy=true;
    try {
      while(current(item)&&item.sent<item.used){
        const next=Math.min(item.used,item.sent+bytesPerSecond);
        const pcm=encode(item.pcm.subarray(item.sent,next));
        const result=await send(item,{action:'append',pcm,consent:'realtime-v1'});
        if(!current(item))return;
        item.sent=next;item.sequence++;
        if(result.partial!=null){
          if(typeof result.partial!=='string'||result.partial.length>2000)return fail(item);
          if(item.partial!==result.partial){item.partial=result.partial;onPartial(item.partial);}
        }
      }
      if(!current(item)||!item.flushed)return;
      if(!item.sent)return fail(item,'没有录到声音，请检查麦克风后重试。');
      const result=await send(item,{action:'finish'});
      if(!current(item))return;
      if(typeof result.text!=='string'||!result.text.trim()||result.text.length>2000)return fail(item);
      const audio=replay(item.pcm.subarray(0,item.used));
      // The submission has its own request and recovery path. An offline
      // event during it cannot tell us whether the server saved this turn.
      globalThis.window?.removeEventListener?.('offline',item.interrupt);
      item.handedOff=true;
      await onFinal({...item.key,text:result.text,audio,isCurrent:()=>current(item)});
      end(item,false);
    } catch {fail(item);}
    finally {item.busy=false;}
  }
  function finish() {
    const item=active;
    if(!item||state!=='recording')return;
    clearTimeout(item.timer);
    onSending();
    setState('stopping');
    if(!current(item))return cancel();
    // Stop acquiring new input now. Keep the worklet alive until its tail
    // has crossed the port in order, including recordings shorter than 200 ms.
    stopTracks(item);
    item.timer=setTimeout(item.interrupt,2000);
    try{item.node.port.postMessage('finish');}catch{fail(item);}
  }
  function receive(item,data) {
    if(!current(item)||item.flushed)return;
    if(data==='done'){
      if(state!=='stopping')return fail(item);
      item.flushed=true;
      release(item);
    }else{
      if(!(data instanceof ArrayBuffer)||data.byteLength%2||data.byteLength>bytesPerSecond)return fail(item);
      const count=Math.min(maxBytes-item.used,data.byteLength);
      item.pcm.set(new Uint8Array(data,0,count),item.used);
      item.used+=count;
      if(item.used===maxBytes)finish();
    }
    void pump(item);
  }
  async function start(revision) {
    if(active||globalThis.document?.hidden)return false;
    if(!supportsRealtimeCapture()){onError(unsupported);return false;}
    const item={key:{requestId:crypto.randomUUID(),revision},used:0,sent:0,sequence:0,partial:'',controller:new AbortController()};
    item.interrupt=()=>fail(item);
    active=item;
    const options={signal:item.controller.signal};
    globalThis.document?.addEventListener('visibilitychange',()=>{if(document.hidden)cancel();},options);
    globalThis.window?.addEventListener('pagehide',cancel,options);
    globalThis.window?.addEventListener('offline',item.interrupt,options);
    setState('preparing');
    try{
      // Resume in the click gesture. Loading the processor never opens a mic.
      const context=item.context=new AudioContext({sampleRate:rate});
      if(context.sampleRate!==rate||!context.audioWorklet){fail(item,unsupported);return false;}
      await Promise.all([validate(),context.resume(),context.audioWorklet.addModule(new URL('./realtime-worklet.js',import.meta.url))]);
      if(!current(item))return false;
      setState('requesting');
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
      if(!current(item)){for(const track of stream.getTracks())track.stop();return false;}
      item.stream=stream;
      for(const track of stream.getTracks()){
        track.enabled=false;
        track.addEventListener('ended',item.interrupt);
      }
      setState('preparing');
      await validate();
      if(!current(item))return false;
      if(context.state!=='running'||!stream.getTracks().some(track=>track.readyState==='live')){
        fail(item,unsupported);return false;
      }
      item.pcm=new Uint8Array(maxBytes);
      const node=item.node=new AudioWorkletNode(context,'speaking-pcm16',{
        channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]
      });
      node.onprocessorerror=item.interrupt;
      node.port.onmessage=event=>receive(item,event.data);
      context.onstatechange=()=>{if(context.state!=='running')item.interrupt();};
      node.connect(context.destination);
      item.source=context.createMediaStreamSource(stream);
      item.source.connect(node);
      for(const track of stream.getTracks())track.enabled=true;
      item.timer=setTimeout(()=>{if(active===item)finish();},MAX_RECORD_MS);
      setState('recording');
      return true;
    }catch(error){
      fail(item,microphoneError(error));
      return false;
    }
  }
  return {start,finish,cancel,releaseDevice(){if(active&&!active.handedOff)cancel();},
    get state(){return state;},get ready(){return false;}};
}
