import test from 'node:test';
import assert from 'node:assert/strict';
import * as view from '../public/practice-view.js';

const settings = { provider: 'live', mode: 'dynamic', partyCourseId: 'surprise-party-oral-v1', consent: true, classroomReviewed: true, classroomConsent: true };
const config = { practiceSettings: settings, capabilities: { live: true, speech: true } };

test('管理准备状态区分连接、服务、无效草稿与未确认，不开放模拟入口', () => {
  assert.equal(typeof view.managementReadiness, 'function');
  assert.equal(view.managementReadiness(null).state, 'connecting');
  assert.equal(view.managementReadiness({ ...config, capabilities: { live: true, speech: false } }).state, 'service');
  assert.equal(view.managementReadiness(config, { ...settings, provider: 'demo' }).state, 'unsaved');
  assert.equal(view.managementReadiness(config, { ...settings, consent: false }).state, 'consent');
});

test('勾选未保存与准备就绪分开，任何设置变动都需要保存', () => {
  assert.equal(typeof view.managementReadiness, 'function');
  assert.equal(view.managementReadiness(config).state, 'ready');
  for (const patch of [{ mode: 'fixed' }, { partyCourseId: 'surprise-party-draft' }]) {
    assert.equal(view.managementReadiness(config, { ...settings, ...patch }).state, 'unsaved');
  }
  assert.equal(view.managementReadiness({ ...config, practiceSettings: { ...settings, consent: false } }, settings).state, 'unsaved');
});
