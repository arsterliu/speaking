import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLanguageReview } from '../public/language-review-view.js';

function fixture() {
  const document = { createElement(tag) {
    return { tag, ownerDocument: document, children: [], textContent: '', listeners: {},
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
      addEventListener(type, callback) { this.listeners[type] = callback; },
      set innerHTML(value) { assert.fail(`Unsafe HTML: ${value}`); } };
  } };
  return Object.fromEntries(['panel', 'status', 'note', 'list', 'request', 'audioStatus'].map(key => [key, document.createElement('div')]));
}

test('结束卡片默认隐藏，准备或恢复记录不会请求或自动播放', () => {
  const elements = fixture();
  let requested = 0;
  let played = 0;
  const options = { request: () => requested++, listen: () => played++ };
  renderLanguageReview(elements, { status: 'active' }, options);
  assert.equal(elements.panel.hidden, true);
  renderLanguageReview(elements, { status: 'completed' }, { ...options, pending: true });
  assert.match(elements.status.textContent, /聊天已经结束/u);
  assert.equal(elements.request.hidden, true);
  renderLanguageReview(elements, { status: 'completed' }, options);
  assert.equal(elements.panel.hidden, false);
  assert.equal(elements.request.hidden, false);
  assert.equal(requested, 0);
  assert.equal(played, 0);
  elements.request.onclick();
  assert.equal(requested, 1);
  renderLanguageReview(elements, { status: 'stopped', endReason: 'safety' }, options);
  assert.equal(elements.panel.hidden, true);
  renderLanguageReview(elements, { status: 'completed', readOnly: true }, options);
  assert.equal(elements.panel.hidden, true);
});

test('最多三张安全文本卡片，区分纠正和更自然，自愿听取，不强制重录', () => {
  const elements = fixture();
  let listened;
  const item = { id: 'one', kind: 'natural', original: 'We can make a party.', better: 'We can have a party.', explanationZh: '<img onerror=bad()>办派对可以这样说。', inputMode: 'audio' };
  renderLanguageReview(elements, { status: 'completed', languageReview: { status: 'ready', partial: true, items: [item, { ...item, id: 'two', kind: 'correction' }, item, item] } }, { listen: id => { listened = id; } });
  assert.equal(elements.list.children.length, 3);
  const first = elements.list.children[0];
  assert.equal(first.children[0].textContent, '这样说更自然');
  assert.equal(elements.list.children[1].children[0].textContent, '试试这样说');
  assert.match(first.children[1].textContent, /可能有误/u);
  assert.equal(first.children[5].textContent, item.explanationZh);
  assert.equal(listened, undefined);
  first.children.at(-1).listeners.click();
  assert.equal(listened, 'one');
  assert.match(elements.status.textContent, /不用重新录音/u);
  assert.match(elements.note.textContent, /一部分/u);
});

test('空建议不冒充语言正确，失败不否定完成，离线禁止请求和播放', () => {
  const elements = fixture();
  renderLanguageReview(elements, { status: 'completed', languageReview: { status: 'ready', items: [] } });
  assert.match(elements.status.textContent, /没有要回顾的建议/u);
  renderLanguageReview(elements, { status: 'completed', languageReview: { status: 'unavailable', items: [] } });
  assert.match(elements.status.textContent, /不影响/u);
  renderLanguageReview(elements, { status: 'completed' }, { disabled: true });
  assert.equal(elements.request.disabled, true);
});

test('语音状态更新不替换原按钮，保留键盘操作位置', () => {
  const elements = fixture();
  const session = { status: 'completed', languageReview: { status: 'ready', items: [{ id: 'one', kind: 'natural', original: 'We can make a party.', better: 'We can have a party.', explanationZh: '这样说更自然。' }] } };
  renderLanguageReview(elements, session);
  const button = elements.list.children[0].children.at(-1);
  renderLanguageReview(elements, session, { audioBusy: true, audioItem: 'one' });
  assert.equal(elements.list.children[0].children.at(-1), button);
  assert.equal(button.disabled, true);
  renderLanguageReview(elements, session, { audioMessage: '听完啦。' });
  assert.equal(elements.list.children[0].children.at(-1), button);
  assert.equal(button.disabled, false);
});
