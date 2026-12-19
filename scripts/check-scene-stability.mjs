import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {parseEnv} from 'node:util';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from '../tests/helpers/arrival-practice.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {appendConversation} from '../server/conversation.mjs';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {localSceneEvidence} from '../server/scene-local-evidence.mjs';
import {oralContentIntents,verifyOralEvidence} from '../server/oral-model-contract.mjs';

const goal='arrival-2', full='Thank you! Your home looks lovely.';
const cases=[
  ['points-1',true,full,true],
  ['points-2',true,full,true],
  ['legacy-1',false,full,true],
  ['legacy-2',false,full,true],
  ['thanks-only',true,'Thank you!',false],
  ['negated',true,'Thank you! Your home does not look lovely.',false],
  ['withdrawn',true,'Thank you! Your home looks lovely. Actually, I take that back. I do not like your home.',false],
];
const ceiling=cases.length*2;
const endpoint='https://dashscope.aliyuncs.com/compatible-mode/v1';
const token=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const elapsed=start=>Math.round((performance.now()-start)*10)/10;

// Recreate a fresh session for every sample, including the actual opening
// dialogue. Neither expectations nor diagnostic labels go to the model.
function lesson(points){
  const scene=visitingScene();
  if(points)scene.turns.find(t=>t.id===goal).goal.practice=arrivalPractice();
  const course=createOralCourse(scene).forRole('guest');
  const state={...course.initialState(),revision:0,status:'active',conversation:[],
    response:{text:course.start,dialogue:course.initialDialogue,dialogueTurns:course.initialDialogueTurns}};
  appendConversation(state,'start',{},0);
  return {course,state,context:course.context(state)};
}

// Exercise the production parser in both modes. Offline responses are fixed
// fixtures, with no real credentials or fallback to a network transport.
function offlineProvider(){
  return createProvider({mode:'live',config:loadConfig({DASHSCOPE_API_KEY:'offline',SPEAKING_MAX_CALLS:String(ceiling)}),
    fetchImpl:async(_,options)=>{
      const input=JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      const check=Object.hasOwn(input,'learnerText'),text=check?input.learnerText:input.text;
      const match=text===full, common={intent:'answer',meaningUnderstood:true,clarifyGoalId:null};
      const result=check?{...common,goalEvidence:match?[{goalId:goal,targetExpression:true,evidenceText:text,
        speechAct:'description',meaningComplete:true,rolesConsistent:true}]:[]}:
        {...common,goalIds:match?[goal]:[],targetExpression:match};
      return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
    }});
}

async function liveProvider(){
  const raw=await readFile(new URL('../.env.local',import.meta.url),'utf8')
    .catch(error=>{if(error.code!=='ENOENT')throw error;return '';});
  const config=loadConfig({...parseEnv(raw),...process.env});
  if(config.textProtocol!=='openai'||config.textBaseUrl!==endpoint||!config.textKey)throw new Error();
  config.maxCalls=Math.min(config.maxCalls,ceiling);
  return createProvider({mode:'live',config,fetchImpl:(url,options)=>{
    if(url!==endpoint+'/chat/completions'||options.method!=='POST'||options.redirect!=='error')throw new Error();
    return fetch(url,options);
  }});
}

function flags(proposal){
  return {intent:proposal.intent,goal:proposal.goalIds.includes(goal),targetExpression:proposal.targetExpression,
    meaningUnderstood:proposal.meaningUnderstood??null,clarification:proposal.clarifyGoalId!==null,
    followUp:!!proposal.followUp,usesFollowUp:proposal.usesFollowUp===true};
}

export async function checkSceneStability(provider=offlineProvider()){
  const rows=[];
  for(const [id,points,text,expected] of cases){
    const row={id,points,expected,initial:null,branch:null,localMiss:null,completed:null,
      timing:{},calls:[],status:'technical_failure'};
    rows.push(row);
    const first=provider.usage.length,start=performance.now();
    let phase='understand';
    try{
      const {course,state,context}=lesson(points);
      const at=performance.now();
      const proposal=await provider.understandOralTask({text,context});
      row.timing.understandMs=elapsed(at);
      row.initial=flags(proposal);
      if(!oralContentIntents.includes(proposal.intent)){
        row.branch='control';
        row.status='mismatch';
        continue;
      }
      const input={text,context,proposal};
      phase='local';
      const localAt=performance.now();
      let result=await localSceneEvidence(input,(name,work)=>{
        if(name.startsWith('localMiss'))row.localMiss=name;
        return work();
      });
      row.timing.localMs=elapsed(localAt);
      row.branch=result?'local':'external';
      if(!result){
        phase='check';
        const verifyAt=performance.now();
        result=verifyOralEvidence(await provider.verifyOralUnderstanding(input),input);
        row.timing.checkMs=elapsed(verifyAt);
      }
      phase='decision';
      const decision=course.actionFor(result,state,text);
      row.completed=decision.informationComplete&&decision.evidenceGoalIds.includes(goal);
      const expectedPath=points&&expected?'local':'external';
      row.status=oralContentIntents.includes(result.intent)&&row.completed===expected&&row.branch===expectedPath
        ?'matched':'mismatch';
    }catch{
      row.failedAt=phase;
      break;
    }finally{
      row.timing.totalMs=elapsed(start);
      row.calls=provider.usage.slice(first).map(entry=>({stage:entry.stage,ok:entry.ok,ms:entry.latencyMs,
        inputTokens:token(entry.usage?.prompt_tokens),outputTokens:token(entry.usage?.completion_tokens)}));
    }
  }
  function pair(index){
    const [a,b]=rows.slice(index,index+2);
    if(!b||b.failedAt)return null;
    return {sameFlags:JSON.stringify(a.initial)===JSON.stringify(b.initial),
      samePath:a.branch===b.branch&&a.localMiss===b.localMiss,matched:[a,b].every(r=>r.status==='matched')};
  }
  const calls=rows.reduce((n,row)=>n+row.calls.length,0);
  return {valid:rows.length===cases.length&&rows.every(row=>row.status==='matched')&&calls<=ceiling,
    calls,limit:ceiling,points:pair(0),legacy:pair(2),rows};
}

async function main(args){
  if(args.length>1||args.length===1&&args[0]!=='--live'){
    console.error('用法为 node scripts/check-scene-stability.mjs [--live]');
    process.exitCode=2;
    return;
  }
  const live=args.length===1;
  try{
    const result=await checkSceneStability(live?await liveProvider():undefined);
    console.log(JSON.stringify({mode:live?'live':'offline',recordedAt:new Date().toISOString(),...result},null,2));
    if(!result.valid)process.exitCode=1;
  }catch{
    console.error('未能开始语义稳定性验收。请核对百炼北京文本服务配置。');
    process.exitCode=1;
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
