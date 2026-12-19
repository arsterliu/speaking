import {normalizeAudio} from '../server/audio.mjs';
import {pcmFromWave,waveFromPcm} from '../server/pronunciation-assessment.mjs';

export const realtimeModel='qwen3-asr-flash-realtime';

// Replace the speech service only. The browser still captures, chunks and
// uploads the synthetic MediaStream using the application's AudioWorklet.
export function offlineRealtime(current) {
  return ({onPartial,signal})=>{
    const text=current().text;
    let bytes=0,reported=false,extended=false;
    return {
      async append(pcm){
        signal?.throwIfAborted();
        bytes+=pcm.length;
        if(!reported && bytes>=19200){
          reported=true;
          onPartial('Thank');
        }
        if(!extended && bytes>=56000){
          extended=true;
          onPartial(text.split(' ').slice(0,-1).join(' '));
        }
      },
      async finish(){
        signal?.throwIfAborted();
        if(!reported)throw new Error('未收到完整的测试音频');
        return text;
      },
      close(){}
    };
  };
}

// Separate Web Audio clocks may add silence, resample or round samples.
// Match the short-time signal energy over the whole utterance, not a file
// hash. This is an integrity check in addition to the per-tab access token.
function levels(pcm) {
  const values=[];
  for(let start=0;start+640<=pcm.length;start+=640){
    let energy=0;
    for(let i=start;i<start+640;i+=2)energy+=pcm.readInt16LE(i)**2;
    values.push(Math.sqrt(energy/320));
  }
  return values;
}

function similarity(sample,capture) {
  const reference=levels(sample),recording=levels(capture);
  const magnitude=row=>Math.sqrt(row.reduce((sum,value)=>sum+value*value,0));
  const divisor=magnitude(reference)*magnitude(recording);
  if(!divisor)return 0;
  let best=0;
  for(let offset=0;offset<=recording.length-reference.length;offset++){
    let dot=0;
    for(let i=0;i<reference.length;i++)dot+=reference[i]*recording[i+offset];
    best=Math.max(best,dot/divisor);
  }
  return Math.round(best*1000)/1000;
}

export async function realtimeSample(clip){
  const wav=await normalizeAudio(clip);
  const pcm=pcmFromWave(Buffer.from(wav.base64,'base64'));
  // ffmpeg writes an unbounded size on pipes. Add the finite WAV header
  // expected by the browser's decodeAudioData, without changing any samples.
  return {pcm,clip:{realtime:true,base64:waveFromPcm(pcm).toString('base64')}};
}

export function realtimeProbe({pcm},revision){
  const trace={append:0,finish:0,cancel:0,sampleMs:pcm.length/32,capturedMs:0};
  let requestId,ended=false,ready=false;
  const chunks=[];
  const requireSample=ok=>{if(!ok)throw new Error('实时录音与本轮合成样本不符');};
  return {
    trace,
    async capture(input,forward){
      requireSample(!ended && input.revision===revision && typeof input.requestId==='string');
      requestId??=input.requestId;
      requireSample(input.requestId===requestId);
      if(input.action==='cancel'){
        ended=true;
        trace.cancel++;
        return forward();
      }
      requireSample(input.sequence===trace.append);
      if(input.action==='append'){
        requireSample(input.consent==='realtime-v1');
        const chunk=Buffer.from(input.pcm,'base64');
        requireSample(chunk.toString('base64')===input.pcm && chunk.length>0 && chunk.length%2===0
          && chunk.length<=32000 && trace.append<40 && trace.capturedMs+chunk.length/32<=trace.sampleMs+2000);
        trace.append++;
        trace.capturedMs+=chunk.length/32;
        chunks.push(chunk);
        return forward();
      }
      requireSample(input.action==='finish' && !input.pcm && trace.append>1);
      ended=true;
      trace.finish++;
      trace.sampleSimilarity=similarity(pcm,Buffer.concat(chunks));
      chunks.length=0;
      requireSample(trace.sampleSimilarity>=0.8);
      const result=await forward();
      ready=true;
      return result;
    },
    submit(input){
      requireSample(ready && input.requestId===requestId && input.revision===revision && input.realtime===true
        && Object.keys(input).every(k=>['revision','requestId','realtime'].includes(k)));
      ready=false;
    }
  };
}
