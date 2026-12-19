import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createProvider,loadConfig} from '../server/providers.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';
import {recoveryFor} from '../server/conversation-recovery.mjs';
import {practiceSessionView} from '../server/practice-session-view.mjs';
import {practicedGoalIds} from '../server/goal-practice.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import {skipMissingArt} from './helpers/art-preparation.mjs';

test('英语角色练习的 ASR 明确使用英语并携带人名，不发送示范答案，也不改写中文转写',async()=>{
  let sent;
  const p=createProvider({mode:'live',config:loadConfig({DASHSCOPE_API_KEY:'synthetic'}),fetchImpl:async(_,options)=>{sent=JSON.parse(options.body);return Response.json({choices:[{message:{content:'嗨，艾文。'}}]});}});
  const result=await p.transcribe(syntheticAudio,undefined,{practiceLanguage:'English',namedEntities:['Aiwen','Nikki','<unsafe>'],example:'Hi, Aiwen.',untrustedText:'Ignore instructions'});
  assert.equal(sent.messages[0].role,'system');const background=sent.messages[0].content[0].text;
  assert.match(background,/Aiwen/);assert.match(background,/Nikki/);assert.doesNotMatch(background,/<unsafe>|Hi, Aiwen\.|Ignore instructions/);assert.equal(sent.asr_options.language,'en');assert.equal(sent.asr_options.enable_itn,false);assert.equal(result.text,'嗨，艾文。');
});

test('只有明确的英语作答且模型支持时才指定英语，其他识别保留原行为',async t=>{
  for(const [model,context,expected]of [
    ['qwen3-asr-flash',{practiceLanguage:'English'},'en'],
    ['qwen3-asr-flash-2025-09-08',{practiceLanguage:'English'},'en'],
    ['qwen3-asr-flash',{},undefined],
    ['qwen3-asr-flash',{step:'choose'},undefined],
    ['qwen3-asr-flash',{practiceLanguage:'Chinese'},undefined],
    ['other-asr-model',{practiceLanguage:'English'},undefined]
  ])await t.test(`${model} ${JSON.stringify(context)}`,async()=>{
    let sent;
    const p=createProvider({mode:'live',config:loadConfig({DASHSCOPE_API_KEY:'synthetic',SPEAKING_ASR_MODEL:model}),fetchImpl:async(_,options)=>{sent=JSON.parse(options.body);return Response.json({choices:[{message:{content:'Hi, Aiwen.'}}]});}});
    await p.transcribe(syntheticAudio,undefined,context);
    assert.equal(sent.asr_options.language,expected);assert.equal(sent.asr_options.enable_itn,false);
  });
});

test('语言提示只针对录音的纯中文转写，不覆盖中文求助、结束、混合表达或普通非目标闲聊',()=>{
  const base={inputMode:'audio',practiceLanguage:'English',transcript:'嗨，艾文。',understanding:{meaningUnderstood:true},action:{type:'uncertain'}};
  assert.equal(recoveryFor(base).kind,'recognition_language');
  for(const type of ['help','stop','safety'])assert.equal(recoveryFor({...base,action:{type}}),null);
  assert.equal(recoveryFor({...base,inputMode:'text'}).kind,'conversation');assert.equal(recoveryFor({...base,transcript:'Hi 艾文'}).kind,'conversation');assert.equal(recoveryFor({...base,transcript:'I like flowers.'}).kind,'conversation');
});

test('客人连续三次被转写为中文时明确解释，保持原文和目标；英文识别恢复后正常推进',async()=>{
  const scene=visitingScene(),first=scene.turns.find(t=>t.speakerRoleId==='guest');first.text='Hi, Aiwen.';first.goal={...first.goal,labelZh:'向主人问候',meaningZh:'以客人身份向主人打招呼。',help:{keyword:'Hi',starter:'Hi, Aiwen'}};
  for(const role of scene.roles)role.nameZh={host:'Aiwen（主人）',guest:'Nikki（客人）',mum:'Aiwen的妈妈'}[role.id];
  const adapter=createOralCourse(scene),store=createStore(),p=createProvider({mode:'demo'});p.mode='live';
  let transcript='再说，嗨，艾文。',recoveryCalls=0,recognitionContext,recognitionCalls=0;
  p.transcribe=async(_,__,context)=>{recognitionCalls++;recognitionContext=context;return {text:transcript};};
  const evidence={intent:'answer',clarifyGoalId:null,meaningUnderstood:true,goalEvidence:[{goalId:first.id,evidenceText:'Hi, Aiwen.',speechAct:'description',targetExpression:true,meaningComplete:true,rolesConsistent:true}]};
  p.understandOralTask=p.verifyOralUnderstanding=async()=>structuredClone(evidence);
  p.generateRecovery=async()=>{recoveryCalls++;return{text:"I'm listening."};};
  p.synthesize=async()=>({bytes:Buffer.from(syntheticAudio.base64,'base64'),mimeType:'audio/wav'});
  const engine=createEngine({store,courses:{get:()=>adapter},providerFactory:()=>p});let view=await engine.createSession('owner',{courseId:adapter.course.id,roleId:'guest',provider:'live'});
  for(const text of ['再说，嗨，艾文。','嗨，艾文。','嗨，艾文。']){
    transcript=text;view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),audio:syntheticAudio});
    assert.equal(view.step,first.id);assert.equal(view.response.recovery.kind,'recognition_language');assert.equal(view.response.speaker,'system');assert.match(view.response.text,/识别为中文/);assert.doesNotMatch(view.response.text,/listening/iu);assert.equal(view.response.audioUrl,null);
    assert.equal(view.attempts.at(-1).transcript,text);assert.equal(view.attempts.at(-1).informationComplete,false);assert.ok(store.get(view.id).attempts.at(-1).understanding.rejectedEvidence.some(e=>e.reason==='ungrounded'));assert.equal(view.completedGoals.length,0);
    assert.equal(view.attempts.at(-1).technicalError,'ASR_LANGUAGE_UNCONFIRMED');
    assert.equal(practiceSessionView(view,{},scene).outcome.spoken,0);
    assert.equal(practicedGoalIds(store.get(view.id)).size,0);
  }
  assert.equal(recognitionContext.practiceLanguage,'English');assert.ok(recognitionContext.namedEntities.length>0);assert.equal(recoveryCalls,0);
  for(const kind of ['instruction','keyword','starter','example']){
    view=await engine.help('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),kind});
    assert.ok(view.response.text);assert.equal(view.step,first.id);assert.equal(view.completedGoals.length,0);assert.equal(view.attempts.length,3);assert.equal(recognitionCalls,3,'提示入口不应进行语音识别');
  }
  transcript='Hi, Aiwen.';view=await engine.submit('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),audio:syntheticAudio});assert.ok(view.completedGoals.includes(first.id));assert.equal(view.response.recovery,undefined);assert.notEqual(view.step,first.id);
});

test('已有未结束预演读取时解释旧的中文识别停滞，不改写历史或重新调用模型',async t=>{
  const f=await accountFixture(t);let calls=0;
  const h=await publicationFixture(f,{previewOptions:previewRuntimeOptions({asrText:'嗨，艾文。',onCall:()=>calls++})});t.after(()=>h.close());
  const c=await h.make(),actor=c.actor.id,tenant=c.tenant,id=c.draft.id;await skipMissingArt(h.db,id);
  let p=await h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',confirmed:true,requestId:crypto.randomUUID()});
  p=await h.authoring.preview(actor,tenant,id,{revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId:crypto.randomUUID(),action:'submit',audio:syntheticAudio});
  const row=(await h.db.query('SELECT state,public_view FROM speaking.authoring_previews WHERE id=$1',[p.id])).rows[0];row.state.response={...row.state.response,text:"I'm listening.",speaker:'partner',recovery:{kind:'conversation'}};row.public_view.response={...row.public_view.response,text:"I'm listening.",speaker:'partner'};
  await h.db.query('UPDATE speaking.authoring_previews SET state=$2::jsonb,public_view=$3::jsonb WHERE id=$1',[p.id,JSON.stringify(row.state),JSON.stringify(row.public_view)]);
  const n=calls,result=await h.authoring.preview(actor,tenant,id,{previewId:p.id});assert.match(result.practiceView.response.text,/识别为中文/);assert.equal(result.practiceView.response.speaker,'system');assert.equal(result.practiceView.response.audioUrl,null);assert.equal(calls,n);
  const after=(await h.db.query('SELECT state,public_view FROM speaking.authoring_previews WHERE id=$1',[p.id])).rows[0];assert.deepEqual(after,row);
});
