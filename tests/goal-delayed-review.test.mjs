import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {seedHistoricalCourse,seedLearning} from './helpers/learning.mjs';
import {visitingDrinks} from './helpers/visiting-drinks.mjs';
import {syntheticAudio} from './helpers/feedback.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider} from '../server/providers.mjs';

const day=24*60*60*1000;

test('家访 · 隔时复习从最后一次独立说出开始计时，沿用原目标和角色，保留整课成绩',async t=>{
  const f=await accountFixture(t),scene=visitingDrinks(),goalId='drinks-2';
  const guestTurns=scene.turns.filter(turn=>turn.speakerRoleId==='guest');
  const answer=guestTurns.find(turn=>turn.id===goalId).text;
  // Move the injected classroom clock forward without changing login expiry.
  let clock=Date.now()-10*day,transcript;
  const providerFactory=()=>({...createProvider({mode:'demo'}),transcribe:async()=>({text:transcript})});
  const {learning:service,principal:p,catalog,grant,group}=await seedLearning(f,{now:()=>clock,providerFactory});
  t.after(()=>service.close());
  const version=await seedHistoricalCourse(f,createOralCourse(scene));
  await catalog.grant(f.platform.id,f.alpha.id,{versionId:version.id,status:'active'});
  const act=(v,op,fields)=>service.action(p,v.id,op,{requestId:randomUUID(),revision:v.revision,...fields});
  const say=(v,text)=>{transcript=text;return act(v,'submit',{audio:syntheticAudio});};

  for(const [result,label] of [['independent','首次独立说出'],['retried','重试后独立说出'],
    ['assisted','查看提示后说出'],['incomplete','尝试后仍未完成']]){
    await t.test(label,async()=>{
      await grant();
      const task=await catalog.assign(f.teacher.id,f.alpha.id,{classId:group.id,versionId:version.id,
        title:'家访 · '+label,studentIds:null,dueAt:null});
      const start=fields=>service.start(p,{taskId:task.id,requestId:randomUUID(),...fields});
      const due=async()=>((await service.list(p)).delayedReviews??[]).filter(item=>item.taskId===task.id);
      let lesson=await start({roleId:'guest'});
      for(const turn of guestTurns){
        assert.equal(lesson.step,turn.id);
        if(turn.id===goalId)lesson=await act(lesson,'help',{kind:'example'});
        lesson=await say(lesson,turn.text);
      }
      assert.equal(lesson.learningReview.counts.assisted,1);
      assert.equal(lesson.taskComplete,true);
      const retry={sessionId:lesson.id,goalId};
      clock+=60000;
      const first=await start({retry});
      clock+=12000;
      const independent=await say(first,answer);
      assert.equal(independent.learningReview.counts.independent,1);
      assert.equal(independent.delayedReview,undefined);
      const practicedAt=new Date(clock).toISOString();

      clock+=day-1;
      await grant();
      assert.deepEqual(await due(),[]);
      clock++;
      assert.deepEqual(await due(),[{taskId:task.id,activityId:lesson.activityId,roleId:'guest',
        sessionId:lesson.id,goalId,title:'接受招待',days:1,practicedAt}]);
      let drill=await start({activityId:lesson.activityId,retry});
      assert.equal(drill.step,goalId);
      assert.equal(drill.learnerRoleId,'guest');
      assert.equal(drill.delayedReview,undefined);
      assert.deepEqual(await due(),[]);
      if(result==='assisted')drill=await act(drill,'help',{kind:'example'});
      if(result==='retried'||result==='incomplete'){
        drill=await say(drill,'I like apples.');
        assert.equal(drill.status,'active');
      }
      const finished=result==='incomplete'?await service.stop(p,drill.id):await say(drill,answer);
      assert.deepEqual(finished.delayedReview,{days:1,result});
      assert.deepEqual(finished.goalPractice.targets[0].progress.map(s=>s.sessionId),
        [lesson.id,independent.id,finished.id]);
      assert.equal(finished.status,result==='incomplete'?'stopped':'completed');
      assert.notEqual(finished.taskComplete,true);
      assert.equal(finished.taskProgress.completedActivities,lesson.taskProgress.completedActivities);
      assert.equal(finished.taskProgress.activities[0].attempts,1);
      assert.equal(finished.taskProgress.activities[0].rehearsals,2);
      assert.deepEqual(await due(),[]);
      if(result==='independent'){
        clock+=2*day;
        await grant();
        assert.deepEqual(await due(),[]);
      }
      assert.deepEqual((await service.get(p,finished.id)).delayedReview,{days:1,result});
      assert.equal((await service.get(p,independent.id)).delayedReview,undefined);
      const original=await service.get(p,lesson.id);
      assert.equal(original.taskComplete,true);
      assert.equal(original.learningReview.counts.assisted,1);
    });
  }
});
