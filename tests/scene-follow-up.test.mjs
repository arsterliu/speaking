import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine} from '../server/engine.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider, loadConfig} from '../server/providers.mjs';
import {createStore} from '../server/store.mjs';
import {completionEvidence} from '../server/practice-results.mjs';
import {currentFollowUp,partnerQuestion} from '../server/scene-follow-up.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';

const id = 'arrival-2';
function course() {
  const pkg = visitingScene();
  const turn = pkg.turns.find(t => t.id === id);
  turn.goal.practice = arrivalPractice();
  turn.goal.meaningZh = '感谢欢迎并称赞主人的家。';
  return createOralCourse(pkg).forRole('guest');
}

function live(outputs) {
  const calls = [];
  const provider = createProvider({mode:'live',config:loadConfig({SPEAKING_TEXT_API_KEY:'fixture'}),
    fetchImpl:async (_,options) => {
      const body = JSON.parse(options.body);
      calls.push({system:body.messages[0].content, data:JSON.parse(body.messages.at(-1).content)});
      assert.ok(outputs.length,'不增加额外判定轮次');
      return Response.json({choices:[{message:{content:JSON.stringify(outputs.shift())}}]});
    }});
  // Deliberately fail speech synthesis. The question should still be usable.
  provider.synthesize = async () => {throw new Error('offline');};
  return {provider,calls};
}

async function practice(provider = createProvider({mode:'demo'}), mode = 'fixed') {
  const adapter = course(), store = createStore();
  let transcript;
  provider.transcribe = async () => ({text:transcript});
  const engine = createEngine({store,courses:{get:()=>adapter},providerFactory:()=>provider});
  let view = await engine.createSession('owner',{courseId:adapter.course.id,roleId:'guest',provider:provider.mode,mode});
  const act = async (op,extra={}) => {
    view = await engine[op]('owner',view.id,{revision:view.revision,requestId:crypto.randomUUID(),...extra});
    return view;
  };
  return {act, adapter, state:()=>store.get(view.id), say(text,input='audio') {
    transcript = text;
    return act('submit',input === 'audio' ? {audio:syntheticAudio} : {text});
  }};
}

const partialText = 'I really appreciate the welcome!';
const extraText = 'Your place is so cozy!';
const followUp = {goalId:id,missingPointId:'compliment',cue:'place',evidenceText:partialText};
const initial = {intent:'answer',goalIds:[],clarifyGoalId:null,targetExpression:false,followUp};
const reviewed = {intent:'answer',goalEvidence:[],clarifyGoalId:null,
  followUp:{...followUp,rolesConsistent:true,conceptEvidence:[{conceptId:'thanks',evidenceText:'really appreciate the welcome'}]}};
const complete = {intent:'answer',goalIds:[id],clarifyGoalId:null,targetExpression:true,usesFollowUp:true};
const confirmed = {intent:'answer',clarifyGoalId:null,usesFollowUp:true,goalEvidence:[{
  goalId:id,speechAct:'description',evidenceText:extraText,meaningComplete:true,rolesConsistent:true,targetExpression:true,
  conceptEvidence:[{conceptId:'compliment',evidenceText:'Your place is so cozy'}]}]};

for (const mode of ['fixed','dynamic']) test(`${mode} 同义表达缺一项时按实际角色追问，补答单独取证，保留前后文，合成失败仍可继续`, async () => {
  const {provider,calls} = live([initial,reviewed,complete,confirmed]);
  const {say,state,adapter} = await practice(provider,mode);
  const first = await say(partialText);
  assert.equal(first.canContinueAnswer,true);
  assert.equal(first.canFocusHint,true);
  assert.equal(first.response.recovery.kind,'scene_follow_up');
  assert.equal(first.response.text,'How do you like it here?');
  assert.equal(first.response.audioUnavailableReason,'recovery_audio_unavailable');
  assert.equal(first.response.speaker,'partner');
  assert.equal(first.response.dialogue.speakerRoleId,'host');
  assert.equal(first.step,id);
  assert.equal(first.helpHistory.length,0);
  assert.equal(first.attempts[0].informationComplete,false);
  assert.doesNotMatch(JSON.stringify(first),/missingPointId|compliment|What a beautiful house/u);
  const second = await say(extraText);
  assert.equal(second.canContinueAnswer,undefined);
  assert.deepEqual(second.completedGoals,[id]);
  assert.equal(second.attempts[1].goalEvidence[0].priorAttemptId,first.attempts[0].id);
  assert.equal(second.attempts[1].goalEvidence[0].evidenceText,extraText);
  assert.deepEqual(second.attempts.map(a=>a.transcript),[partialText,extraText]);
  assert.equal(second.attempts[1].oralEvidence,true);
  assert.equal(second.attempts[1].unprompted,false);
  assert.equal(completionEvidence(state(),[{id}])[0].result,'assisted');
  assert.equal(calls.length,4);
  for (const call of calls.slice(0,2)) {
    assert.match(call.system,/missingPointId/u);
    assert.equal(call.data.context.followUp,undefined);
  }
  for (const call of calls.slice(2)) {
    assert.match(call.system,/usesFollowUp/u);
    assert.match(call.system,/context\.followUp\.previousText/u);
    assert.doesNotMatch(call.system,/Evaluate ONLY the learner text|仅判断 learnerText 实际表达的含义/u);
    assert.doesNotMatch(call.system,/really appreciate the welcome/iu);
    assert.equal(call.data.text ?? call.data.learnerText,extraText);
    assert.deepEqual(call.data.context.followUp,{goalId:id,missingPointId:'compliment',
      previousText:partialText,question:first.response.text});
    assert.doesNotMatch(JSON.stringify(call.data),/What a beautiful house|别忘了先感谢|garden-flowers/u);
  }
  const lines = adapter.context(state()).recentDialogue.map(m=>m.text);
  assert.deepEqual(lines.slice(-4),[partialText,first.response.text,extraText,second.response.text]);
});

test('仅同一目标、同一要点及有据可查的双判才触发追问，模型不能自写伙伴台词', async () => {
  const adapter = course(), context = adapter.context(adapter.initialState());
  for (const patch of [null,{cue:'Do you like our home?'},{cue:'feeling'},{goalId:'arrival-4'},{missingPointId:'other'},
    {rolesConsistent:false},{evidenceText:'I am grateful.'},{conceptEvidence:[]},
    {conceptEvidence:[{conceptId:'thanks',evidenceText:'Welcome everyone'}]}]) {
    const {provider} = live([initial,{...reviewed,followUp:patch && {...reviewed.followUp,...patch}}]);
    const input = {text:partialText,context};
    const proposal = await provider.understandOralTask(input);
    const result = await provider.verifyOralUnderstanding({...input,proposal});
    assert.equal(result.followUp,undefined);
    assert.deepEqual(result.goalIds,[]);
  }
});

test('离线分句和两次模型判断使用同一追问方向，学生请教、提议、回应、报告感受和解释原因互不替代', async () => {
  const adapter = course();
  const demo = createProvider({mode:'demo'});
  for (const [labelZh,text,answer,cue,wrongCue] of [
    ['向同伴请求建议',"I can't keep up in class.",'What can I do?','advice','idea'],
    ['表达自己的沮丧感受','I keep missing the bus.','I feel upset.','feeling','reason'],
    ['说明自己沮丧的原因','I feel upset.','I missed the bus.','reason','feeling'],
    ['说明向对方求助的原因','Could you give me a ride?','My bike broke down.','reason','advice'],
    ['礼貌提议先做什么','The path is icy.',"Let's clear it first.",'first','next'],
    ['建议接下来做什么','The path is clear.',"Let's move the bikes next.",'next','first'],
    ['说明得到帮助的效果','A neighbor lent me a bike.','I got to class on time.','result','event'],
    ['回应后追问对方的感受','That sounds difficult.','How did you feel?','question','feeling'],
    ['说明自己遇到的困难','Can I ask for some advice?', "I can't follow the story.",'problem','advice'],
  ]) {
    const context = adapter.context(adapter.initialState());
    const goal = context.goals[0];
    goal.requiredPoints = [{id:'other',labelZh:'已表达的部分',terms:[text]}, {id:'missing',labelZh,terms:[answer]}];
    goal.demoRules = goal.demoFullRules = [{exact:text+' '+answer}];
    goal.expectedIntent = answer.endsWith('?') ? 'question' : 'answer';
    const input = {text,context};
    const proposal = await demo.understandOralTask(input);
    assert.equal(proposal.followUp?.cue,cue,labelZh);
    const pending = {...proposal.followUp,previousText:text,question:partnerQuestion(proposal.followUp)};
    const reply = await demo.understandOralTask({text:answer,context:{...context,followUp:pending}});
    assert.equal(reply.usesFollowUp,true,labelZh);
    assert.deepEqual(reply.goalIds,[id]);
    for (const choice of [cue,wrongCue]) {
      const item = {...proposal.followUp,cue:choice};
      const {provider,calls} = live([{...initial,followUp:item},{...reviewed,followUp:{
        ...item,rolesConsistent:true,conceptEvidence:[{conceptId:'other',evidenceText:text}]}}]);
      const first = await provider.understandOralTask(input);
      const result = await provider.verifyOralUnderstanding({...input,proposal:first});
      assert.equal(result.followUp?.cue,choice === cue ? cue : undefined,labelZh);
      assert.deepEqual(result.goalIds,[]);
      assert.ok(calls.every(call => call.system.includes(JSON.stringify({missing:[cue]}))));
    }
  }
});

test('双方都选错问题、只说 Yes、已经表达缺项或复核员又引用缺项时不追问', async () => {
  const adapter = course();
  const context = adapter.context(adapter.initialState());
  for (const [text,part,citations] of [
    [partialText,{cue:'feeling'}],
    ['Yes!',{evidenceText:'Yes'},[{conceptId:'thanks',evidenceText:'Yes'}]],
    ['Sure. Yes!',{evidenceText:'Sure. Yes!'},[{conceptId:'thanks',evidenceText:'Sure'}]],
    [partialText+' What a beautiful house!',{}],
    [partialText+' '+extraText,{},[...reviewed.followUp.conceptEvidence,{conceptId:'compliment',evidenceText:extraText}]],
    [extraText,{missingPointId:'thanks',cue:'opinion',evidenceText:extraText},[{conceptId:'compliment',evidenceText:extraText}]],
  ]) {
    const item = {...followUp,...part};
    const {provider} = live([{...initial,followUp:item},{...reviewed,followUp:{
      ...item,rolesConsistent:true,conceptEvidence:citations ?? reviewed.followUp.conceptEvidence}}]);
    const proposal = await provider.understandOralTask({text,context});
    const result = await provider.verifyOralUnderstanding({text,context,proposal});
    assert.equal(result.followUp,undefined,text);
    assert.deepEqual(result.goalIds,[]);
  }
});

test('只有表达要点的课也不能截掉否定冒充提议，同时允许否定形式的理由和邀请', async () => {
  const adapter = course();
  const context = adapter.context(adapter.initialState());
  context.goals[0].requiredPoints = [
    {id:'suggest',labelZh:'建议换一辆车',terms:['take another bus']},
    {id:'why',labelZh:'说明理由',terms:['no seats left']},
  ];
  for (const [text,evidenceText,conceptId,cue] of [
    ["Don't take another bus.",'take another bus','suggest',undefined],
    ["Why don't we take another bus?",'take another bus','suggest','reason'],
    ['There are no seats left.','no seats left','why','idea'],
  ]) {
    const item = {goalId:id,missingPointId:conceptId === 'why' ? 'suggest' : 'why',
      cue:conceptId === 'why' ? 'idea' : 'reason',evidenceText};
    const {provider} = live([{...initial,followUp:item},{...reviewed,followUp:{
      ...item,rolesConsistent:true,conceptEvidence:[{conceptId,evidenceText}]}}]);
    const proposal = await provider.understandOralTask({text,context});
    const result = await provider.verifyOralUnderstanding({text,context,proposal});
    assert.equal(result.followUp?.cue,cue,text);
    assert.deepEqual(result.goalIds,[]);
  }
});

test('不在错误角色上发起追问，损坏的追问或错位的补答不能沿用首轮', async () => {
  const adapter = course();
  const context = adapter.context(adapter.initialState());
  const demo = createProvider({mode:'demo'});
  const text = 'Thank you!';
  const wrongSpeaker = {...context,learnerDialogue:{...context.learnerDialogue,speakerRoleId:'host'}};
  assert.equal((await demo.understandOralTask({text,context:wrongSpeaker})).followUp,undefined);
  const pending = {...followUp,previousText:text,question:partnerQuestion(followUp)};
  for (const error of [{goalId:'other'},{missingPointId:'thanks'}]) {
    const result = await demo.understandOralTask({text:'Your home looks lovely.',context:{...context,followUp:{...pending,...error}}});
    assert.deepEqual(result.goalIds,[]);
  }
  const invalid = {target:id,transcript:text,understanding:{followUp:{...followUp,cue:'unknown'}},
    response:{recovery:{kind:'scene_follow_up'},speaker:'partner'}};
  assert.equal(currentFollowUp({attempts:[invalid],status:'active',step:id}),null);
});

test('旧课按目标含义保留双判，配置了提议时不得截掉首轮否定后再借补答通过', async () => {
  const adapter = course();
  const context = adapter.context(adapter.initialState());
  const goal = context.goals[0];
  delete goal.requiredPoints;
  const part = {...followUp,missingPointId:'meaning'};
  const first = {...initial,followUp:part};
  const second = {...reviewed,followUp:{...part,rolesConsistent:true}};
  const {provider} = live([first,second,complete,confirmed]);
  const proposal = await provider.understandOralTask({text:partialText,context});
  const result = await provider.verifyOralUnderstanding({text:partialText,context,proposal});
  assert.equal(result.followUp.cue,'place');
  const next = {...context,followUp:{...part,previousText:partialText,question:'How do you like it here?'}};
  const answer = await provider.understandOralTask({text:extraText,context:next});
  const checked = await provider.verifyOralUnderstanding({text:extraText,context:next,proposal:answer});
  assert.deepEqual(checked.goalIds,[id]);
  goal.completionCheck={speechAct:'proposal',concepts:[{id:'visit',terms:['visit the gallery']},{id:'reason',terms:['close by']}]};
  const negative = 'Do not visit the gallery.';
  const item = {goalId:id,cue:'reason',missingPointId:'reason',evidenceText:'visit the gallery'};
  const denial = live([{...initial,followUp:item},{...reviewed,followUp:{...item,rolesConsistent:true}}]).provider;
  const input = {text:negative,context};
  const suggested = await denial.understandOralTask(input);
  const rejected = await denial.verifyOralUnderstanding({...input,proposal:suggested});
  assert.equal(rejected.followUp,undefined);
});

test('不借用伙伴问题和前一句补写证据，拒绝重复、空泛接受、角色冲突以及两次判断分歧', async () => {
  for (const [text,change,flags] of [
    [extraText,{evidenceText:partialText}], [extraText,{evidenceText:'How do you like it here?'}],
    [partialText,{}], ['Yes!',{}], [extraText,{rolesConsistent:false}], [extraText,{}, {usesFollowUp:false}],
    [extraText,{conceptEvidence:[{conceptId:'compliment',evidenceText:'welcome'}]}],
  ]) {
    const evidence = {...confirmed.goalEvidence[0], evidenceText:text,
      conceptEvidence:[{conceptId:'compliment',evidenceText:text}],...change};
    const {provider} = live([initial,reviewed,complete,{...confirmed,goalEvidence:[evidence],...flags}]);
    const {say} = await practice(provider);
    await say(partialText);
    const view = await say(text);
    assert.equal(view.step,id);
    assert.equal(view.canContinueAnswer,undefined);
    assert.deepEqual(view.completedGoals,[]);
  }
});

test('补答只接最近一次有效追问，中文求助可返回，失败后、跳过后、技术失败后均不能沿用', async () => {
  const {say, act} = await practice();
  for (const text of ['Thank you! Your', 'Thank you! I do not like it.', 'Your home looks lovely.']) {
    assert.equal((await say(text)).canContinueAnswer,undefined);
  }
  await say('Thank you!');
  const hint = await act('help',{kind:'focus'});
  assert.equal(hint.canContinueAnswer,true);
  assert.equal(hint.response.text,arrivalPractice().points[1].hintZh);
  const bad = await say('No, thanks.');
  assert.equal(bad.canContinueAnswer,undefined);
  assert.equal((await say('Your home looks lovely.')).step,id);
  await say('Thank you!');
  const failure = await say(null);
  assert.ok(failure.attempts.at(-1).technicalError);
  assert.equal(failure.canContinueAnswer,undefined);
  assert.equal((await say('Your home looks lovely.')).step,id);
  await say('Thank you!');
  const skipped = await act('skip');
  assert.equal(skipped.canContinueAnswer,undefined);
  assert.equal(skipped.step,'arrival-4');
  assert.deepEqual(skipped.completedGoals,[]);
});

test('混合输入不记为口语完成，完整重说按当次证据判断，求助后补答保留求助记录', async () => {
  for (const [a,b] of [['audio','text'],['text','audio']]) {
    const {say,state} = await practice();
    await say('Thank you!',a);
    const view = await say('Your home looks lovely.',b);
    assert.equal(view.attempts[1].oralEvidence,false);
    assert.equal(completionEvidence(state(),[{id}])[0].result,'unverified');
  }
  const full = await practice();
  await full.say('Thank you!');
  const view = await full.say('Thanks! What a beautiful house!');
  assert.equal(view.attempts[1].goalEvidence[0].priorAttemptId,undefined);
  assert.equal(completionEvidence(full.state(),[{id}])[0].result,'independent');
  const prompted = await practice();
  await prompted.say('Thank you!');
  const hint = await prompted.act('help',{kind:'focus'});
  const done = await prompted.say('Your home looks lovely.');
  assert.deepEqual(done.attempts[1].helpIds,[hint.helpHistory[0].id]);
  assert.equal(completionEvidence(prompted.state(),[{id}])[0].result,'assisted');
});
