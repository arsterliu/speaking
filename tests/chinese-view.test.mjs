import test from 'node:test';
import assert from 'node:assert/strict';

const message = { id: '1-assistant', role: 'assistant', text: 'Hello!' };
function documentFixture() {
  return { createElement(tag) {
    return { tag, children: [], hidden: false, textContent: '', attributes: {}, listeners: {}, append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; }, setAttribute(key, value) { this.attributes[key] = value; }, addEventListener(key, callback) { this.listeners[key] = callback; }, click() { return this.listeners.click(); }, set innerHTML(value) { assert.fail(value); } };
  } };
}

test('中文入口默认收起，不自动请求；当前回应和历史复用成功结果', async () => {
  const { createChineseView } = await import('../public/chinese-view.js');
  let calls = 0;
  const view = createChineseView({ document: documentFixture(), canRequest: () => true, requestTranslation: async (id, messageId) => { calls++; return { messageId, textZh: '你好！' }; } });
  view.setSession('session');
  const current = view.createControls(message, 'session');
  const history = view.createControls(message, 'session');
  assert.equal(current.children[0].textContent, '看中文');
  assert.equal(current.children[1].hidden, true);
  assert.equal(calls, 0);
  await current.children[0].click();
  assert.match(current.children[1].textContent, /你好/u);
  assert.equal(current.children[1].hidden, false);
  await current.children[0].click();
  assert.equal(current.children[1].hidden, true);
  await history.children[0].click();
  assert.equal(calls, 1);
  assert.equal(view.createControls({ ...message, role: 'user' }, 'session'), null);
  assert.equal(view.createControls({ ...message, text: '中文提示' }, 'session'), null);
});

test('失败可手动重试，操作期间不请求；成功结果安全显示而非执行 HTML', async () => {
  const { createChineseView } = await import('../public/chinese-view.js');
  let allowed = false;
  let calls = 0;
  const view = createChineseView({ document: documentFixture(), canRequest: () => allowed, requestTranslation: async (id, messageId) => { calls++; if (calls === 1) throw new Error('offline'); return { messageId, textZh: '<img onerror=bad()>你好' }; } });
  view.setSession('session');
  const control = view.createControls(message, 'session');
  await control.children[0].click();
  assert.equal(calls, 0);
  allowed = true;
  await control.children[0].click();
  assert.equal(calls, 1);
  assert.equal(control.children[0].textContent, '重新看中文');
  await control.children[0].click();
  assert.equal(calls, 2);
  assert.match(control.children[1].textContent, /<img/u);
});

test('切换会话取消旧结果，不污染新会话，加载期间可以收起', async () => {
  const { createChineseView } = await import('../public/chinese-view.js');
  let resolve;
  let signal;
  const view = createChineseView({ document: documentFixture(), canRequest: () => true, requestTranslation: async (id, messageId, supplied) => { signal = supplied; return new Promise(done => { resolve = () => done({ messageId, textZh: '旧中文' }); }); } });
  view.setSession('old');
  const control = view.createControls(message, 'old');
  const loading = control.children[0].click();
  await new Promise(done => setImmediate(done));
  await control.children[0].click();
  assert.equal(control.children[1].hidden, true);
  view.setSession('new');
  assert.equal(signal.aborted, true);
  resolve();
  await loading;
  assert.equal(control.children[1].textContent.includes('旧中文'), false);
});
