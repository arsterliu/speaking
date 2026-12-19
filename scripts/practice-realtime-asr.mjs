import {performance} from 'node:perf_hooks';
import {createRealtimeAsr} from '../server/realtime-asr.mjs';

const bytesPerMs=32; // 16 kHz, mono, signed 16-bit little-endian PCM
const chunkSize=100*bytesPerMs;

// Isolated timing probe for one synthetic utterance. Use exactly the same
// transport and framing as classroom recordings, including handshake time.
export async function streamPracticeAudio({key,pcm,signal,WebSocketClass=globalThis.WebSocket,
  now=()=>performance.now(),timeoutMs=15000}={}) {
  if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length%2 || pcm.length>30000*bytesPerMs ||
      !Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>60000)
    throw Object.assign(new Error('实时语音识别试验输入无效。'),{code:'ASR_INPUT'});
  const durationMs=pcm.length/bytesPerMs, started=now();
  const elapsed=()=>now()-started;
  let timer,stream;
  try {
    return await new Promise((resolve,reject)=>{
      let offset=0,readyMs=null,firstPartialMs=null,finalMs=null;
      // A slow handshake accumulates a backlog. Nothing is sent before
      // the corresponding sample would have been recorded.
      function pump() {
        const end=Math.min(offset+chunkSize,pcm.length);
        const wait=end/bytesPerMs-elapsed();
        if (wait>0) {
          timer=setTimeout(pump,Math.ceil(wait));
          return;
        }
        stream.append(pcm.subarray(offset,end)).catch(reject);
        offset=end;
        if (offset<pcm.length) return pump();
        stream.finish().then(text=>resolve({text,firstPartialMs,finalMs,readyMs,durationMs}),reject);
      }
      stream=createRealtimeAsr({key,signal,WebSocketClass,timeoutMs:timeoutMs+durationMs,
        onReady(){readyMs=elapsed();pump();},
        onPartial(){firstPartialMs??=elapsed()-durationMs;},
        onCompleted(){finalMs=elapsed()-durationMs;},
        onFailure:reject
      });
    });
  } finally {
    clearTimeout(timer);
    stream?.close();
  }
}
