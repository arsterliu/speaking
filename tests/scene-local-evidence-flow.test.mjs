import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createEngine} from '../server/engine.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {createStore} from '../server/store.mjs';
import {automaticAssessmentReference} from '../server/institution-pronunciation.mjs';
import {completionEvidence} from '../server/practice-results.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';

const id='arrival-2', example='Thank you! Your home looks lovely.';
const positive={intent:'answer',goalIds:[id],targetExpression:true,meaningUnderstood:true,clarifyGoalId:null};
const rejected={intent:'uncertain',goalEvidence:[],meaningUnderstood:false,clarifyGoalId:null};
function accepted(quote,points) {
  return {intent:'answer',meaningUnderstood:true,clarifyGoalId:null,goalEvidence:[{
    id,form:true,quote,act:'description',meaningComplete:true,rolesConsistent:true,points,
  }]};
}

// Intercept the transport only. The same provider parses the first judgment,
// validates any second judgment and counts each call, including failed calls.
async function exercise(text,{typed=false,proposal=positive,review=rejected}={}) {
  const scene=visitingScene();
  scene.turns.find(t=>t.id===id).goal.practice=arrivalPractice();
  const course=createOralCourse(scene).forRole('guest'),store=createStore();
  const config=loadConfig({DASHSCOPE_API_KEY:'synthetic',SPEAKING_TTS_AUDIO_HOSTS:'audio.example.com'});
  const provider=createProvider({mode:'live',config,fetchImpl:async(_,options)=>{
    if(!options.body)return new Response(Buffer.from(syntheticAudio.base64,'base64'));
    const body=JSON.parse(options.body);
    if(body.input?.text)return Response.json({output:{audio:{url:'https://audio.example.com/synthetic.wav'}}});
    if(body.asr_options)return Response.json({choices:[{message:{content:text}}]});
    const check=JSON.parse(body.messages.at(-1).content).learnerText!==undefined;
    if(check&&review===null)return new Response(null,{status:503});
    const content=JSON.stringify(check?review:proposal);
    return Response.json({choices:[{message:{content}}]});
  }});
  const events=[];
  const engine=createEngine({config,store,courses:{get:()=>course},providerFactory:()=>provider,
    async measure(name,run){
      events.push('start '+name);
      try{return await run();}finally{events.push('end '+name);}
    }});
  const start=await engine.createSession('owner',{courseId:course.course.id,roleId:'guest',provider:'live'});
  const opening=provider.usage.length;
  const input={requestId:randomUUID(),revision:start.revision,...(typed?{text}:{audio:syntheticAudio})};
  const submit=()=>engine.submit('owner',start.id,input);
  const view=await submit(),state=store.get(start.id);
  const count=provider.usage.length;
  assert.deepEqual(await submit(),view);
  assert.equal(provider.usage.length,count);
  assert.equal(store.get(start.id).attempts.length,1);
  return {view,state,attempt:state.attempts[0],events,calls:provider.usage.slice(opening).map(c=>c.stage)};
}

test('完整录音只调用一次语义模型，保留原话、过关证据和发音测评资格',async()=>{
  const text='thank you, your home looks lovely';
  const {view,state,attempt,events,calls}=await exercise(text);
  assert.deepEqual(calls,['asr','understand','tts']);
  assert.equal(events.some(e=>e.includes('localMiss')),false);
  assert.deepEqual(events.filter(e=>/verify|localEvidence/u.test(e)),[
    'start verify','start localEvidence','end localEvidence','end verify',
  ]);
  assert.deepEqual(view.completedGoals,[id]);
  assert.equal(view.response.text,'How are you today?');
  assert.equal(attempt.understanding.recognitionRule,'scene-authored-audio-v1');
  assert.equal(view.attempts[0].understanding.recognitionRule,undefined);
  assert.deepEqual(attempt.understanding.goalEvidence[0].conceptEvidence,[
    {conceptId:'thanks',evidenceText:'thank you'},
    {conceptId:'compliment',evidenceText:'your home looks lovely'},
  ]);
  assert.equal(attempt.transcript,text);
  assert.equal(attempt.goalEvidence[0].evidenceText,text);
  assert.equal(attempt.goalEvidence[0].oralEvidence,true);
  assert.equal(completionEvidence(state,[{id}])[0].completed,true);
  assert.equal(automaticAssessmentReference(attempt),text);
});

test('换行和不换行空格不改变同一句录音的复核路径，测评按原规则整理空白',async()=>{
  const text='Thank\tyou!\nYour home\u00a0looks lovely.';
  const {view,attempt,calls,events}=await exercise(text);
  assert.deepEqual(calls,['asr','understand','tts']);
  assert.deepEqual(events.filter(e=>e.includes('local')),['start localEvidence','end localEvidence']);
  assert.deepEqual(view.completedGoals,[id]);
  assert.equal(attempt.transcript,text);
  assert.equal(attempt.goalEvidence[0].evidenceText,text);
  assert.deepEqual(attempt.understanding.goalEvidence[0].conceptEvidence.map(c=>c.evidenceText),
    ['Thank\tyou','Your home\u00a0looks lovely']);
  assert.equal(automaticAssessmentReference(attempt),example);
});

test('缺项、否定、中文改口保留模型复核，初判误放行不能单独完成目标',async()=>{
  for(const text of ['Thank you!','Thank you! Your home does not look lovely.',example+' 不对。']){
    const {view,attempt,calls,events}=await exercise(text);
    assert.deepEqual(calls.slice(0,3),['asr','understand','check']);
    assert.equal(events.includes('start localEvidence'),false);
    const reason=text==='Thank you!'?'localMissExample':'localMissGuard';
    assert.deepEqual(events.filter(e=>e.includes('localMiss')),['start '+reason,'end '+reason]);
    assert.deepEqual(view.completedGoals,[]);
    assert.equal(attempt.technicalError,null);
    assert.equal(automaticAssessmentReference(attempt),null);
  }
});

test('未收录的同义改写由复核提供逐项引文，打字原句不产生口语证据',async()=>{
  const text='I appreciate the welcome. What a gorgeous place!';
  const spoken=await exercise(text,{review:accepted(text,[['thanks','I appreciate the welcome'],['compliment','What a gorgeous place']])});
  assert.deepEqual(spoken.calls,['asr','understand','check','tts']);
  assert.deepEqual(spoken.view.completedGoals,[id]);
  assert.equal(automaticAssessmentReference(spoken.attempt),text);
  const typed=await exercise(example,{typed:true,review:accepted(example)});
  assert.deepEqual(typed.calls,['understand','check','tts']);
  assert.equal(typed.events.some(e=>e.includes('localMiss')),false);
  assert.deepEqual(typed.view.completedGoals,[id]);
  assert.equal(typed.attempt.goalEvidence[0].oralEvidence,false);
  assert.equal(automaticAssessmentReference(typed.attempt),null);
});

test('同一句原声初判不充分时保留外部复核，通过复核后仍按原句测评',async()=>{
  const {view,attempt,calls,events}=await exercise(example,{
    proposal:{...positive,meaningUnderstood:undefined},
    review:accepted(example,[['thanks','Thank you'],['compliment','Your home looks lovely']])
  });
  assert.deepEqual(calls,['asr','understand','check','tts']);
  assert.equal(events.includes('start localEvidence'),false);
  assert.deepEqual(events.filter(e=>e.includes('localMiss')),['start localMissMeaningMissing','end localMissMeaningMissing']);
  assert.deepEqual(view.completedGoals,[id]);
  assert.equal(automaticAssessmentReference(attempt),example);
});

test('原句初判缺少含义确认时仍需复核，服务故障不能回退为自动过关',async()=>{
  const {view,attempt,calls}=await exercise(example,{proposal:{...positive,meaningUnderstood:undefined},review:null});
  assert.deepEqual(calls.slice(0,3),['asr','understand','check']);
  assert.equal(attempt.technicalError,'PROVIDER_FAILED');
  assert.deepEqual(view.completedGoals,[]);
  assert.equal(automaticAssessmentReference(attempt),null);
});
