import test from 'node:test';
import assert from 'node:assert/strict';
import {completionEvidence} from '../server/practice-results.mjs';
import {goalResultCounts,goalResultLabel} from '../public/practice-results.js';
import {familyPeriodSummary} from '../server/family-period-summary.mjs';
import {savedReview} from '../public/learning-review.js';
import {practiceError} from '../public/practice-errors.js';
import {microphoneError} from '../public/audio-capture.js';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createProvider} from '../server/providers.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';

const attempt=(id,extra={},evidence={})=>({id,transcript:'Hello',inputMode:'audio',goalEvidence:[{goalId:id,informationComplete:true,oralEvidence:true,unprompted:true,helpIds:[],...evidence}],...extra});
test('逐目标分类保留完成时证据，排除技术失败、文字和证据缺项，不由后续帮助推断',()=>{
  const goals=['independent','assisted','skipped','incomplete','text','missing'].map(id=>({id,labelZh:id}));
  const state={resultVersion:1,completedGoals:['independent','assisted','text','missing'],skipped:['skipped'],
    attempts:[attempt('independent'),attempt('assisted',{}, {unprompted:false,helpIds:['voice-help']}),attempt('incomplete',{technicalError:'ASR_SECRET'}),attempt('text',{inputMode:'text'}),attempt('missing',{}, {unprompted:undefined})],
    helpHistory:[{id:'late',target:'independent',kind:'voice'},{id:'voice-help',target:'assisted',kind:'voice'}]};
  const snapshot=structuredClone(state),result=completionEvidence(state,goals);
  assert.deepEqual(result.map(g=>g.result),['independent','assisted','skipped','incomplete','unverified','unverified']);
  assert.equal(result[3].evidence.length,0);assert.equal(goalResultLabel(result[1]),'求助后完成');assert.deepEqual(state,snapshot);
  assert.deepEqual(goalResultCounts(result),{independent:1,assisted:1,skipped:1,incomplete:1,unverified:2,legacy:0});
  delete state.resultVersion;const legacy=completionEvidence(state,goals);assert.ok(legacy.every(g=>g.result===undefined));assert.equal(goalResultCounts(legacy).legacy,6);
});

test('家长和学生回顾使用相同分类；周期只取最近整课且不公开原话与诊断',()=>{
  const now=Date.parse('2026-11-11T12:00:00Z'),goals=[{id:'a',labelZh:'问候'},{id:'b',labelZh:'告别'}];
  const evidence=completionEvidence({resultVersion:1,completedGoals:['a'],skipped:['b'],attempts:[attempt('a',{}, {unprompted:false,helpIds:['h']})]},goals);
  const row={task_id:'t',activity_id:'lesson',started_at:new Date(now-1000).toISOString(),goals:evidence,outcome:{spoken:1}};
  const result=familyPeriodSummary([{...row,started_at:new Date(now-2000).toISOString(),goals:[]},row,{...row,rehearsal:true,started_at:new Date(now).toISOString(),goals:[]}],[{id:'t',title:'做客'}],{days:7,now});
  assert.deepEqual(result.tasks[0].goalResults,savedReview({completionEvidence:evidence}).goalResults);
  assert.equal(result.tasks[0].goalResults.assisted,1);assert.equal(result.tasks[0].goalResults.skipped,1);
  assert.doesNotMatch(JSON.stringify(result),/Hello|transcript|technicalError|helpIds/);
});

test('录音和练习错误不透出供应商文本，权限与重录操作仍可辨认',()=>{
  const error=Object.assign(Error('ASR HTTP 503 internal-token'),{code:'ASR_FAILED',status:503});
  for(const purpose of ['help','review','record','load','action'])assert.doesNotMatch(practiceError(error,purpose),/ASR|HTTP|internal-token/);
  assert.doesNotMatch(microphoneError(error),/ASR|HTTP|internal-token/);
  assert.match(practiceError({status:403}),/返回练习列表/);assert.match(practiceError({status:401}),/重新登录/);
  assert.match(practiceError({code:'INVALID_AUDIO'}),/重新录/);assert.match(microphoneError({name:'NotAllowedError'}),/允许麦克风/);
});

test('真实引擎链中技术失败不影响独立性，语音求助后正式作答记为求助后完成',async()=>{
  for(const helped of [false,true]){
    const adapter=createOralCourse(visitingScene()),selected=adapter.forRole('guest'),goal=selected.definition.tasks.flatMap(t=>t.goals)[0];
    const store=createStore(),provider=createProvider({mode:'demo'});provider.mode='live';let fail=true;
    provider.transcribe=async(_,__,context)=>{if(context?.purpose==='tutor')return {text:'请帮帮我'};if(fail)throw Object.assign(Error('provider secret'),{code:'ASR_FAILED'});return {text:goal.help.example};};
    provider.answerTutor=async()=>({text:'可以参考提示，再回去试试。'});
    provider.synthesize=async()=>({bytes:Buffer.from(syntheticAudio.base64,'base64'),mimeType:'audio/wav'});
    provider.understandOralTask=provider.verifyOralUnderstanding=async()=>({intent:'answer',clarifyGoalId:null,meaningUnderstood:true,goalEvidence:[{goalId:goal.id,evidenceText:goal.help.example,speechAct:'description',targetExpression:true,meaningComplete:true,rolesConsistent:true}]});
    const engine=createEngine({store,courses:{get:()=>adapter},providerFactory:()=>provider});let view=await engine.createSession('s',{courseId:adapter.course.id,roleId:'guest',provider:'live'});
    const submit=()=>engine.submit('s',view.id,{audio:syntheticAudio,revision:view.revision,requestId:crypto.randomUUID()});
    view=await submit();assert.equal(view.completedGoals.length,0);assert.equal(store.get(view.id).unknownCount,0);
    assert.equal(store.get(view.id).privateAudits[0].errorCode,'ASR_FAILED');assert.doesNotMatch(view.response.text,/ASR|provider|识别服务/);
    if(helped)view=await engine.help('s',view.id,{kind:'voice',audio:syntheticAudio,revision:view.revision,requestId:crypto.randomUUID()});
    fail=false;view=await submit();const result=completionEvidence(store.get(view.id),[goal])[0];
    assert.equal(result.result,helped?'assisted':'independent');assert.equal(result.evidence.length,1);
  }
});
