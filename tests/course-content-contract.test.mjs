import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { syntheticProposal } from './helpers/authoring-fixture.mjs';
import { validateProposal } from '../server/authoring-contract.mjs';
import { createOralCourse } from '../server/oral-course.mjs';
import { authoringPrompt } from '../server/authoring-provider.mjs';
import { accountFixture } from './helpers/accounts.mjs';
import { createLearningCatalog, courseRuntimeHash, legacyCourseRuntimeHash, restoreCurriculum } from '../server/learning-catalog.mjs';
import { restorePublishedActivities } from '../server/course-publication.mjs';
import { createCourses, fruitAdapter } from '../server/courses.mjs';

const sources = [{ id: 'page-1', kind: 'self-authored' }];

test('新生成课程只保存课程内容，平台话术由服务端固定引用，原稿不变', () => {
  const input = syntheticProposal(sources), before = structuredClone(input);
  input.activities[0].package.fixed.technical = '模型生成的错误服务提示';
  const result = validateProposal(input, sources, { generated: true });
  const pkg = result.activities[0].package;
  assert.equal(pkg.schemaVersion, 'oral-task-package-v2');
  assert.equal(pkg.platformTextVersion, 'practice-messages-v1');
  assert.deepEqual(Object.keys(pkg.fixed).sort(), ['complete', 'range', 'skipped']);
  assert.deepEqual(pkg.tasks, before.activities[0].package.tasks);
  assert.equal(input.activities[0].package.schemaVersion, 'oral-task-package-v1');
  const adapter = createOralCourse(pkg);
  assert.equal(adapter.actionFor({ intent: 'uncertain' }, adapter.initialState()).action.baseline,
    '这句还不太确定。可以再说一次，也可以使用提示或跳过。');
  assert.equal(adapter.fixedResponse({}), '刚才的服务没有完成。可以重试、跳过，或者结束练习。');
});

test('旧课程保持原平台提示、版本与原始定义，不被读取时升级', () => {
  const pkg = syntheticProposal(sources).activities[0].package, before = structuredClone(pkg);
  pkg.fixed.technical = '旧版本技术说明';
  const adapter = createOralCourse(pkg);
  assert.equal(adapter.fixedResponse({}), '旧版本技术说明');
  assert.deepEqual(adapter.definition, pkg);
  assert.equal(validateProposal(syntheticProposal(sources), sources).activities[0].package.schemaVersion, before.schemaVersion);
});

test('局部生成只升级选中活动，未选活动与课程摘要逐项保留', () => {
  const existing = syntheticProposal(sources), second = structuredClone(existing.activities[0]);
  second.id = 'second'; existing.activities.push(second);
  const candidate = structuredClone(existing); candidate.title = '不应采用的标题';
  const result = validateProposal(candidate, sources, { generated: true, existing, targetActivity: 'first' });
  assert.equal(result.activities[0].package.schemaVersion, 'oral-task-package-v2');
  assert.deepEqual(result.activities[1], second);
  assert.equal(result.title, existing.title);
});

test('制作提示要求学生表达范本和三级帮助，通用服务话术不由模型逐课编写', () => {
  const prompt = authoringPrompt('generate');
  assert.match(prompt, /oral-task-package-v2/);
  assert.match(prompt, /学生表达范本/);
  assert.match(prompt, /平台统一/);
  assert.doesNotMatch(prompt, /固定反馈八项都必须提供/);
});

test('平台通用提示不可由课包覆盖；未知版本拒绝，三级帮助按目标准确取用', () => {
  const pkg = validateProposal(syntheticProposal(sources), sources, { generated: true }).activities[0].package;
  const adapter = createOralCourse(pkg), state = adapter.initialState();
  for (const kind of ['keyword', 'starter', 'example']) assert.equal(adapter.helpText(kind, state), pkg.tasks[0].goals[0].help[kind]);
  assert.equal(adapter.actionFor({ intent: 'out_of_scope' }, state).action.baseline, pkg.fixed.range);
  assert.throws(() => createOralCourse({ ...pkg, platformTextVersion: 'unknown' }), e => e.code === 'INVALID_COURSE');
  assert.throws(() => createOralCourse({ ...pkg, fixed: { ...pkg.fixed, technical: '课程不应覆盖通用话术' } }), e => e.code === 'INVALID_COURSE');
});

test('旧运行快照仅允许已核对的 v1 哈希，新课不能冒用旧运行版本', () => {
  const old = JSON.parse(readFileSync(new URL('../fixtures/oral-config-example.json', import.meta.url),'utf8')), adapter = createOralCourse(old);
  const version = { course_key: adapter.course.id, engine_version: adapter.course.version,
    definition: { kind: 'oral', packageSource: JSON.stringify(old), runtimeHash: legacyCourseRuntimeHash } };
  assert.deepEqual(restoreCurriculum(version).definition, old);
  const snapshot = { schemaVersion: 'published-dialogue-course-v1', runtime: { hash: legacyCourseRuntimeHash,
    activities: [{ id: 'first', packageSource: JSON.stringify(old), courseKey: adapter.course.id, engineVersion: adapter.course.version }] } };
  assert.equal(restorePublishedActivities(snapshot)[0].adapter.course.version, adapter.course.version);
  const next = validateProposal(syntheticProposal(sources), sources, { generated: true }).activities[0].package;
  snapshot.runtime.activities[0].packageSource = JSON.stringify(next);
  assert.throws(() => restorePublishedActivities(snapshot), e => e.code === 'CONTENT_RUNTIME_CHANGED');
  snapshot.runtime.hash = 'unverified';
  assert.throws(() => restorePublishedActivities(snapshot), e => e.code === 'CONTENT_RUNTIME_CHANGED');
  assert.notEqual(courseRuntimeHash, legacyCourseRuntimeHash);
});

test('内置样例不能作为新正式课程发布，权限检查与历史版本入口保留', async t => {
  const f = await accountFixture(t), catalog = createLearningCatalog(f.database, { courses: createCourses({ draftPath: 'missing' }) });
  assert.deepEqual(await catalog.candidates(f.platform.id), []);
  await assert.rejects(catalog.candidates(f.owner.id), e => e.code === 'PLATFORM_FORBIDDEN');
  const input = { courseId: fruitAdapter.course.id, version: fruitAdapter.course.version, reviewed: true, reviewNote: '内置样例不应发布' };
  await assert.rejects(catalog.publish(f.owner.id, input), e => e.code === 'PLATFORM_FORBIDDEN');
  await assert.rejects(catalog.publish(f.platform.id, input), e => e.code === 'COURSE_AUTHORING_REQUIRED');
  assert.equal((await f.database.query('SELECT count(*)::int AS n FROM speaking.course_versions')).rows[0].n, 0);
});
