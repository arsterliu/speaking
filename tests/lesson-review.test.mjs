import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonReview} from '../server/lesson-review.mjs';
import {lessonReviewFixture} from './helpers/lesson-review.mjs';

test('课时分类基于当时目标证据，打字与后续求助不会改写独立开口结果',()=>{
  const {row,feedback}=lessonReviewFixture(),before=structuredClone(row),r=lessonReview(row,feedback);
  assert.deepEqual(r.counts,{independent:3,assisted:1,typed:1,unverified:0,legacy:0,incomplete:1,skipped:0});
  assert.equal(r.completed,5);assert.equal(r.total,6);assert.equal(r.sentences[3].communication,'confirmed');assert.equal(r.sentences[4].pronunciation.status,'not_applicable');
  assert.equal(r.sentences[5].communication,'not_confirmed');assert.deepEqual(row,before);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE_|inputAudioHash|understanding|privateAudits|helpIds|provider/);
  row.state.attempts.push({...row.state.attempts[0],id:'later-typed',inputMode:'text',transcript:'A later typed answer'});
  assert.equal(lessonReview(row).goals[0].basisAttemptId,'a0');
});
test('无版本、缺少提示归属和混合证据都不能默认为独立完成',()=>{
  const {row}=lessonReviewFixture();delete row.state.resultVersion;
  assert.equal(lessonReview(row).counts.legacy,5);assert.equal(lessonReview(row).counts.independent,0);
  const oldAnswer=structuredClone(row);delete oldAnswer.state.attempts[0].goalEvidence[0].informationComplete;
  assert.equal(lessonReview(oldAnswer).sentences[0].communication,'unrecorded');
  row.state.resultVersion=1;delete row.state.attempts[0].goalEvidence[0].helpIds;
  row.state.attempts.push({...row.state.attempts[0],id:'other',inputMode:'text',goalEvidence:[{goalId:'welcome',informationComplete:true,oralEvidence:false}]});
  const r=lessonReview(row);assert.equal(r.goals[0].category,'unverified');assert.equal(r.counts.independent,2);
});
test('相同文本与多目标回答严格按 attemptId 关联，不串建议和分数',()=>{
  const {row,feedback}=lessonReviewFixture();row.state.attempts[1].transcript=row.state.attempts[3].transcript;
  row.state.attempts[0].goalEvidence.push({...row.state.attempts[0].goalEvidence[0],goalId:'gift'});
  row.state.languageReview.items.push({attemptId:'a0',kind:'correction',original:'not spoken',better:'bad',explanationZh:'不应显示'});
  const r=lessonReview(row,feedback);assert.equal(r.sentences[0].achievedGoals.length,2);assert.equal(r.sentences[0].suggestions.length,0);
  assert.equal(r.sentences[1].suggestions.length,0);assert.equal(r.sentences[3].suggestions.length,1);assert.equal(r.sentences[1].pronunciation.status,'unavailable');
});
test('评测迟到只更新对应录音和覆盖范围，技术失败、打字不获得分数',()=>{
  const {row,feedback}=lessonReviewFixture();row.state.attempts.push({id:'failed',inputMode:'audio',technicalError:'PRIVATE_ERROR',transcript:'',target:'bye'});
  feedback.push({attemptId:'failed',status:'succeeded',accuracy:100,fluency:100},{attemptId:'a4',status:'succeeded',accuracy:100,fluency:100});
  const before=lessonReview(row,feedback);assert.deepEqual(before.coverage,{spoken:5,written:1,obtained:2,pending:1,unavailable:1,notSent:1,unrecorded:0,technicalFailures:1});
  Object.assign(feedback[2],{status:'succeeded',accuracy:80,fluency:77,words:[]});const after=lessonReview(row,feedback);
  assert.equal(after.coverage.obtained,3);assert.equal(after.coverage.pending,0);assert.deepEqual(before.goals,after.goals);
  assert.equal(after.sentences.at(-1).communication,'unavailable');assert.equal(after.sentences.at(-1).pronunciation.status,'technical_failure');
});
test('未生成、处理中、失败、部分回顾与无建议保留原状态，不作语言正确性判断',()=>{
  const {row}=lessonReviewFixture();row.state.languageReview=null;assert.equal(lessonReview(row).language.status,'not_generated');
  for(const status of ['ready','pending','unavailable']){row.state.languageReview={status,items:[],partial:true};const r=lessonReview(row);assert.equal(r.language.status,status);assert.equal(r.language.partial,true);assert.ok(r.sentences.every(s=>s.suggestions.length===0));}
});
test('单句复练只保留当前回答涉及的目标，不继承先前完成与跳过成果',()=>{
  const {row}=lessonReviewFixture();row.public_view.rehearsal={sourceAttemptId:'old'};row.state.attempts=[row.state.attempts[3]];row.state.skipped=['bye'];
  const r=lessonReview(row);assert.equal(r.scope,'sentence');assert.equal(r.total,1);assert.equal(r.completed,1);assert.equal(r.counts.assisted,1);assert.equal(r.counts.independent,0);assert.equal(r.counts.skipped,0);
  row.state.attempts=[];assert.equal(lessonReview(row).total,0);
});
test('缺失回答记录时只展示已有证据，重复引用不冒充两段语音，不按文本猜评测',()=>{
  const row={public_view:{completionEvidence:[{id:'a',title:'目标一',completed:true,evidence:[{text:'Hello',inputMode:'audio'}]},{id:'b',title:'目标二',completed:true,evidence:[{text:'Hello',inputMode:'audio'}]}],outcome:{spoken:1,written:0}}};
  const r=lessonReview(row,[{attemptId:'unknown',referenceText:'Hello',status:'succeeded',accuracy:100,fluency:100}]);
  assert.equal(r.coverage.spoken,1);assert.equal(r.coverage.obtained,0);assert.equal(r.coverage.unrecorded,1);assert.equal(r.counts.legacy,2);
  delete row.public_view.outcome;assert.equal(lessonReview(row).coverage.spoken,null);
});
