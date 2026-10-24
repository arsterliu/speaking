import test from 'node:test';
import assert from 'node:assert/strict';
import {groupCourseTodos} from '../server/workspace-home.mjs';

test('同课程跨状态汇总全部待办，课程准备不计为小节，同名课程互不混合',()=>{
  const task=(id,status='待预演确认')=>({id,kind:'lesson',curriculumId:'a',curriculumTitle:'英语',status,href:`/lesson/${id}`});
  const tasks=[task('1'),task('2'),task('3'),task('4','生成未完成'),task('5','待审核'),task('6','待发布'),
    {...task('plan','规划尚未完成'),kind:'course'}, {...task('other'),curriculumId:'b'}];
  const groups=groupCourseTodos([...tasks,task('1')]);
  assert.equal(groups.length,2);assert.equal(groups[0].lessonCount,6);assert.equal(groups[0].courseCount,1);
  assert.equal(groups[0].items.length,7);assert.equal(groups[0].items[0].id,'4');
  assert.equal(groups[1].lessonCount,1);assert.deepEqual(groupCourseTodos([]),[]);
});
