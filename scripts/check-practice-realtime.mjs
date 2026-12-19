// A provider experiment only. No classroom, recordings, learner accounts or
// authorization settings are accessed. Never accept an audio path or arbitrary URL.
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {normalizeAudio} from '../server/audio.mjs';
import {pcmFromWave} from '../server/pronunciation-assessment.mjs';
import {loadConfig} from '../server/providers.mjs';
import {practiceClips,practiceSamples,words} from './practice-sample-audio.mjs';
import {streamPracticeAudio} from './practice-realtime-asr.mjs';

const args=process.argv.slice(2);
if(args.length && (args.length!==1 || args[0]!=='--live')){
  console.error('用法 npm run check:practice-realtime [-- --live]');
  process.exit(1);
}
const live=args[0]==='--live';
const report={mode:live?'live':'prepare',model:'qwen3-asr-flash-realtime',sessionsStarted:0,rows:[]};
let stage='准备固定合成样本';
try {
  const clips=await practiceClips(),samples=new Map();
  for (const [text,clip] of clips) {
    const {base64}=await normalizeAudio(clip);
    samples.set(text,pcmFromWave(Buffer.from(base64,'base64')));
  }
  let key;
  if (live) {
    stage='检查北京地域的语音服务配置和调用上限';
    const local=await readFile(new URL('../.env.local',import.meta.url),'utf8')
      .catch(error=>{if(error.code!=='ENOENT')throw error;return '';});
    const cfg=loadConfig({...parseEnv(local),...process.env});
    if (!cfg.speechKey || new URL(cfg.asrBaseUrl).origin!=='https://dashscope.aliyuncs.com' ||
        cfg.maxCalls<practiceSamples.length || practiceSamples.length>3) throw new Error();
    key=cfg.speechKey;
  }
  for(const {id,text} of practiceSamples){
    const pcm=samples.get(text);
    if(!live){
      report.rows.push({id,durationMs:pcm.length/32});
      continue;
    }
    stage=id+' 实时转写';
    report.sessionsStarted++;
    const result=await streamPracticeAudio({key,pcm});
    const {durationMs,readyMs,firstPartialMs,finalMs}=result;
    report.rows.push({id,durationMs,readyMs,firstPartialMs,finalMs,
      asrMatch:words(text)===words(result.text)});
  }
} catch(error) {
  report.failedAt=stage;
  if (/^ASR_(INPUT|ABORTED|TIMEOUT|TRANSPORT|PROTOCOL|PROVIDER|EMPTY)$/.test(error.code))report.code=error.code;
}
report.recordedAt=new Date().toISOString();
report.valid=live ? !report.failedAt && report.rows.length===3 && report.rows.every(r=>r.asrMatch) : null;
report.within500ms=report.valid ? report.rows.every(r=>r.finalMs<=500) : null;
console.log(JSON.stringify(report,null,2));
if(report.failedAt || report.valid===false)process.exitCode=1;
else if(report.within500ms===false)process.exitCode=2;
