import test from 'node:test';
import assert from 'node:assert/strict';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createEngine} from '../server/engine.mjs';
import {createStore} from '../server/store.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {lessonReview} from '../server/lesson-review.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';

async function practice(...lines) {
  const pkg=visitingScene(),turn=pkg.turns[1];
  turn.goal.practice=arrivalPractice();
  const course=createOralCourse(pkg).forRole('guest');
  const store=createStore(),engine=createEngine({store,courses:{get:()=>course}});
  let session=await engine.createSession('student',{courseId:course.course.id,roleId:'guest',provider:'demo'});
  for(const text of lines){
    session=await engine.submit('student',session.id,{revision:session.revision,text,requestId:crypto.randomUUID()});
  }
  return {definition:{kind:'oral',packageSource:JSON.stringify(pkg)},state:store.get(session.id),
    public_view:{status:'stopped',learnerRoleId:'guest'}};
}

test('中途结束只记录最后一次有效追问和已经表达的要点，不计为完成，也不修改原记录',async()=>{
  const row=await practice('I like tea.', 'Thank you!');
  const before=structuredClone(row),review=lessonReview(row),[goal]=review.goals;
  assert.equal(review.completed,0);
  assert.equal(goal.category,'incomplete');
  assert.deepEqual(goal.evidence,[]);
  assert.equal(review.sentences.length,2);
  assert.deepEqual(goal.expression,{firstAttemptId:review.sentences[1].id,points:['道谢'],
    question:'How do you like it here?',focus:'称赞主人的家'});
  assert.deepEqual(row,before);
  assert.ok(review.goals.slice(1).every(g=>!g.expression));
  assert.ok(lessonReview(row,[],{status:'active'}).goals.every(g=>!g.expression));
});

test('打字补答保留两次表达，完整重说只展示当次结果，不把旧追问带到新答案',async()=>{
  const pair=await practice('Thank you!', 'Your home looks lovely.');
  const [goal]=lessonReview(pair).goals;
  assert.equal(goal.category,'typed');
  assert.deepEqual(goal.expression,{points:['道谢'],focus:'称赞主人的家',question:'How do you like it here?',
    firstAttemptId:pair.state.attempts[0].id,replyAttemptId:pair.state.attempts[1].id});
  const whole=await practice('Thank you!', 'Thanks! What a beautiful house!');
  const [restated]=lessonReview(whole).goals;
  assert.deepEqual(restated.expression,{points:['道谢','称赞主人的家']});
  assert.equal(restated.evidence.length,1);
  assert.equal(restated.basisAttemptId,whole.state.attempts[1].id);
});

test('课时版本、角色、变式、追问依据无法核对时，保留原有回顾且不猜测要点',async()=>{
  const row=await practice('Thank you!');
  for(const change of [
    s=>{delete s.resultVersion;},
    s=>{s.courseVersion='older';},
    (s,v)=>{v.learnerRoleId='host';},
    s=>{s.rehearsal={kind:'goal',goalId:s.step,variant:{id:'garden-flowers'}};},
    (s,v)=>{s.rehearsal=v.rehearsal={kind:'goal',goalId:s.step,variant:{id:'unknown'}};},
    (s,v,a)=>{a.dialogue.speakerRoleId='host';},
    (s,v,a)=>{a.courseVersion='another';},
    (s,v,a)=>{a.response.text='Why?';},
    (s,v,a)=>{a.response.dialogue.addresseeRoleId='host';},
    (s,v,a)=>{a.understanding.followUp.missingPointId='unknown';},
    (s,v,a)=>{delete a.understanding.followUp.evidenceText;},
    (s,v,a)=>{a.technicalError='ASR_UNCERTAIN';},
    (s,v,a)=>{a.understanding.intent='help';},
    (s,v,a)=>{s.attempts.push({id:'retry',target:a.target,technicalError:'ASR_UNCERTAIN'});}
  ]){
    const copy=structuredClone(row);
    change(copy.state,copy.public_view,copy.state.attempts[0]);
    const review=lessonReview(copy);
    assert.equal(review.goals[0].expression,undefined,String(change));
    assert.equal(review.sentences[0].text,'Thank you!');
  }
});
