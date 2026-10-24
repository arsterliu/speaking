import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPronunciation } from '../public/pronunciation-view.js';

function fixture() {
  const document = { createElement: tag => ({ tag, ownerDocument: document, textContent: '', value: '', dataset: {}, children: [],
    append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; },
    set innerHTML(value) { assert.fail(`Unsafe HTML: ${value}`); } }) };
  return Object.fromEntries(['panel', 'mode', 'modeGroup', 'modeHint', 'note', 'consent', 'consentLabel', 'consentText', 'reference', 'referenceGroup', 'referenceHint', 'request', 'status', 'result', 'costs'].map(key => [key, document.createElement('div')]));
}
const capability = { ready: true, provider: 'tencent', reservation: 0.075, budget: 1, currency: 'CNY' };
test('场景评测需成人确认且默认不调用；离线、未配置和无录音禁止发送', () => {
  const e = fixture(); let calls = 0;
  const session = { id: 'one', provider: 'live', attempts: [{ id: 'a', inputMode: 'audio', transcript: 'I like apples.' }] };
  const options = { capability, audioAvailable: true, assess: () => calls++ };
  renderPronunciation(e, session, options);
  assert.equal(calls, 0); assert.equal(e.request.disabled, true);
  e.consent.checked = true; renderPronunciation(e, session, options);
  assert.equal(e.request.disabled, false); e.request.onclick(); assert.equal(calls, 1);
  renderPronunciation(e, session, { ...options, disabled: true }); assert.equal(e.request.disabled, true);
  renderPronunciation(e, session, { ...options, capability: { ready: false, message: '配置缺失' } }); assert.equal(e.request.disabled, true);
  renderPronunciation(e, session, { ...options, audioAvailable: false }); assert.equal(e.request.disabled, true);
  renderPronunciation(e, { ...session, provider: 'demo' }, options); assert.equal(e.panel.hidden, true);
});
test('安全展示对应录音的原生维度和费用，失败及不可评估不伪造零分', () => {
  const e = fixture();
  const session = { provider: 'live', attempts: [{ id: 'a', inputMode: 'audio' }], pronunciationValidation: { currency: 'CNY', reservedAmount: 0.075, entries: [
    { attemptId: 'a', provider: 'tencent', status: 'succeeded', result: { status: 'assessed', segments: [{ text: '<img onerror=x()>', accuracy: 90, fluency: 80, words: [{ word: '<script>', accuracy: 65 }] }] } }
  ] } };
  renderPronunciation(e, session, { capability });
  assert.equal(e.request.hidden, true);
  assert.equal(e.result.children[0].children[0].textContent, '评测服务识别：<img onerror=x()>');
  assert.match(e.costs.textContent, /实际扣费未知/u);
  session.pronunciationValidation.entries[0].result = { status: 'unassessable', segments: [] };
  renderPronunciation(e, session, { capability });
  assert.match(e.status.textContent, /不记为零分/u); assert.equal(e.result.children.length, 0);
  session.pronunciationValidation.entries[0].status = 'failed'; session.pronunciationValidation.entries[0].message = '失败，不自动重试';
  renderPronunciation(e, session, { capability }); assert.match(e.status.textContent, /不自动重试/u);
  renderPronunciation(e, { ...session, attempts: [{ id: 'b', inputMode: 'audio' }] }, { capability });
  assert.equal(e.result.children.length, 0); assert.equal(e.request.hidden, false);
});

test('句子入口显示可核对转写，保留修改，验证词数并区分参考对齐与独立识别', () => {
  const e = fixture();
  const sentenceCapability = { ...capability, mode: 'sentence' };
  const session = { id: 'one', provider: 'live', attempts: [{ id: 'a', inputMode: 'audio', transcript: 'I like apples.' }] };
  const options = { capability: sentenceCapability, audioAvailable: true };
  renderPronunciation(e, session, options);
  assert.equal(e.reference.value, 'I like apples.');
  assert.equal(e.referenceGroup.hidden, false);
  assert.match(e.consentText.textContent, /文本.*一致.*录音和确认文本/u);
  assert.equal(e.request.disabled, true);
  e.reference.value = 'I like bananas.';
  e.consent.checked = true;
  renderPronunciation(e, session, options);
  assert.equal(e.reference.value, 'I like bananas.');
  assert.equal(e.request.disabled, false);
  e.reference.value = Array(31).fill('word').join(' ');
  renderPronunciation(e, session, options);
  assert.equal(e.request.disabled, true);
  assert.match(e.referenceHint.textContent, /超过腾讯句子评测.*百炼转写和正常对话不受/u);
  assert.equal(e.reference.value, Array(31).fill('word').join(' '));
  session.attempts.push({ id: 'b', inputMode: 'audio', transcript: 'Hello.' });
  renderPronunciation(e, session, options);
  assert.equal(e.reference.value, 'Hello.');
  assert.equal(e.consent.checked, false);
  session.pronunciationValidation = { currency: 'CNY', reservedAmount: 0.075, entries: [{ attemptId: 'b', identity: { mode: 'sentence' }, referenceText: 'Hello apples.', provider: 'tencent', status: 'succeeded', result: { status: 'assessed', segments: [{ text: 'Hello apples', accuracy: 80, fluency: 90, words: [{ word: 'apples', accuracy: null, errorType: 'Omission' }] }] } }] };
  renderPronunciation(e, session, options);
  assert.equal(e.reference.value, 'Hello apples.');
  assert.equal(e.reference.disabled, true);
  assert.match(e.result.children[0].children[0].textContent, /按确认文本对齐/u);
  assert.match(e.result.children[0].children[2].children[0].textContent, /未评分.*缺少词/u);
});

test('同段录音切换模式分别确认，成功与失败结果独立复用，刷新后不发送', () => {
  const e = fixture();
  const session = { id: 'one', provider: 'live', attempts: [{ id: 'a', inputMode: 'audio', transcript: 'I like apples.' }] };
  const options = { capability, audioAvailable: true };
  renderPronunciation(e, session, options);
  assert.equal(e.mode.value, 'sentence');
  assert.equal(e.referenceGroup.hidden, false);
  e.mode.value = 'unscripted';
  renderPronunciation(e, session, options);
  assert.equal(e.referenceGroup.hidden, true);
  e.consent.checked = true;
  e.mode.value = 'sentence';
  renderPronunciation(e, session, options);
  assert.equal(e.consent.checked, false);
  assert.equal(e.request.disabled, true);
  e.reference.value = 'I like bananas.';
  e.mode.value = 'unscripted';
  renderPronunciation(e, session, options);
  session.pronunciationValidation = { currency: 'CNY', reservedAmount: 0.075, entries: [
    { attemptId: 'a', provider: 'tencent', identity: { mode: 'unscripted' }, status: 'failed', message: '自由说失败，不自动重试' }
  ] };
  renderPronunciation(e, session, options);
  assert.equal(e.request.hidden, true);
  assert.match(e.status.textContent, /自由说失败/u);
  e.mode.value = 'sentence';
  renderPronunciation(e, session, options);
  assert.equal(e.request.hidden, false);
  assert.equal(e.reference.value, 'I like bananas.');
  assert.doesNotMatch(e.status.textContent, /失败/u);
  e.consent.checked = true;
  renderPronunciation(e, session, options);
  assert.equal(e.request.disabled, false);
  renderPronunciation(e, session, { ...options, pending: true });
  assert.equal(e.mode.disabled, true);
  assert.equal(e.request.disabled, true);
  renderPronunciation(e, session, { ...options, audioAvailable: false });
  assert.equal(e.request.disabled, true);
  assert.match(e.status.textContent, /不保留刚才的录音/u);
  session.pronunciationValidation.entries.push({ attemptId: 'a', provider: 'tencent', identity: { mode: 'sentence' }, referenceText: 'I like bananas.', status: 'succeeded', result: { status: 'assessed', segments: [{ text: 'I like bananas', accuracy: 80, fluency: 90, words: [] }] } });
  session.pronunciationValidation.reservedAmount = 0.15;
  const restored = fixture();
  renderPronunciation(restored, session, { capability });
  assert.equal(restored.mode.value, 'sentence');
  assert.equal(restored.request.hidden, true);
  assert.match(restored.result.children[0].children[0].textContent, /按确认文本对齐/u);
  restored.mode.value = 'unscripted';
  renderPronunciation(restored, session, { capability });
  assert.match(restored.status.textContent, /自由说失败/u);
  assert.equal(restored.request.hidden, true);
  assert.equal(restored.result.children.length, 0);
  session.attempts.push({ id: 'b', inputMode: 'audio', transcript: 'Hello.' });
  renderPronunciation(e, session, options);
  assert.equal(e.mode.value, 'sentence');
  assert.equal(e.consent.checked, false);
  assert.equal(e.request.hidden, false);
});
