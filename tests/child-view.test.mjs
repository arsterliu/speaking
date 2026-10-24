import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';

async function view() {
  const url = new URL('../public/child-view.js', import.meta.url);
  assert.ok(await access(url).then(() => true, () => false), '需要独立的儿童视图与渐进帮助工具');
  return import(url.href);
}

test('练习配置未准备好不冒充真实语音，不因密钥存在自动付费', async () => {
  const { practiceReadiness } = await view();
  assert.equal(practiceReadiness({ capabilities: { live: true, speech: true } }).ready, false);
  for (const settings of [{ provider: 'demo', consent: true }, { provider: 'live', consent: false }]) {
    assert.equal(practiceReadiness({ practiceSettings: settings, capabilities: { live: true, speech: true } }).ready, false);
  }
  assert.equal(practiceReadiness({ practiceSettings: { provider: 'live', consent: true }, capabilities: { live: true, speech: true } }).ready, false);
  assert.equal(practiceReadiness({ practiceSettings: { provider: 'live', consent: true, classroomReviewed: true, classroomConsent: true }, capabilities: { live: true, speech: true } }).ready, true);
});

test('练习准备提示区分未连接、服务配置和未保存确认', async () => {
  const { practiceReadiness } = await view();
  assert.match(practiceReadiness(null).message, /没连上服务/);
  assert.match(practiceReadiness({ capabilities: { live: true, speech: false } }).message, /服务配置/);
  assert.match(practiceReadiness({ practiceSettings: { provider: 'live', consent: false }, capabilities: { live: true, speech: true } }).message, /数据发送确认/);
});

test('派对入口只使用当前课包，不再开放旧版选择', async () => {
  const { practicePartyCourse } = await view();
  assert.equal(practicePartyCourse({ practiceSettings: { partyCourseId: 'surprise-party-draft' } }), 'surprise-party-oral-v1');
  assert.equal(practicePartyCourse({}), 'surprise-party-oral-v1');
});

test('渐进帮助只有成功后晋级，同一目标最多到完整示范', async () => {
  const { progressiveHelp } = await view();
  const help = progressiveHelp();
  const session = { id: 'one', step: 'ask', taskView: { pendingGoals: [{ id: 'place' }, { id: 'action' }], helpGoals: [{ id: 'place' }, { id: 'action' }] } };
  assert.deepEqual(help.request(session), { kind: 'instruction', target: 'place' });
  assert.deepEqual(help.request(session), { kind: 'instruction', target: 'place' });
  for (const kind of ['keyword', 'starter', 'example', 'example']) {
    help.accept(session);
    assert.equal(help.request(session).kind, kind);
    assert.equal(help.request(session).target, 'place');
  }
});

test('目标完成、任务或会话变化重置帮助，已完成目标不再选取', async () => {
  const { progressiveHelp } = await view();
  const help = progressiveHelp();
  const session = { id: 'one', step: 'ask', taskView: { pendingGoals: [{ id: 'place' }, { id: 'action' }], helpGoals: [{ id: 'place' }, { id: 'action' }] } };
  help.accept(session);
  const next = { ...session, taskView: { ...session.taskView, pendingGoals: [{ id: 'action' }] } };
  assert.deepEqual(help.request(next), { kind: 'instruction', target: 'action' });
  help.accept(next);
  assert.equal(help.request({ ...next, id: 'two' }).kind, 'instruction');
  help.accept(next);
  assert.equal(help.request({ ...next, step: 'invite' }).kind, 'instruction');
  assert.equal(help.request({ ...session, taskView: { ...session.taskView, pendingGoals: [] } }), null);
});

test('旧课渐进帮助不制造目标，按步骤重置', async () => {
  const { progressiveHelp } = await view();
  const help = progressiveHelp();
  const session = { id: 'fruit', step: 'apples' };
  assert.deepEqual(help.request(session), { kind: 'instruction' });
  help.accept(session);
  assert.deepEqual(help.request(session), { kind: 'keyword' });
  assert.deepEqual(help.request({ ...session, step: 'bananas' }), { kind: 'instruction' });
});

test('练习壳提供三挡语速、单一帮助、管理保存和回到选课入口', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['child-help', 'child-help-more', 'save-settings', 'live-consent', 'back-to-courses']) assert.ok(html.includes(`id="${id}"`), `缺少 ${id}`);
  assert.match(html, /value="0\.5"/u);
  assert.match(html, /value="0\.75" selected/u);
  assert.doesNotMatch(html, /value="0\.85"/u);
  assert.match(html, /href="\/manage"/u);
});
