import test from 'node:test';
import assert from 'node:assert/strict';
import {createPracticeTiming} from '../public/practice-timing.js';

test('学生计时仅保存固定名称和起止时间，不保留录音标识，限定条目数量',t=>{
  const timing=createPracticeTiming();
  const names=['speaking.send-to-transcript','speaking.send-to-partner','speaking.send-to-assessment'];
  t.after(()=>{for(const name of names)performance.clearMeasures(name);});
  for(let i=0;i<70;i++){
    const attemptId='private-'+i,turn=timing.start();
    turn.transcript();turn.transcript();turn.playing();turn.playing();
    turn.watchAssessment(attemptId);
    timing.rendered([{attemptId,status:'succeeded'}]);
  }
  for(const name of names){
    const entries=performance.getEntriesByName(name,'measure');
    assert.equal(entries.length,6);
    for(const entry of entries){
      assert.equal(entry.detail,null);
      assert.ok(entry.duration>=0);
    }
  }
});

test('只记录当前页面内真实成功的发音反馈，评测过期不补记，计时失败不阻塞对话',()=>{
  const entries=[];
  const clock={now:()=>100,getEntriesByName:()=>[],measure:name=>entries.push(name)};
  const timing=createPracticeTiming(clock);
  for(const status of ['unknown','unassessable']){
    const turn=timing.start();turn.watchAssessment('current');
    timing.rendered([{attemptId:'current',status}]);
    timing.rendered([{attemptId:'current',status:'succeeded'}]);
  }
  timing.start().watchAssessment('old');
  createPracticeTiming(clock).rendered([{attemptId:'old',status:'succeeded'}]);
  assert.deepEqual(entries,[]);
  clock.measure=()=>{throw Error('unsupported');};
  const turn=timing.start();
  assert.doesNotThrow(()=>{turn.transcript();turn.playing();timing.rendered([{attemptId:'old',status:'succeeded'}]);});
});
