import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewDecisions} from '../server/authoring-review-decisions.mjs';
import {reviewGroups} from '../public/workspace-review-actions.js';
import {syntheticProposal} from './helpers/authoring-fixture.mjs';
import {authoringPrompt} from '../server/authoring-provider.mjs';
test('decisions bind only to current review items; duplicates, invented text and invalid indices fail',()=>{
 const review={issues:['需要核对角色','技术规则']};
 assert.deepEqual(reviewDecisions([{issueIndex:0,action:'keep'}],review),[{issueIndex:0,issue:'需要核对角色',action:'keep'}]);
 for(const value of [[{issueIndex:2,action:'fix'}],[{issueIndex:0,action:'ignore'}],[{issueIndex:0,action:'fix',issue:'tampered'}],[{issueIndex:0,action:'fix'},{issueIndex:0,action:'keep'}]])assert.throws(()=>reviewDecisions(value,review),e=>e.code==='AUTHORING_INVALID');
 assert.deepEqual(reviewDecisions(undefined,review),[]);
});
test('legacy opinions keep exact evidence and do not invent scene locations',()=>{
 const proposal=syntheticProposal(),task=proposal.activities[0].package.tasks[0];
 const review={issues:[`${task.id}的角色需要核实`,'整课教学范围需核实','schemaVersion 字段缺失，须后台核对']};
 const groups=reviewGroups(review,proposal);assert.equal(groups.length,3);
 assert.equal(groups[0].activities[0].id,'first');assert.equal(groups[1].activities.length,0);assert.equal(groups[2].technical,true);
 assert.deepEqual(groups.flatMap(g=>g.items.map(x=>x.opinion)),review.issues);
 assert.match(authoringPrompt('review',{requirements:{reviewDecisions:[{action:'keep'}]}}),/不是通过证明/);
});
