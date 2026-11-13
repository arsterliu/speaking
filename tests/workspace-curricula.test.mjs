import test from 'node:test';
import assert from 'node:assert/strict';
import {curriculumSummaries} from '../public/workspace-curricula.js';

test('共享同一材料的课程按独立课程编号展示，名称相同也不合并',()=>{
  const groups=['a','b'].map(curriculumId=>({curriculumId,materialId:'book',title:'口语',current:{id:curriculumId,lessonCount:2},history:[]}));
  const result=curriculumSummaries(groups,[{id:'lesson-a',curriculumId:'a',materialId:'book',state:'queued'}]);
  assert.equal(result.length,2);assert.equal(result.find(c=>c.id==='a').lessons.length,1);assert.equal(result.find(c=>c.id==='b').lessons.length,0);
});

test('课程目录只显示父课程，同名课时、旧方案与制作状态不增加课程数',()=>{
  const groups=[{materialId:'book',title:'英语四年级',current:{id:'current',lessonCount:25,status:'reviewable'},history:[{id:'old'}]}];
  const lessons=[{id:'a',materialId:'book',title:'Unit 1',state:'unreviewed'},{id:'b',materialId:'book',title:'Unit 1',state:'failed',needsAttention:true}];
  const result=curriculumSummaries(groups,lessons);
  assert.equal(result.length,1);assert.equal(result[0].title,'英语四年级');assert.equal(result[0].lessons.length,2);
  assert.match(result[0].summary,/25 节规划 · 2 节已开始/);assert.match(result[0].summary,/1 节生成未完成/);
  assert.equal(result[0].status,'有待处理课时');assert.equal(result[0].plan.id,'current');
});

test('未生成课时的课程和没有规划的旧课程均保留，标题相同不会跨课程合并',()=>{
  const result=curriculumSummaries([{materialId:'new',title:'英语',current:{id:'plan',status:'queued',lessonCount:0},history:[]}],
    [{id:'old-job',materialId:'old',sourceTitle:'英语',state:'unreviewed'}]);
  assert.equal(result.length,2);assert.equal(result.find(c=>c.id==='new').status,'制作中');
  assert.equal(result.find(c=>c.id==='old').lessons[0].id,'old-job');
  assert.deepEqual(curriculumSummaries(),[]);
});
