// Local-only acceptance harness. No database URL, persistent classroom, user
// recording, saved browser session or arbitrary input is accepted.
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {parseEnv} from 'node:util';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createFixedSpeechCache} from '../server/fixed-speech-cache.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {assertTencentConfig,createTencentAssessor,loadTencentConfig} from '../server/pronunciation-tencent.mjs';
import {loadConfig} from '../server/providers.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {accountFixture} from '../tests/helpers/accounts.mjs';
import {arrivalPractice} from '../tests/helpers/arrival-practice.mjs';
import {seedHistoricalCourse,seedLearning} from '../tests/helpers/learning.mjs';
import {openPracticeBrowser} from './practice-latency-browser.mjs';
import {assessmentBreakdown,compareLatency,latencyCall,summarizeLatency} from './practice-latency-report.mjs';
import {practiceClips,practiceSamples,words} from './practice-sample-audio.mjs';
import {offlineOptions} from './practice-offline-providers.mjs';
import {offlineRealtime,realtimeModel,realtimeProbe,realtimeSample} from './practice-realtime-probe.mjs';

const args=process.argv.slice(2);
if(new Set(args).size!==args.length || args.some(arg=>!['--live','--realtime'].includes(arg))){
  console.error('用法 npm run check:practice-latency -- [--live] [--realtime]');
  process.exit(1);
}
const live=args.includes('--live'),realtime=args.includes('--realtime');
const cleanup=[],after=fn=>cleanup.unshift(fn);
const rows=[];
let stage='读取服务配置',current,ledger=[];

async function liveOptions(){
  const local=await readFile(new URL('../.env.local',import.meta.url),'utf8')
    .catch(error=>{if(error.code!=='ENOENT')throw error;return '';});
  const env={...parseEnv(local),...process.env};
  const config=loadConfig(env),tencent=loadTencentConfig(env);
  assertTencentConfig(tencent);
  if(!config.textKey || !config.speechKey || [config.textBaseUrl,config.asrBaseUrl,config.ttsUrl]
    .some(value=>new URL(value).origin!=='https://dashscope.aliyuncs.com'))throw new Error('请核对语音与对话服务配置');
  if(realtime && (config.asrModel!=='qwen3-asr-flash' || config.asrBaseUrl!=='https://dashscope.aliyuncs.com/compatible-mode/v1'))
    throw new Error('当前语音配置不支持课堂实时识别');
  config.maxCalls=Math.min(15,config.maxCalls);
  return {config,pronunciation:{config:()=>tencent,assessorFactory:createTencentAssessor}};
}

// The private handoff authenticates one browser tab per sample. Never let
// another loopback client or a previous tab submit or stream a recording.
async function serve(f,l){
  let active;
  const app=createWorkspaceApp({...f,catalog:l.catalog,learning:{...l.learning,
    async access(principal,id,options){
      const trace=id===active?.id && options?.wait ? active.progress : null;
      if(trace)trace.requests++;
      const result=await l.learning.access(principal,id,options);
      if(trace && result.pendingTranscript)trace.delivered=true;
      return result;
    },
    async realtime(...args){
      const [,id,input]=args;
      if(!active?.probe || active.used || id!==active.id)throw new Error('本轮未授权实时录音');
      return active.probe.capture(input,()=>l.learning.realtime(...args));
    },
    async action(...args){
      const [,id,op,input]=args;
      if(!active || active.used || op!=='submit' || id!==active.id || input.text!=null)throw new Error('样本不一致');
      if(realtime)active.probe.submit(input);
      else if(input.audio?.base64!==active.clip.base64 || input.audio?.mimeType!==active.clip.mimeType)throw new Error('样本不一致');
      active.used=true;
      return l.learning.action(...args);
    }
  }});
  const server=createServer((req,res)=>{
    if(req.headers.host!==new URL(f.baseURL).host){res.writeHead(403);return res.end();}
    if(req.method==='GET' && active?.token===req.url){
      active.token=null;
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store',
        'Set-Cookie':[...l.login.cookie.split('; '),active.cookie].map(value=>value+'; Path=/; HttpOnly; SameSite=Strict')});
      return res.end(JSON.stringify({clip:active.clip,path:f.baseURL+'/learn?session='+active.id}));
    }
    // A worklet module fetch is not in the document's Resource Timing list.
    // Observe the real JS response in this sample's disposable classroom.
    if(req.method==='GET' && req.url==='/realtime-worklet.js' && active?.probe){
      const {trace}=active.probe;
      res.once('finish',()=>{trace.workletLoaded=res.statusCode===200;});
    }
    const base=active&&`/api/learning/${f.alpha.id}/sessions/${active.id}/`;
    if(active && req.method==='GET' && req.url===base.slice(0,-1) &&
       req.headers.prefer==='wait=2' && req.headers['x-feedback-attempt']){
      const trace=active.feedback;
      trace.waitRequests++;
      res.once('finish',()=>{
        if(res.getHeader('preference-applied')==='wait=2')trace.waitApplied++;
      });
    }
    if(req.method!=='GET' && !(req.method==='POST' && active && !active.used &&
      req.headers.origin===f.baseURL && req.headers.cookie?.split('; ').includes(active.cookie) &&
      (req.url===base+'submit' || realtime && req.url===base+'realtime'))){
      res.writeHead(403);return res.end();
    }
    if(active && req.method==='POST' && req.url===base+'submit')active.feedback.received=performance.now();
    app.emit('request',req,res);
  });
  after(async()=>{
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    app.emit('close');
    await Promise.all([app.authoringClosed,app.speechClosed,app.materialsClosed,app.batchesClosed]);
  });
  server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');
  await once(server,'listening');
  return (id,clip,progress,probe,feedback)=>{
    active={id,clip,token:'/sample-'+randomUUID(),cookie:'sample='+randomUUID(),used:false,progress,probe,feedback};
    return f.baseURL+active.token;
  };
}

async function run(){
  const options=live?await liveOptions():offlineOptions(()=>current);
  // Each tab submits only once, and drainFeedback completes before the next
  // handoff. Keep the real assessor, arguments, result and failure untouched.
  let feedbackTrace;
  const factory=options.pronunciation.assessorFactory;
  options.pronunciation.assessorFactory=async(...args)=>{
    const assessor=await factory(...args),trace=feedbackTrace;
    return {async assess(...input){
      trace.recorded=input[1]?.recorded===true;
      trace.started=performance.now();
      try{
        // Let the second offline tab subscribe while the score is pending.
        // The first offline reply stays instant to test an already-ready score.
        if(trace.simulatedDelayMs)await delay(trace.simulatedDelayMs,undefined,{signal:input[1]?.signal});
        return await assessor.assess(...input);
      }
      finally{trace.ended=performance.now();}
    }};
  };
  stage='本机合成英语录音（Windows 英语语音和 FFmpeg）';
  const clips=await practiceClips();
  if(realtime){
    for(const [text,clip] of clips)clips.set(text,await realtimeSample(clip));
    options.realtime=true;
    if(!live)options.realtimeFactory=offlineRealtime(()=>current);
  }
  const dir=await mkdtemp(join(tmpdir(),'speaking-latency-'));
  after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  stage='启动临时 Chrome（需要本机已缓存 Playwright CLI）';
  const measure=await openPracticeBrowser(dir,after);
  stage='建立临时课堂';
  const f=await accountFixture({after},{secret:randomUUID()+randomUUID(),password:randomUUID()+'-Aa1'});
  const l=await seedLearning(f,{...options,preview:false,speechCache:createFixedSpeechCache({directory:join(dir,'audio')})});
  after(()=>l.learning.close());
  await f.database.query('UPDATE speaking.service_periods SET practice_limit=3,assessment_limit=2,call_limit=15 WHERE tenant_id=$1',[f.alpha.id]);
  const scene=visitingScene();
  scene.turns.find(turn=>turn.id==='arrival-2').goal.practice=arrivalPractice();
  const version=await seedHistoricalCourse(f,createOralCourse(scene));
  await l.catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
  const task=await l.catalog.assign(f.teacher.id,f.alpha.id,{classId:l.group.id,versionId:version.id,
    title:'家访 · 合成语音验收',studentIds:null,dueAt:null});
  const handoff=await serve(f,l);
  const usage=async()=>{
    ledger=(await f.database.query(`SELECT stage,status,(metrics->>'latencyMs')::int AS ms,
      model=$2 AS matched,metrics->'assessmentDiagnostic' AS diagnostic
      FROM speaking.provider_usage WHERE tenant_id=$1 ORDER BY created_at,id`,
      [f.alpha.id,realtimeModel])).rows.map(row=>latencyCall(row,realtime && realtimeModel));
    return ledger;
  };
  try{
    for(current of practiceSamples){
      const {id,expected,text}=current;
      stage=id+' 开场语音';
      const before=ledger.length;
      const session=await l.learning.start(l.principal,{taskId:task.id,requestId:randomUUID(),roleId:'guest'});
      const opening=(await usage()).slice(before);
      if(!session.response?.audioUrl || opening.some(call=>call.status!=='responded'))throw new Error('开场失败');
      stage=id+' 学生页面录音提交';
      const progress={requests:0,delivered:false};
      const sample=clips.get(text),probe=realtime?realtimeProbe(sample,session.revision):null;
      feedbackTrace={waitRequests:0,waitApplied:0,...(!live&&id==='warm'?{simulatedDelayMs:600}:{})};
      const result=await measure(handoff(session.id,realtime?sample.clip:sample,progress,probe,feedbackTrace));
      if(result.status!==200){
        stage+=`（HTTP ${Number(result.status)}）`;
        throw new Error('提交失败');
      }
      stage=id+' 核对提交结果';
      await l.learning.drainFeedback();
      const view=await l.learning.get(l.principal,session.id);
      const calls=(await usage()).slice(before+opening.length);
      const feedback=view.feedback.find(item=>item.attemptId===view.latestRecording?.attemptId);
      const goal=view.completionEvidence?.find(item=>item.id==='arrival-2');
      const row={id,expected,completed:goal?.completed??null,
        partnerMatches:!!view.response?.text && (view.response.text==='How are you today?')===expected,
        technical:!view.latestRecording || !!(view.response?.fallbackReason || view.response?.audioUnavailableReason),
        asrMatch:words(view.latestRecording?.text)===words(text),
        assessment:feedback?.status??(expected?'missing':'not_expected'),
        assessmentTiming:assessmentBreakdown(feedbackTrace,result.sendToSubmitMs,result.timing.assessment),
        timing:result.timing,server:result.server,progress,opening,usage:calls,
        ...(realtime?{realtime:{...probe.trace,...result.realtime}}:{})};
      rows.push(row);
      await l.learning.stop(l.principal,session.id);
      if(row.technical || calls.some(call=>call.status!=='responded') || (feedback && feedback.status!=='succeeded')
        || (expected && row.completed && !feedback))
        throw new Error('服务异常，暂停后续调用');
    }
  } finally {
    await usage();
  }
}

let failedAt;
try{await run();}
catch(error){
  failedAt=stage;
  if(!live)console.error(error.stack?.split('\n').slice(0,5).join('\n'));
} finally {
  for(const close of cleanup)try{await close();}catch{failedAt??='清理临时资源';}
}
const summary=summarizeLatency(rows,{requireAssessmentTiming:true});
const report={mode:live?'live':'offline',recordedAt:new Date().toISOString(),failedAt,
  calls:ledger.length,assessments:ledger.filter(c=>c.stage==='pronunciation').length,
  ...summary,targetsMet:live?summary.targetsMet:null,rows};
if(realtime){
  // The asr/decode Server-Timing entries only time retrieval after finish.
  // The asr ledger entry spans capture and provider processing together.
  report.mode=live?'realtime-live':'realtime-offline';
  report.metrics.reuseAsr=report.metrics.asr;
  delete report.metrics.asr;
  for(const row of rows){
    const {decode,asr,...rest}=row.server;
    row.server={...rest,reuseDecode:decode,reuseAsr:asr};
    const trace=row.realtime,call=row.usage.find(c=>c.stage==='asr');
    if(!trace.workletLoaded || !Number.isFinite(trace.recordToSendMs) || trace.append<2 || trace.finish!==1 ||
       trace.cancel || trace.sampleSimilarity<0.8 || (live&&call?.model!==realtimeModel) ||
       (!live&&!trace.draftBeforeSend)){
      report.issues.push(row.id+' 未确认实时采集、样本或识别服务');
      report.valid=false;
      report.targetsMet=null;
    }
  }
}
if(failedAt){
  report.valid=false;
  report.issues.unshift('验收中断，发生在'+failedAt);
  report.interruptedCalls=ledger.slice(rows.reduce((n,r)=>n+r.opening.length+r.usage.length,0));
}
report.comparison=null;
if(live && !realtime && report.valid){
  // Keep the original two-model run immutable. Its absence must never
  // turn a completed, metered run into an instruction to retry.
  const file=new URL('../output/scene-practice-pilot/practice-latency-live-2026-12-13.json',import.meta.url);
  const baseline=await readFile(file,'utf8').then(JSON.parse).catch(()=>null);
  report.comparison=compareLatency(baseline,report);
  const previous=await readFile(new URL('practice-latency-local-evidence-2026-12-13.json',file),'utf8')
    .then(JSON.parse).catch(()=>null);
  report.displayComparison=compareLatency(previous,report,{baselineUsesLocalEvidence:true});
}
console.log(JSON.stringify(report,null,2));
if(!report.valid)process.exitCode=1;
else if(report.targetsMet===false)process.exitCode=2;
