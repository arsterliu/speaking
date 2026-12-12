import test from 'node:test';
import assert from 'node:assert/strict';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {validateProposal} from '../server/authoring-contract.mjs';
import {courseDialogueIssues,courseDialogueTraces} from '../server/course-dialogue-checks.mjs';
import {assessReview} from '../server/authoring-review-evidence.mjs';
import {workflowInput} from '../server/authoring-workflow.mjs';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import {visitingFamilyProposal} from './helpers/scene-roles.mjs';
import {restorePublishedActivities} from '../server/course-publication.mjs';
import {restoreCurriculum} from '../server/learning-catalog.mjs';
import {courseRuntimeHash} from '../server/course-runtime.mjs';
import {createOralCourse} from '../server/oral-course.mjs';

export function welcomeProposal(){
  const p=syntheticProposal(),pkg=p.activities[0].package,task=structuredClone(pkg.tasks[0]),goal=structuredClone(task.goals[0]);
  pkg.rolePlan={version:'scene-roles-v1',learnerRoleId:'host',roles:[{id:'host',nameZh:'主人',kind:'learner',relationshipZh:'接待客人的学生'},{id:'guest',nameZh:'客人',kind:'partner',relationshipZh:'来到主人家的朋友'}]};
  const base={...task,phase:'visit',learnerRoleZh:'主人',partnerRoleZh:'客人',partnerRoleId:'guest',roleTransitionZh:''};
  const makeGoal=(id,label,example,reply,intent='answer')=>({...structuredClone(goal),id,labelZh:label,meaningZh:label,expectedIntent:intent,partnerReply:reply,help:{instruction:label,keyword:example.split(' ')[0],starter:example.split(' ').slice(0,3).join(' '),example},demoRules:[{exact:example}],demoFullRules:[{exact:example}]});
  pkg.tasks=[{...base,id:'welcome',titleZh:'迎接客人',contextZh:'你作为主人，请客人进屋。',instructionZh:'欢迎客人。',entryText:'Hi!',continueText:'Thanks!',goals:[makeGoal('welcome-in','问好并请进','Welcome! Come on in, please.',null)]},
    {...base,id:'offer-drink',titleZh:'提供饮料',contextZh:'客人在客厅坐下，你作为主人询问客人想喝什么。',instructionZh:'向客人提供饮料。',entryText:'Can I get you a drink?',continueText:'Oh, yes, please. Thanks.',goals:[makeGoal('offer','提供饮料','Can I get you a drink?','Oh, yes, please. Thanks.','question'),makeGoal('choice','给出选择','Water or tea?','A cup of tea, please.','question')]}];
  pkg.outputVocabulary.push('welcome come on in please can get you a drink oh yes thanks water or tea cup of');
  p.samples=[{activityId:p.activities[0].id,kind:'normal',inputs:['Welcome! Come on in, please.','Can I get you a drink?','Water or tea?'],expected:'学生始终是主人，客人不能代说提供饮料的问句。'}];
  return p;
}

test('所有新建和修订课程都拒绝把学生目标句用作伙伴开场，并精确定位冲突',()=>{
  const p=welcomeProposal();
  for(const options of [{generated:true},{generated:true,existing:p,targetActivity:'first'}])assert.throws(()=>validateProposal(p,p.activities[0].package.sources,options),error=>error.validationIssues?.some(i=>i.path==='activities.0.package.tasks.1.entryText'));
});

test('真实确定性切换：欢迎完成后读取伙伴开场；修复后客人只回应，学生自己提出饮料请求',()=>{
  const p=welcomeProposal();
  assert.equal(courseDialogueTraces(p)[0].turns[2].text,'Can I get you a drink?');
  p.activities[0].package.tasks[1].entryText='Thanks!';
  const trace=courseDialogueTraces(p)[0].turns;
  assert.equal(trace[2].speaker,'客人');assert.equal(trace[2].text,'Thanks!');
  assert.equal(trace[3].speaker,'主人');assert.equal(trace[3].text,'Can I get you a drink?');
  assert.equal(trace[4].speaker,'客人');assert.equal(trace[4].text,'Oh, yes, please. Thanks.');
  assert.deepEqual(courseDialogueIssues(p),[]);
});

test('检查不依赖某个单元或drink字样，开场、继续引导、回应和澄清都会核对目标表达归属',()=>{
  for(const line of ['May I have a look?','Let me show you around.','These are for you.'])for(const field of ['entryText','continueText','reply','clarification']){
    const p=welcomeProposal(),task=p.activities[0].package.tasks[1];task.entryText='Thanks!';task.goals[0].help.example=line;
    if(field==='reply')task.goals[0].partnerReply=line;
    else if(field==='clarification')task.goals[0].clarification={prompt:line};else task[field]=line;
    const issues=courseDialogueIssues(p);assert.equal(issues.length,1);assert.equal(issues[0].quote,line);
    assert.equal(issues[0].severity,'blocking');assert.match(issues[0].path,/tasks\.1\./);
  }
  const p=welcomeProposal();p.activities[0].package.tasks[1].entryText='CAN I GET YOU A DRINK？！';assert.equal(courseDialogueIssues(p).length,1);
});

test('正常互相问候和礼貌回应不被误拦，人物切换轨迹仍按实际运行器归属',()=>{
  for(const phrase of ['Hello!','Good morning.','Nice to meet you.','Thanks!']){
    const p=welcomeProposal(),task=p.activities[0].package.tasks[0];p.activities[0].package.tasks[1].entryText='Thanks!';
    task.entryText=phrase;task.goals[0].help.example=phrase;assert.deepEqual(courseDialogueIssues(p),[]);
  }
  const trace=courseDialogueTraces(visitingFamilyProposal())[0].turns;
  assert.equal(trace[2].speaker,'主人');assert.equal(trace[2].text,'This is my mum.');
  assert.equal(trace[3].addressee,'妈妈');assert.equal(trace[4].speaker,'妈妈');
});

test('模型声称通过也无法盖过可定位的台词冲突，旧复核结论重新读取时同样受保护',()=>{
  const p=welcomeProposal();
  for(const review of [{ready:true,issues:[],summary:'旧检查通过'},{summary:'通过',findings:[]}]){
    const result=assessReview(review,p);assert.equal(result.ready,false);assert.equal(result.confirmed[0].path,'activities.0.package.tasks.1.entryText');
    assert.equal(result.confirmed[0].quote,'Can I get you a drink?');assert.equal(result.unverified.length,0);
  }
  const input=workflowInput({}, {},{generate:p},'review');
  assert.deepEqual(input.dialogueTraces,courseDialogueTraces(p));assert.equal(input.dialogueTraces[0].turns[2].path,'tasks.1.entryText');
});

test('已发布快照沿用同一归属检查，学生端不能继续运行存在冲突的旧课',()=>{
  const p=welcomeProposal(),pkg=p.activities[0].package,adapter=createOralCourse(pkg);
  const snapshot={schemaVersion:'published-dialogue-course-v1',runtime:{hash:courseRuntimeHash,activities:[{id:'first',packageSource:JSON.stringify(pkg),courseKey:adapter.course.id,engineVersion:adapter.course.version}]}};
  assert.throws(()=>restorePublishedActivities(snapshot),{code:'CONTENT_DIALOGUE_INVALID'});
  assert.throws(()=>restoreCurriculum({definition:{kind:'oral',runtimeHash:courseRuntimeHash,packageSource:JSON.stringify(pkg)},course_key:adapter.course.id,engine_version:adapter.course.version}),{code:'COURSE_DIALOGUE_INVALID'});
  pkg.tasks[1].entryText='Thanks!';const fixed=createOralCourse(pkg);snapshot.runtime.activities[0]={id:'first',packageSource:JSON.stringify(pkg),courseKey:fixed.course.id,engineVersion:fixed.course.version};
  assert.equal(restorePublishedActivities(snapshot)[0].adapter.course.id,fixed.course.id);
});

test('存量冲突稿不能消耗预演服务或提交审核，已有缓存不再展示成可继续的正确对话',async t=>{
  const f=await accountFixture(t);let calls=0;
  const h=await publicationFixture(f,{previewOptions:previewRuntimeOptions({onCall:()=>calls++})});t.after(()=>h.close());
  const c=await h.make({actor:f.platform,tenant:null,shared:true}),id=c.draft.id;
  const {skipMissingArt}=await import('./helpers/art-preparation.mjs');await skipMissingArt(h.db,id);
  const preview=await h.authoring.preview(f.platform.id,null,id,{revision:1,activityId:'first',confirmed:true,requestId:crypto.randomUUID()});
  const mediaId=preview.practiceView.response.audioUrl.split('/').at(-1);
  const before=calls,p=welcomeProposal();p.activities[0].package.sources=c.draft.proposal.activities[0].package.sources;
  await f.database.query('UPDATE speaking.authoring_revisions SET proposal=$2::jsonb WHERE draft_id=$1',[id,JSON.stringify(p)]);
  const d=await h.authoring.getDraft(f.platform.id,null,id);assert.equal(d.review.ready,false);assert.ok(d.review.confirmed.length);
  const ready=await h.authoring.previewStatus(f.platform.id,null,id);assert.equal(ready.ready,false);assert.ok(ready.contentIssues.length);
  await assert.rejects(h.authoring.preview(f.platform.id,null,id,{revision:1,activityId:'first',confirmed:true,requestId:crypto.randomUUID()}),{code:'COURSE_DIALOGUE_INVALID'});
  await assert.rejects(h.authoring.preview(f.platform.id,null,id,{revision:1,activityId:'first',previewId:preview.id,action:'access'}),{code:'COURSE_DIALOGUE_INVALID'});
  await assert.rejects(h.authoring.previewMedia(f.platform.id,null,id,preview.id,mediaId),{code:'COURSE_DIALOGUE_INVALID'});
  const saved=await h.authoring.preview(f.platform.id,null,id,{previewId:preview.id});assert.equal(saved.status,'stopped');assert.equal(saved.practiceView.response.speaker,'system');assert.equal(saved.practiceView.response.audioUrl,null);
  await assert.rejects(h.publication.submit(f.platform.id,null,id,h.submission(1)),{code:'AUTHORING_INVALID'});assert.equal(calls,before);
});
