import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewPresentation,reviewText,reviewGroups,reviewHandlingFeedback} from '../public/workspace-review-actions.js';
import {recoverySummary} from '../public/workspace-course-state.js';

test('翻译复核意见不改变原问题、证据或人工处理入口',()=>{
 const issue='迎接目标 demoRules 只要求 welcome；demoFullRules 要求全部词语出现。';
 const review={ready:false,issues:[issue],unverified:[{issue,reason:'证据待核实',path:'goals.0.demoRules'}],summary:issue};
 const before=JSON.stringify(review),display=reviewPresentation(review);
 assert.equal(display.issues.length,1);assert.equal(display.unverified.length,1);
 assert.match(display.issues[0],/只要求 welcome/);assert.match(display.issues[0],/要求全部词语出现/);
 assert.doesNotMatch(display.issues[0],/demoRules|demoFullRules/);
 assert.equal(display.unverified[0].reason,'证据待核实');
 assert.equal(JSON.stringify(review),before);assert.equal(review.ready,false);
 const state=recoverySummary({status:'needs_revision',review});assert.match(state.title,/人工判断/);assert.match(state.nextStep,/处理意见并修改/);
 assert.equal(reviewGroups(review,{activities:[]})[0].technical,false);
});
test('混合意见完整保留教学问题和修订建议',()=>{
 const review={ready:false,issues:['主人与客人角色写反了；demoRules 需检查。','partnerReply 与学生的提问不对应。'],confirmed:[{problem:'主人与客人角色写反了；demoRules 需检查。',impact:'学生无法回应',quote:'entryText',suggestion:'调整 partnerReply'}]};
 const display=reviewPresentation(review);
 assert.deepEqual(display.issues,['主人与客人角色写反了；预演中的表达识别方式 需检查。','伙伴回应 与学生的提问不对应。']);
 assert.match(display.confirmed[0].problem,/角色写反/);assert.doesNotMatch(JSON.stringify(display),/demoRules|partnerReply|entryText/);
 assert.equal(reviewText('activities.0.package.tasks.1.entryText'),'对应课程内容');
});
test('已通过课程的可选建议保留且不改变通过状态',()=>{
 const review={ready:true,issues:[],suggestions:[{issue:'优化 demoFullRules'}]};
 const display=reviewPresentation(review);assert.equal(display.suggestions.length,1);assert.equal(review.ready,true);assert.deepEqual(display.issues,[]);
});

test('自定义处理必须填写意见，其他选项不夹带隐藏的旧输入',()=>{
 for(const choice of ['fix','keep']){
   const plain=reviewHandlingFeedback({reviewHandling:choice});assert.ok(plain.length>10);
   assert.equal(reviewHandlingFeedback({reviewHandling:choice,feedback:'旧输入'}),plain);
 }
 for(const feedback of [undefined,'','  \n  '])assert.throws(()=>reviewHandlingFeedback({reviewHandling:'custom',feedback}),/请填写修改意见/);
 const result=reviewHandlingFeedback({reviewHandling:'custom',feedback:'  接受自然的其他说法  '});
 assert.match(result,/人工修改意见：\n接受自然的其他说法$/);assert.match(result,/再次复核/);
 assert.throws(()=>reviewHandlingFeedback({reviewHandling:'custom',feedback:'字'.repeat(1601)}),/1600/);
 assert.throws(()=>reviewHandlingFeedback({reviewHandling:'verify'}),/请选择处理方式/);
 assert.match(reviewHandlingFeedback({reviewHandling:'keep'}),/不能将此选择视为检查通过/);
 assert.throws(()=>reviewHandlingFeedback({feedback:'test'}),/请选择处理方式/);
});
