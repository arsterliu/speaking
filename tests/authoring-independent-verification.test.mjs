import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceWorkflow,workflowInput} from '../server/authoring-workflow.mjs';
import {syntheticProposal,syntheticUnderstanding} from './helpers/authoring-fixture.mjs';

test('unchanged generation gets one independent verification without the old machine verdict',()=>{
 const proposal=syntheticProposal(),negative={ready:false,issues:['角色混乱'],summary:'待核实'};
 let next=advanceWorkflow('generate',proposal,{understand:syntheticUnderstanding});
 next=advanceWorkflow('review',negative,next.outputs);
 next=advanceWorkflow('generate',proposal,next.outputs);
 assert.equal(next.status,'queued');assert.equal(next.stage,'review');assert.equal(next.outputs.reviewVerification,true);
 const input=workflowInput({sources:[]},{goal:'练习两个角色'},next.outputs,'review');
 assert.deepEqual(input.proposal,proposal);assert.equal(input.machineReview,undefined);assert.equal(input.existing,undefined);assert.equal(input.requirements.goal,'练习两个角色');assert.ok(input.understanding);
 const passed=advanceWorkflow('review',{ready:true,issues:[],summary:'角色在各活动内一致'},next.outputs);
 assert.equal(passed.status,'reviewable');assert.equal(passed.outputs.reviewVerification,undefined);
 const failed=advanceWorkflow('review',negative,next.outputs);
 assert.equal(failed.status,'needs_revision');assert.equal(failed.stage,'review');assert.deepEqual(failed.outputs.generate,proposal);
});
test('repeated critique with changed content is independently checked rather than sent to the human immediately',()=>{
 const p=syntheticProposal(),negative={ready:false,issues:['问题'],summary:'待核实'};
 let step=advanceWorkflow('generate',p,{});step=advanceWorkflow('review',negative,step.outputs);
 step=advanceWorkflow('generate',{...p,title:'已修订'},step.outputs);step=advanceWorkflow('review',negative,step.outputs);
 assert.equal(step.status,'queued');assert.equal(step.stage,'review');assert.equal(step.outputs.reviewVerification,true);
});
