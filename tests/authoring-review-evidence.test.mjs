import test from 'node:test';
import assert from 'node:assert/strict';
import {validateWorkflowStage,advanceWorkflow,workflowInput} from '../server/authoring-workflow.mjs';
const proposal={title:'主人欢迎客人'};
const finding={category:'role',severity:'blocking',path:'title',quote:'主人欢迎客人',problem:'角色需要核对',impact:'可能使学生扮演错误角色',suggestion:'对照场景明确角色'};
const assess=findings=>validateWorkflowStage('review',{summary:'教学检查',findings},[],{generate:proposal});
test('exact current evidence permits targeted repair; suggestions alone do not block',()=>{
 const result=assess([finding]);assert.equal(result.confirmed.length,1);assert.equal(result.ready,false);
 const next=advanceWorkflow('review',result,{generate:proposal});assert.equal(next.stage,'generate');
 assert.equal(workflowInput({}, {},next.outputs,'generate').machineReview.findings.length,1);
 assert.equal(workflowInput({}, {},next.outputs,'review').machineReview,undefined);
 const optional=assess([{...finding,severity:'suggestion'}]);assert.equal(optional.ready,true);assert.deepEqual(optional.issues,[]);assert.equal(optional.suggestions.length,1);
});
test('nonexistent paths, stale quotes, unsafe paths and structural judgements never trigger repair',()=>{
 for(const change of [{path:'missing'},{quote:'旧稿原文'},{path:'__proto__.title'},{category:'structure'}]){
  const result=assess([{...finding,...change}]);assert.equal(result.confirmed.length,0);assert.equal(result.unverified.length,1);
  const next=advanceWorkflow('review',result,{generate:proposal});assert.equal(next.status,'needs_revision');assert.equal(next.stage,'review');assert.equal(next.outputs.machineReview,undefined);
 }
});
test('mixed reviews send only evidenced blockers to generation and keep all diagnostics',()=>{
 const result=assess([finding,{...finding,quote:'不存在的原文'},{...finding,severity:'suggestion'}]);
 const next=advanceWorkflow('review',result,{generate:proposal});assert.equal(next.outputs.machineReview.findings.length,1);assert.equal(next.outputs.review.unverified.length,1);assert.equal(next.outputs.review.suggestions.length,1);
});
test('legacy negative reviews cannot drive new automatic edits; malformed findings fail validation',()=>{
 const old=validateWorkflowStage('review',{ready:false,issues:['缺少id'],summary:'旧意见'},[],{generate:proposal});
 assert.equal(advanceWorkflow('review',old,{generate:proposal}).status,'needs_revision');
 assert.equal(workflowInput({}, {},{generate:proposal,machineReview:{ready:false,issues:['旧错误']}},'generate').machineReview,undefined);
 assert.throws(()=>assess([{...finding,quote:''}]));assert.throws(()=>assess([{...finding,severity:'unknown'}]));
});

test('optional suggestions never become blockers when evidence is an array, null, stale or unsafe',()=>{
 for(const change of [{path:'rules',quote:'[{"exact":"drink"}]'},{path:'reply',quote:'null'},{path:'missing'},{quote:'旧稿原文'},{path:'__proto__.title'},{category:'structure'}]){
  const result=validateWorkflowStage('review',{summary:'仅供参考',findings:[{...finding,severity:'suggestion',...change}]},[],{generate:{...proposal,rules:[{exact:'drink'}],reply:null}});
  assert.equal(result.ready,true);assert.deepEqual(result.issues,[]);assert.equal(result.unverified.length,0);
  assert.equal(result.suggestions.length,1);assert.ok(result.suggestions[0].reason);
  assert.equal(advanceWorkflow('review',result,{generate:proposal}).status,'reviewable');
 }
});

test('an unverified suggestion cannot hide a genuine blocker or enter automatic repair',()=>{
 const result=assess([finding,{...finding,severity:'suggestion',path:'missing'}]);
 assert.equal(result.ready,false);assert.equal(result.confirmed.length,1);assert.equal(result.suggestions.length,1);assert.equal(result.unverified.length,0);
 const next=advanceWorkflow('review',result,{generate:proposal});
 assert.deepEqual(next.outputs.machineReview.issues,[finding.problem]);assert.equal(next.outputs.machineReview.findings.length,1);
 const uncertain=assess([{...finding,path:'missing'},{...finding,severity:'suggestion',quote:'旧稿原文'}]);
 assert.equal(uncertain.ready,false);assert.equal(uncertain.unverified.length,1);assert.equal(uncertain.suggestions.length,1);
});

test('human revision after an unverified review uses the latest candidate, preserving the adopted base',()=>{
 const base={...proposal,title:'原工作稿'},latest={...proposal,title:'已修正顺序的最新方案'};
 const paused=advanceWorkflow('review',assess([{...finding,path:'missing'}]),{base,generate:latest});
 assert.equal(paused.outputs.repairReview,undefined);
 const input=workflowInput({}, {feedback:'补齐人物安排'},paused.outputs,'generate','first');
 assert.deepEqual(input.existing,latest);assert.deepEqual(paused.outputs.base,base);assert.equal(input.targetActivity,'first');
 assert.equal(input.requirements.feedback,'补齐人物安排');
});

test('同一位置的问题换措辞仍会独立核实；连续不同问题也最多自动修订两次',()=>{
  for(const moving of [false,true]){
    let state={generate:proposal};let generated=0,verified=false;
    for(let round=0;round<12;round++){
      const item={...finding,problem:`第${round}轮的改写意见`,path:moving?`objectives.${round}`:finding.path};
      const result={ready:false,issues:[item.problem],confirmed:[{...item,issue:item.problem}],findings:[item]};
      const reviewed=advanceWorkflow('review',result,state);state=reviewed.outputs;
      if(reviewed.status==='needs_revision'){assert.equal(verified,true);break;}
      if(state.reviewVerification){verified=true;continue;}
      state=advanceWorkflow('generate',{...proposal,title:`新版${++generated}`},state).outputs;
    }
    assert.equal(verified,true);assert.ok(generated<=2);assert.equal(state.reviewVerification,undefined);
  }
});
