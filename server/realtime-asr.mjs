import {randomUUID} from 'node:crypto';

// A single user-delimited utterance. The credential is only sent in the
// fixed Beijing endpoint's handshake. No automatic retries or reconnection.
const endpoint='wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime';
const transcription='conversation.item.input_audio_transcription.';
const maxBytes=30*16000*2; // 16 kHz mono, PCM16 little-endian
const failure=code=>Object.assign(new Error('实时语音识别未完成。'),{code});

// Status observers must not break socket cleanup or leak rejected promises.
function notify(callback,value) {
  try { Promise.resolve(callback(value)).catch(()=>{}); } catch {}
}

export function createRealtimeAsr({key,signal,onPartial=()=>{},onFailure=()=>{},
  onReady=()=>{},onCompleted=()=>{},timeoutMs=45000,WebSocketClass=globalThis.WebSocket}={}) {
  if (typeof key!=='string' || !/^[a-zA-Z0-9._-]{1,256}$/.test(key) ||
      !Number.isFinite(timeoutMs) || timeoutMs<1 || timeoutMs>90000 ||
      typeof WebSocketClass!=='function') throw failure('ASR_INPUT');
  if (signal?.aborted) throw failure('ASR_ABORTED');

  let socket;
  try {
    socket=new WebSocketClass(endpoint,{headers:{Authorization:'Bearer '+key,'OpenAI-Beta':'realtime=v1'}});
  } catch { throw failure('ASR_TRANSPORT'); }
  let ready=false,committed=false,done=false,error,completion,text=null,total=0;
  const pending=[];
  const abort=()=>end('ASR_ABORTED');
  const deadline=setTimeout(()=>end('ASR_TIMEOUT'),Math.ceil(timeoutMs));
  function end(code,report=true) {
    if (done) return;
    done=true;
    clearTimeout(deadline);
    signal?.removeEventListener('abort',abort);
    try { socket.close(); } catch {}
    if (code) {
      error=failure(code);
      for (const part of pending.splice(0)) part.reject(error);
      completion?.reject(error);
      if (report) notify(onFailure,error);
    } else completion.resolve(text);
  }
  function send(type,payload={}) {
    if (done) return;
    if (socket.readyState!==1 || socket.bufferedAmount>128*1024) return end('ASR_TRANSPORT');
    try { socket.send(JSON.stringify({event_id:randomUUID(),type,...payload})); }
    catch { end('ASR_TRANSPORT'); }
  }
  function commit() {
    if (done || committed || !ready || !completion) return;
    committed=true;
    send('input_audio_buffer.commit');
    send('session.finish');
  }
  function append(pcm) {
    if (done || completion) return Promise.reject(error??failure('ASR_ABORTED'));
    if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length%2 || total+pcm.length>maxBytes || pending.length>=512) {
      end('ASR_INPUT');
      return Promise.reject(error);
    }
    total+=pcm.length;
    const audio=pcm.toString('base64');
    if (!ready) return new Promise((resolve,reject)=>pending.push({audio,resolve,reject}));
    send('input_audio_buffer.append',{audio});
    return error ? Promise.reject(error) : Promise.resolve();
  }
  function finish() {
    if (completion) return completion.promise;
    if (!total) end('ASR_EMPTY');
    if (done) return Promise.reject(error);
    completion=Promise.withResolvers();
    commit();
    return completion.promise;
  }
  socket.onmessage=({data})=>{
    if (done) return;
    if (typeof data!=='string' || data.length>65536) return end('ASR_PROTOCOL');
    let event;
    try { event=JSON.parse(data); } catch { return end('ASR_PROTOCOL'); }
    if (typeof event?.type!=='string') return end('ASR_PROTOCOL');
    switch (event.type) {
      case 'session.updated':
        if (ready || event.session?.turn_detection!=null) return end('ASR_PROTOCOL');
        ready=true;
        while (pending.length && !done) {
          send('input_audio_buffer.append',{audio:pending[0].audio});
          if (!done) pending.shift().resolve();
        }
        if (!done) notify(onReady);
        commit();
        break;
      case transcription+'text': {
        if (text!==null) break;
        const draft=[event.text,event.stash].filter(s=>typeof s==='string').join('').trim();
        if (draft && draft.length<=2000) notify(onPartial,draft);
        break;
      }
      case transcription+'completed':
        if (!committed || text!==null) return end('ASR_PROTOCOL');
        if (typeof event.transcript!=='string' || !event.transcript.trim() || event.transcript.length>2000)
          return end('ASR_EMPTY');
        text=event.transcript.trim();
        notify(onCompleted);
        break;
      case 'session.finished':
        end(text ? null : 'ASR_EMPTY');
        break;
      case 'error':
      case transcription+'failed':
        end('ASR_PROVIDER');
        break;
    }
  };
  socket.onerror=socket.onclose=()=>end('ASR_TRANSPORT');
  socket.onopen=()=>send('session.update',{session:{
    modalities:['text'],input_audio_format:'pcm',sample_rate:16000,
    input_audio_transcription:{language:'en'},turn_detection:null
  }});
  signal?.addEventListener('abort',abort,{once:true});
  return {append,finish,close:()=>end('ASR_ABORTED',false)};
}
