import test from 'node:test';
import assert from 'node:assert/strict';
import {authoringPrompt, callAuthoringModel} from '../server/authoring-provider.mjs';
import {advanceWorkflow, validateWorkflowStage, workflowInput} from '../server/authoring-workflow.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {practiceTargets,practiceSummary,assertPracticeOnly} from '../server/authoring-practice.mjs';

const requirements={courseFormat:'complete-scene-v1'};
const source={sources:visitingScene().sources};
const practiceOf=proposal=>proposal.activities[0].package.turns[1].goal.practice;

function proposalFor(scene) {
  return {schemaVersion:'course-proposal-v1',title:scene.title,description:scene.description,objectives:['在朋友家做客'],
    learnerNotes:'能进行简单问候',assumptions:[],activities:[{id:'first',title:scene.title,type:'dialogue',minutes:10,prerequisites:[],package:scene}],
    samples:scene.roles.filter(role=>role.playable).map(role=>({activityId:'first',roleId:role.id,kind:'normal',
      inputs:scene.turns.filter(turn=>turn.speakerRoleId===role.id).map(turn=>turn.text),expected:'按自己的身份完成交流。'}))};
}

// Validate the actual in-prompt example, not a separate copy of the contract.
function sceneFrom(prompt) {
  const match=prompt.match(/\{"schemaVersion":"oral-scene-package-v1",.*\}/u);
  assert.ok(match,'完整情境示例必须可按 JSON 读取');
  return JSON.parse(match[0]);
}

const auto={...requirements,practiceMode:'auto'};
const fill={...requirements,practiceMode:'fill'};
const planFor=proposal=>practiceTargets(proposal).map(({activityId,turnId})=>({activityId,turnId,skipReason:'context'}));
const generate=(data,settings,outputs={})=>validateWorkflowStage('generate',data,source.sources,outputs,null,settings);

test('新课与补齐都约束细节漂移，补齐的生成指令只要求返回目标清单',()=>{
  for(const settings of [auto,fill]){
    const prompt=authoringPrompt('generate',{requirements:settings});
    assert.match(prompt,/labelZh、hintZh 和 alternatives/);
    assert.match(prompt,/所属关系、数量、目的地/);
    if(settings===fill){
      assert.match(prompt,/只输出 .*practicePlan/);
      assert.doesNotMatch(prompt,/输出完整课程结构|生成完整课程 \{/);
    }
  }
});

test('新课每个可选角色的目标都须配置或说明，跳过清单仅传给审核，不进入课程',()=>{
  const prompt=authoringPrompt('generate',workflowInput(source,auto,{},'generate'));
  assert.match(prompt,/逐一分析每个可选角色/);
  assert.match(prompt,/practicePlan/);
  const course=proposalFor(sceneFrom(prompt));
  const plan=planFor(course);
  const data={...course,practicePlan:plan};
  assert.throws(()=>generate(course,auto),/遗漏/);
  assert.throws(()=>generate({...course,practicePlan:plan.slice(1)},auto),/arrival-1/);
  assert.throws(()=>generate({...course,practicePlan:[plan[1],...plan.slice(1)]},auto),/重复/);
  const checked=generate(data,auto);
  const result=advanceWorkflow('generate',checked).outputs;
  assert.equal(Object.hasOwn(result.generate,'practicePlan'),false);
  assert.deepEqual(result.practicePlan,plan);
  assert.equal(practiceSummary(result.generate,result).configured,1);
  const review=workflowInput(source,auto,result,'review');
  assert.match(authoringPrompt('review',review),/错过可独立验证的关键含义/);
  assert.deepEqual(review.practicePlan,plan);
  assert.ok(practiceOf(review.proposal).points.length);
  assert.deepEqual(generate(checked,auto),checked,'恢复时重新校验已保存的候选');
});

test('审核认定错跳的目标能自动返修，独立核实能看到最新处理理由',()=>{
  const course=proposalFor(visitingScene()),plan=planFor(course);
  const first=advanceWorkflow('generate',generate({...course,practicePlan:plan},auto)).outputs;
  const finding={category:'goal',severity:'blocking',path:'activities.0.package.turns.1.goal.meaningZh',
    quote:'回应欢迎并称赞',problem:'可分别表达的含义没有配置',impact:'影响追问',suggestion:'拆分两个含义'};
  const result=validateWorkflowStage('review',{summary:'核对目标',findings:[finding]},source.sources,first);
  const next=advanceWorkflow('review',result,first);
  assert.equal(next.stage,'generate');
  const retry=workflowInput(source,auto,next.outputs,'generate');
  assert.equal(retry.machineReview.findings[0].quote,finding.quote);
  const fixed=proposalFor(sceneFrom(authoringPrompt('generate',retry)));
  const latest=advanceWorkflow('generate',generate({...fixed,practicePlan:planFor(fixed)},auto,next.outputs),next.outputs).outputs;
  const independent=workflowInput(source,auto,{...latest,reviewVerification:true},'review');
  assert.ok(practiceOf(independent.proposal));
  assert.equal(independent.practicePlan.some(p=>p.turnId==='arrival-2'),false);
  assert.equal(independent.machineReview,undefined);
});

test('补齐拒绝越界、覆盖旧练习、增加变式或删除原条件，复核前后课稿仍受保护',()=>{
  const base=proposalFor(sceneFrom(authoringPrompt('generate',{requirements})));
  const plan=planFor(base),input=workflowInput(source,fill,{base},'generate');
  assert.match(authoringPrompt('generate',input),/不要返回课程/);
  assert.equal(input.practiceTargets.some(t=>t.turnId==='arrival-2'),false);
  const check=practicePlan=>generate({practicePlan},fill,{base});
  for(const change of [
    {turnId:'arrival-2'}, {activityId:'outside'}, {skipReason:'free'}, {text:'overwritten'},
    {practice:practiceOf(base),skipReason:undefined}, {practice:{},skipReason:'open'}
  ])assert.throws(()=>check([{...plan[0],...change},...plan.slice(1)]),{code:'AUTHORING_INVALID'});
  assert.throws(()=>generate({title:'change',practicePlan:plan},fill,{base}),{code:'AUTHORING_INVALID'});
  assert.throws(()=>check([{activityId:'first',turnId:plan[0].turnId,practice:practiceOf(base)},...plan.slice(1)]),
    /不支持的字段/);
  const changed=structuredClone(base);
  practiceOf(changed).points[0].hintZh='未经允许的替换';
  assert.throws(()=>assertPracticeOnly(base,changed),{code:'AUTHORING_CHANGED'});
  base.activities[0].package.turns[0].goal.completionCheck={concepts:[{id:'original'}]};
  assert.throws(()=>check(plan),/原概念编号/);
});

test('制作提示示例从生成到机审保留逐项要点、替代说法与变式，核实引文后再提供给修订',async()=>{
  const invoke=(purpose,input,respond)=>callAuthoringModel({
    purpose,input,connection:{protocol:'codex',model:'fixture'},
    codexInvoke:async({system,input})=>({data:respond(system,input)}),
    fetchImpl:()=>assert.fail('合成制作不调用真实服务')
  });
  const generated=await invoke('generate',workflowInput(source,requirements,{},'generate'),system=>{
    assert.match(system,/主动选择少量/);
    assert.match(system,/保留未涉及的 practice/);
    return proposalFor(sceneFrom(system));
  });
  const generate=validateWorkflowStage('generate',generated.data,source.sources,{},undefined,requirements);
  const practice=practiceOf(generate);
  assert.ok(practice.alternatives.length);
  assert.deepEqual(practice.variation.points.map(p=>p.id),practice.points.map(p=>p.id));
  const reviewInput=workflowInput(source,requirements,{generate},'review');
  assert.deepEqual(practiceOf(reviewInput.proposal),practice);
  assert.ok(!JSON.stringify(reviewInput.dialogueTraces).includes(practice.variation.example));
  const reviewed=await invoke('review',reviewInput,(system,input)=>{
    assert.match(system,/逐条检查 alternatives/);
    assert.match(system,/未配置 practice 或 variation 本身不构成缺陷/);
    assert.ok(!system.includes(practice.variation.example));
    const finding={category:'goal',severity:'blocking',path:'activities.0.package.turns.1.goal.practice.variation.points.0.terms.0',
      quote:practiceOf(input.proposal).variation.points[0].terms[0],problem:'合成要点问题',impact:'核对表达',suggestion:'核对当前词组。'};
    return {summary:'仅验证引文传递。',findings:[finding,{...finding,quote:'invented text'}]};
  });
  const review=validateWorkflowStage('review',reviewed.data,source.sources,{generate});
  assert.equal(review.confirmed.length,1);
  assert.equal(review.unverified.length,1);
  const repair=advanceWorkflow('review',review,{generate});
  const next=workflowInput(source,requirements,repair.outputs,'generate');
  assert.deepEqual(practiceOf(next.existing),practice);
  assert.deepEqual(next.machineReview.findings,review.confirmed);
  const independent=workflowInput(source,requirements,{...repair.outputs,reviewVerification:true},'review');
  assert.equal(independent.machineReview,undefined);
  assert.equal(independent.existing,undefined);
  assert.deepEqual(practiceOf(independent.proposal),practice);
  assert.match(authoringPrompt('review',independent),/独立核实.*逐一复核已有的 goal.practice/u);
});

test('兼容没有练习设计的旧稿，局部修订保留范围外练习且不提前混入变式词句',()=>{
  const old=proposalFor(visitingScene());
  const generated=validateWorkflowStage('generate',old,source.sources,{},undefined,requirements);
  assert.equal(practiceOf(generated),undefined);
  const example=proposalFor(sceneFrom(authoringPrompt('generate',{requirements})));
  const change=(base,candidate,targetStage)=>validateWorkflowStage('generate',candidate,source.sources,{base},'first',{...requirements,targetStage});
  const updated=change(old,example,'arrival');
  assert.deepEqual(practiceOf(updated),practiceOf(example));
  assert.deepEqual(updated.activities[0].package.outputVocabulary,old.activities[0].package.outputVocabulary);
  assert.deepEqual(updated.samples,old.samples);
  const scoped=change(updated,old,'drinks');
  assert.deepEqual(practiceOf(scoped),practiceOf(updated));
  assert.equal(practiceOf(old),undefined);
  assert.ok(!authoringPrompt('understand',{requirements}).includes('goal.practice'));
  assert.ok(!authoringPrompt('generate',{requirements:{courseFormat:'task-package-v2'}}).includes('goal.practice'));
});

test('修订把替代说法中的具体细节设为必需时，明确指出应保留原台词涵义',()=>{
  const data=proposalFor(sceneFrom(authoringPrompt('generate',{requirements})));
  const practice=practiceOf(data);
  const point=practice.points[0];
  point.terms=['only in an alternative'];
  const repair=workflowInput(source,requirements,{failedResponse:{stage:'generate',data}},'generate');
  const issue=repair.structureRepair.validationIssues.find(x=>x.path==='activities.0.package.turns.1.goal.practice.points');
  assert.match(issue.rule,/原话轮 text.*保留原句/);
  assert.ok(issue.rule.includes(point.id));
  assert.match(authoringPrompt('review',{requirements}),/指代对象.*复述/);
  assert.match(authoringPrompt('generate',{requirements}),/sourceIds.*页码/);
});

test('机审质疑原句唯一匹配短语时，返修同时拿到上下文和原意见，仍需通过结构校验与复核',()=>{
  const base=proposalFor(visitingScene());
  const generate=proposalFor(sceneFrom(authoringPrompt('generate',{requirements})));
  const path='activities.0.package.turns.1.goal.practice.points.1';
  const finding={category:'goal',severity:'blocking',path:path+'.terms.0',quote:'looks lovely',
    problem:'单独看这段话看不出称赞的对象。',impact:'请核对语境。',suggestion:'请保留称赞对象。'};
  const review=validateWorkflowStage('review',{summary:'核对称赞对象',findings:[finding]},source.sources,{generate});
  const {outputs}=advanceWorkflow('review',review,{base,generate});
  const input=workflowInput(source,requirements,outputs,'generate');
  assert.deepEqual(input.practiceCoverage,[{path,turnId:'arrival-2',pointId:'compliment',previousTurnId:'arrival-1'}]);
  assert.deepEqual(input.machineReview.findings,review.confirmed);
  assert.match(authoringPrompt('generate',input),/practiceCoverage.*上文.*完整连续短语.*笼统称赞/);

  const broken=structuredClone(generate);
  practiceOf(broken).points[1].terms.shift();
  const validate=data=>validateWorkflowStage('generate',data,source.sources,outputs,undefined,requirements);
  assert.throws(()=>validate(broken),error=>error.validationIssues.some(i=>i.path===path.slice(0,-2)));
  const repair=workflowInput(source,requirements,{...outputs,failedResponse:{stage:'generate',data:broken}},'generate');
  assert.deepEqual(repair.practiceCoverage,input.practiceCoverage);
  assert.equal(repair.structureRepair.candidate,broken);
  const corrected=structuredClone(broken);
  practiceOf(corrected).points[1].terms.unshift('Your home looks lovely');
  const next=advanceWorkflow('generate',validate(corrected),outputs);
  assert.equal(next.stage,'review');
  assert.equal(next.status,'queued');
  assert.equal(workflowInput(source,requirements,next.outputs,'review').practiceCoverage,undefined);
  assert.deepEqual(practiceOf(generate).points[1].terms,['looks lovely','beautiful home']);
});

test('只提示确实会失去原句覆盖的要点，忽略失效引文、可选建议和替代说法',()=>{
  const generate=proposalFor(sceneFrom(authoringPrompt('generate',{requirements})));
  const point=practiceOf(generate).points[1];
  point.terms.push('Your home LOOKS lovely!');
  const path='activities.0.package.turns.1.goal.practice.points.1.terms.';
  const finding=i=>({severity:'blocking',path:path+i,quote:point.terms[i]});
  const risks=(...findings)=>workflowInput(source,requirements,{generate,machineReview:{findings}},'generate').practiceCoverage;
  assert.equal(risks(finding(0)),undefined);
  assert.equal(risks(finding(0),finding(1)),undefined);
  assert.equal(risks(finding(0),{...finding(2),severity:'suggestion'}),undefined);
  assert.equal(risks(finding(0),{...finding(2),quote:'old term'}),undefined);
  assert.equal(risks(finding(0),finding(2)).length,1);
});

test('变式中的提示夹带英文时，结构返修能定位当前话轮与要点，保留原课稿',()=>{
  const base=proposalFor(visitingScene());
  const data=proposalFor(sceneFrom(authoringPrompt('generate',{requirements})));
  const variant=practiceOf(data).variation;
  variant.points[0].hintZh='请先说 Thank you。';
  const path='activities.0.package.turns.1.goal.practice.variation.points.0.hintZh';
  assert.throws(()=>validateWorkflowStage('generate',data,source.sources,{base},undefined,requirements),
    error=>error.validationIssues.some(issue=>issue.path===path));
  const repair=workflowInput(source,requirements,{base,failedResponse:{stage:'generate',data}},'generate');
  assert.ok(repair.structureRepair.validationIssues.some(issue=>issue.path===path));
  assert.deepEqual(practiceOf(repair.structureRepair.candidate).variation,variant);
  assert.equal(practiceOf(repair.existing),undefined);
});
