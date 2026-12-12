import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visitingFamilyProposal } from './helpers/scene-roles.mjs';
import { validateProposal } from '../server/authoring-contract.mjs';
import { createOralCourse } from '../server/oral-course.mjs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider } from '../server/providers.mjs';
import { authoringPrompt } from '../server/authoring-provider.mjs';
import { sceneRolePolicy } from '../server/scene-roles.mjs';
import { messageLabel } from '../public/practice-view.js';
import {restoreCurriculum} from '../server/learning-catalog.mjs';
import {courseRuntimeHash} from '../server/course-runtime.mjs';
import { restorePublishedActivities } from '../server/course-publication.mjs';
import { prepareGeneratedPackage } from '../server/platform-practice-texts.mjs';
import {practiceRoleCast,practiceSessionView} from '../server/practice-session-view.mjs';
import {practiceIdentity} from '../public/workspace-learning.js';

const validate = proposal => validateProposal(proposal, proposal.activities[0].package.sources, {generated:true});
const request = (session, extra={}) => ({revision:session.revision,requestId:crypto.randomUUID(),...extra});
function setup() {
  const proposal=validate(visitingFamilyProposal()), adapter=createOralCourse(proposal.activities[0].package);
  const store=createStore(),provider=createProvider({mode:'demo'}),courses={get:()=>adapter};
  const engine=createEngine({store,courses,providerFactory:()=>provider});
  return {proposal,adapter,engine,provider,store,courses};
}

test('共享角色区兼容一个AI扮演多人：展示全部伙伴、当前交流对象和结束后的实际交流人物',async()=>{
  const {adapter,engine}=setup(),cast=practiceRoleCast(adapter.definition);
  assert.deepEqual(cast.partners.map(r=>r.nameZh),['主人','妈妈']);assert.equal(cast.learner.nameZh,'客人');
  assert.ok(!JSON.stringify(cast).includes('爸爸'),'背景人物不能被展示为AI对话人物');
  let s=await engine.createSession('owner',{courseId:adapter.course.id});
  const display=()=>practiceIdentity(practiceSessionView(s,{id:s.id},adapter.definition));
  assert.deepEqual(display().partners.map(r=>r.nameZh),['主人','妈妈']);assert.equal(display().partnerRoleZh,'主人');
  s=await engine.submit('owner',s.id,request(s,{text:'Hello!'}));
  assert.equal(s.response.dialogue.speakerRoleId,'host','上句仍由主人介绍妈妈');
  assert.equal(display().partnerRoleZh,'妈妈','下一轮学生应对妈妈说话');assert.match(display().roleTransitionZh,/主人介绍/);
  assert.equal(display().learnerRoleZh,'客人');
  for(const text of ['Nice to meet you.','Where are you?'])s=await engine.submit('owner',s.id,request(s,{text}));
  assert.equal(s.status,'completed');assert.deepEqual(display().encounteredPartners.map(r=>r.nameZh),['主人','妈妈']);
  assert.equal(display().learnerRoleZh,'客人');assert.deepEqual(display().partners.map(r=>r.nameZh),['主人','妈妈']);
});

test('旧课包从实际任务提取AI人物，身份不统一时不推断固定学生角色',()=>{
  const pkg=visitingFamilyProposal().activities[0].package;delete pkg.rolePlan;
  assert.deepEqual(practiceRoleCast(pkg).partners.map(r=>r.nameZh),['主人','妈妈']);
  pkg.tasks[1].learnerRoleZh='妈妈';assert.equal(practiceRoleCast(pkg),null);
});
test('新制作必须声明人物方案，历史无人物方案的原稿仍可读取',()=>{
  const proposal=visitingFamilyProposal(),pkg=proposal.activities[0].package;
  assert.equal(validate(proposal).activities.length,1);
  delete pkg.rolePlan;
  assert.throws(()=>validate(proposal),e=>e.validationIssues.some(x=>x.path==='activities.0.package.rolePlan'));
  assert.doesNotThrow(()=>validateProposal(proposal,pkg.sources));
});
test('人物引用、学生身份和切换依据受到结构校验约束',()=>{
  for(const change of [
    p=>p.tasks[1].partnerRoleId='unknown',p=>p.tasks[1].partnerRoleId='dad',
    p=>p.tasks[1].learnerRoleZh='妈妈',p=>p.tasks[1].partnerRoleZh='主人',
    p=>p.tasks[1].roleTransitionZh='',p=>p.rolePlan.roles[2].kind='learner',
    p=>p.rolePlan.roles[2].id='host',p=>p.rolePlan.learnerRoleId='host',
  ]){
    const proposal=visitingFamilyProposal();change(proposal.activities[0].package);
    assert.throws(()=>validate(proposal),e=>e.validationIssues?.length>0);
  }
});

test('学生身份冲突给修复请求提供实际角色、固定角色和任务位置，不把换人误当作名称不同',()=>{
  const proposal=visitingFamilyProposal(),pkg=proposal.activities[0].package;
  pkg.tasks[1].learnerRoleZh='主人';
  assert.throws(()=>validate(proposal),error=>{
    const issue=error.validationIssues.find(x=>x.path.endsWith('tasks.1.learnerRoleZh'));
    assert.equal(issue.code,'LEARNER_ROLE_CHANGED');assert.equal(issue.taskIndex,1);
    assert.equal(issue.expectedRoleZh,'客人');assert.equal(issue.actualRoleZh,'主人');
    assert.equal(issue.learnerRoleId,'guest');assert.equal(issue.taskId,'meet-mum');
    assert.match(issue.summary,/固定.*客人.*主人/);return true;
  });
});
for(const mode of ['fixed','dynamic'])test(`${mode}：同一活动从主人切到妈妈，回复与历史保留真实人物归属`,async()=>{
  const {engine,adapter,provider,store,courses}=setup();let supplied;
  const generate=provider.generateOralTask;provider.generateOralTask=async input=>{supplied=input;return generate(input);};
  let s=await engine.createSession('owner',{courseId:adapter.course.id,mode});
  assert.equal(s.response.dialogue.speakerRoleId,'host');
  s=await engine.submit('owner',s.id,request(s,{text:'Hello!'}));
  assert.equal(s.response.text,'This is my mum.');
  assert.equal(s.response.dialogue.speakerRoleId,'host');
  assert.equal(s.taskView.partnerRoleId,'mum');
  assert.match(s.taskView.roleTransitionZh,/主人介绍/);
  if(mode==='dynamic'){assert.equal(supplied.action.dialogue.speakerRoleId,'host');assert.equal(supplied.next.dialogue.speakerRoleId,'mum');}
  s=await engine.submit('owner',s.id,request(s,{text:'Nice to meet you.'}));
  assert.equal(s.response.dialogue.speakerRoleId,'mum');assert.equal(s.response.text,'Nice to meet you, too.');
  const restored=createEngine({store,courses,providerFactory:()=>provider}).get('owner',s.id);
  assert.equal(restored.conversation[2].dialogue.speakerRoleId,'host');
  assert.equal(restored.conversation[3].dialogue.addresseeRoleId,'mum');
  assert.match(messageLabel(restored.conversation[2]),/^主人 → 客人$/);
  assert.match(messageLabel(restored.conversation[4]),/^妈妈 → 客人$/);
  s=await engine.submit('owner',s.id,request(s,{text:'Where are you?'}));
  assert.equal(s.status,'completed');assert.equal(s.response.dialogue.speakerRoleId,'mum');
  assert.equal(s.response.text,"I'm at home.");
  assert.ok(s.conversation.filter(m=>m.role==='user').every(m=>m.dialogue.speakerRoleId==='guest'));
});
test('独立复核拒绝错误人物回应时，回退及历史仍属于原说话者',async()=>{
  const {engine,adapter,provider}=setup();
  provider.generateOralTask=async()=>({text:'This is my mum.'});
  provider.checkOralTask=async()=>({ok:false,reason:'speaker_confusion'});
  let s=await engine.createSession('owner',{courseId:adapter.course.id,mode:'dynamic'});
  s=await engine.submit('owner',s.id,request(s,{text:'Hello!'}));
  assert.equal(s.response.source,'fallback');assert.equal(s.response.dialogue.speakerRoleId,'host');
  assert.equal(s.conversation.at(-1).dialogue.speakerRoleId,'host');
});
test('跳过、求助、停止分别保留目标人物和平台提示归属',async()=>{
  const {engine,adapter}=setup();let s=await engine.createSession('owner',{courseId:adapter.course.id});
  s=await engine.skip('owner',s.id,request(s));assert.equal(s.response.dialogue.speakerRoleId,'mum');
  s=await engine.help('owner',s.id,request(s,{kind:'example'}));assert.equal(s.response.dialogue.speakerRoleId,'platform');
  assert.equal(s.completedGoals.length,0);assert.match(messageLabel(s.conversation.at(-1)),/练习提示/);
  s=engine.stop('owner',s.id);assert.equal(s.response.dialogue.speakerRoleId,'platform');
});
test('各制作入口共用人物原则，允许回答目标的必要回应，不强拆多人故事',()=>{
  for(const input of [{},{workflow:'batch-scan'},{workflow:'batch-plan'}])for(const stage of ['understand','generate','review']){
    const prompt=authoringPrompt(stage,input);assert.ok(input.workflow?prompt.includes('学生在练习开始时选择一个人物'):prompt.includes(sceneRolePolicy));
    assert.doesNotMatch(prompt,/一次对话活动内双方角色应明确、前后一致|只制作学生与AI伙伴的一对一|回答目标 partnerReply=null/);
  }
  assert.match(authoringPrompt('generate'),/rolePlan/);
});
test('当前运行契约恢复原定义，退役哈希拒绝运行',()=>{
  const raw=JSON.parse(readFileSync(new URL('../fixtures/oral-config-example.json',import.meta.url),'utf8'));
  for(const pkg of [raw,prepareGeneratedPackage(raw)]){
    const adapter=createOralCourse(pkg),definition={kind:'oral',packageSource:JSON.stringify(pkg),runtimeHash:courseRuntimeHash};
    assert.deepEqual(restoreCurriculum({definition,course_key:adapter.course.id,engine_version:adapter.course.version}).definition,pkg);
    const snapshot={schemaVersion:'published-dialogue-course-v1',runtime:{hash:courseRuntimeHash,activities:[{id:'first',packageSource:definition.packageSource,courseKey:adapter.course.id,engineVersion:adapter.course.version}]}};
    assert.equal(restorePublishedActivities(snapshot)[0].adapter.course.version,adapter.course.version);
  }
  const pkg=validate(visitingFamilyProposal()).activities[0].package,adapter=createOralCourse(pkg);
  for(const runtimeHash of ['0460d04f719dc8caa00009d8a3f756de3f3384c2fd838ae7610e51f7cf137226','unknown'])assert.throws(()=>restoreCurriculum({definition:{kind:'oral',packageSource:JSON.stringify(pkg),runtimeHash},course_key:adapter.course.id,engine_version:adapter.course.version}),{code:'COURSE_VERSION_UNAVAILABLE'});
});
