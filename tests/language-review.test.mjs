import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createEngine } from '../server/engine.mjs';
import { createStore } from '../server/store.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';
import { createCourses } from '../server/courses.mjs';
import { createOralCourse } from '../server/oral-course.mjs';

async function reviewModule() {
  const url = new URL('../server/language-review.mjs', import.meta.url);
  assert.ok(existsSync(url), '结束表达反馈需要通用模块');
  return import(url.href);
}

const attempt = (id, transcript, extra = {}) => ({ id, transcript, inputMode: 'audio', technicalError: null, ...extra });
const suggestion = (attemptId, original, better, kind = 'natural') => ({ attemptId, original, better, kind, explanationZh: '这样说更自然，意思没有改变。' });

const reviewDecisions = (...reasons) => ({ decisions: reasons.map((reason, index) => ({ index,
  decision: ['grammar_correction', 'natural_expression'].includes(reason) ? 'accept' : 'reject', reason })) });

test('没有改口标记也不纠正已自行修好的句子，保留同轮其他建议', async () => {
  const { reviewInput, validateReview } = await reviewModule();
  for (const [original, better, text] of [
    ['Where is you?', 'Where are you?', 'Where is you? Where are you?'],
    ['She like cats', 'She likes cats.', 'She like cats; SHE LIKES CATS!'],
    ["He don't swim.", "He doesn't swim.", "He don’t swim. He doesn’t swim."]
  ]) {
    const input = reviewInput({ attempts: [attempt('a', text), attempt('b', 'We can make a party together.')] },
      { course: { title: '任意场景', instructions: {} } });
    const remaining = suggestion('b', 'We can make a party together.', 'We can have a party together.');
    const items = validateReview({ items: [suggestion('a', original, better, 'correction'), remaining] }, input);
    assert.deepEqual(items.map(item => item.attemptId), ['b']);
  }
});

test('不把独立句子、部分匹配、先说对后说错误认为已经改口', async () => {
  const { reviewInput, validateReview } = await reviewModule();
  for (const text of ['Where are you? Where is you?', 'Where is you? Where are you going?',
    'Where is you? Where are you? Where is you?', 'Where is you? Elsewhere are you?']) {
    const input = reviewInput({ attempts: [attempt('a', text)] }, { course: { title: '任意场景', instructions: {} } });
    assert.equal(validateReview({ items: [suggestion('a', 'Where is you?', 'Where are you?', 'correction')] }, input).length, 1);
  }
  const input = reviewInput({ attempts: [attempt('a', 'I likes apples. I like bananas.')] },
    { course: { title: '任意场景', instructions: {} } });
  assert.equal(validateReview({ items: [suggestion('a', 'I likes apples.', 'I like apples.', 'correction')] }, input).length, 1);
});

test('逐项复核区分纠错与自然表达，拒绝无理由、漏项和矛盾裁决', async () => {
  const { validateCheckedReview } = await reviewModule();
  const items = [suggestion('a', 'I likes apples.', 'I like apples.', 'correction'),
    suggestion('b', 'We can make a party together.', 'We can have a party together.')];
  assert.deepEqual(validateCheckedReview(reviewDecisions('grammar_correction', 'natural_expression'), items), items);
  assert.deepEqual(validateCheckedReview(reviewDecisions('self_repaired', 'natural_expression'), items), [items[1]]);
  for (const result of [{ acceptedIndexes: [0, 1] }, reviewDecisions('natural_expression', 'natural_expression'),
    reviewDecisions('grammar_correction'), reviewDecisions('grammar_correction', 'invented_reason'),
    { decisions: [{ index: 0, decision: 'accept', reason: 'uncertain' }, { index: 1, decision: 'accept', reason: 'natural_expression' }] },
    { decisions: [{ index: 0, decision: 'accept', reason: 'grammar_correction' }, { index: 0, decision: 'reject', reason: 'uncertain' }] }]) {
    assert.throws(() => validateCheckedReview(result, items), { code: 'PROVIDER_INVALID' });
  }
  assert.deepEqual(validateCheckedReview(reviewDecisions('uncertain', 'already_appropriate'), items), []);
});

test('只回顾有效原话，拒绝自行纠正前的句子、虚构原话和超量反馈', async () => {
  const { reviewInput, validateReview } = await reviewModule();
  const input = reviewInput({ attempts: [attempt('a', 'Where is you? Oh no, got wrong. Where are you?'), attempt('b', 'We can make a party together.'),
    attempt('c', 'I likes apples.', { technicalError: 'ASR_UNCERTAIN' })] }, { course: { title: '口语练习', instructions: {} } });
  assert.equal(input.attempts.length, 2);
  assert.equal(validateReview({ items: [suggestion('b', 'We can make a party together.', 'We can have a party together.')] }, input).length, 1);
  assert.throws(() => validateReview({ items: [suggestion('a', 'Where is you?', 'Where are you?', 'correction')] }, input), { code: 'PROVIDER_INVALID' });
  assert.throws(() => validateReview({ items: [suggestion('c', 'I likes apples.', 'I like apples.', 'correction')] }, input), { code: 'PROVIDER_INVALID' });
  assert.throws(() => validateReview({ items: [suggestion('b', 'I likes apples.', 'I like apples.')] }, input), { code: 'PROVIDER_INVALID' });
  assert.throws(() => validateReview({ items: Array(4).fill(suggestion('b', 'We can make a party together.', 'We can have a party together.')) }, input), { code: 'PROVIDER_INVALID' });
});

test('推荐不反转否定、不补地点、不辱骂评分，逐项独立复核只保留可靠建议', async () => {
  const { reviewInput, validateReview, validateCheckedReview } = await reviewModule();
  const input = reviewInput({ attempts: [attempt('a', "I don't likes apples."), attempt('b', 'Invite your friends.'), attempt('c', 'We can make a party together.')] },
    { course: { title: '自编练习', instructions: {} } });
  assert.throws(() => validateReview({ items: [suggestion('a', "I don't likes apples.", 'I like apples.', 'correction')] }, input), { code: 'PROVIDER_INVALID' });
  assert.throws(() => validateReview({ items: [{ ...suggestion('c', 'We can make a party together.', 'We can have a party together.'), explanationZh: '你的英语太差了，扣分。' }] }, input), { code: 'PROVIDER_INVALID' });
  const items = validateReview({ items: [suggestion('b', 'Invite your friends.', 'Invite your friends home.', 'correction'), suggestion('c', 'We can make a party together.', 'We can have a party together.')] }, input);
  assert.deepEqual(validateCheckedReview(reviewDecisions('meaning_changed', 'natural_expression'), items), [items[1]]);
  assert.throws(() => validateCheckedReview({ decisions: [{ index: 3, decision: 'accept', reason: 'natural_expression' }] }, items), { code: 'PROVIDER_INVALID' });
});

async function setup(courseId = 'fruit-picnic', options = {}) {
  const provider = createProvider({ mode: 'demo' });
  const store = createStore();
  const oral = createOralCourse(JSON.parse(readFileSync(new URL('../fixtures/oral-config-example.json', import.meta.url), 'utf8')));
  const courses = courseId === oral.course.id ? createCourses({ oral }) : createCourses();
  const engine = createEngine({ store, courses, providerFactory: () => provider, ...options });
  let session = await engine.createSession('owner', { courseId, mode: 'dynamic' });
  session = await engine.submit('owner', session.id, { text: 'We can make a party together.', revision: session.revision, requestId: crypto.randomUUID() });
  return { provider, store, engine, session };
}

test('水果、课堂、电话共用结束反馈，读记录不生成，重复生成不计费或改成果', async () => {
  for (const courseId of ['fruit-picnic', 'classroom-example', 'surprise-party-oral-v1']) {
    const { provider, store, engine, session: active } = await setup(courseId);
    assert.equal(typeof engine.languageReview, 'function');
    let generated = 0;
    let checked = 0;
    provider.reviewLanguage = async input => { generated++; return { items: [suggestion(input.attempts[0].id, 'We can make a party together.', 'We can have a party together.')] }; };
    provider.checkLanguageReview = async () => { checked++; return reviewDecisions('natural_expression'); };
    if (active.status === 'active') await assert.rejects(engine.languageReview('owner', active.id, { revision: active.revision }), { code: 'REVIEW_NOT_READY' });
    const session = engine.stop('owner', active.id);
    const original = store.get(session.id);
    engine.get('owner', session.id);
    assert.equal(generated, 0);
    const result = await engine.languageReview('owner', session.id, { revision: session.revision });
    assert.equal(result.review.status, 'ready');
    assert.equal(result.review.items[0].kind, 'natural');
    assert.equal(result.review.items[0].better, 'We can have a party together.');
    const replay = await engine.languageReview('owner', session.id, { revision: session.revision });
    assert.deepEqual(replay.review, result.review);
    assert.equal(generated, 1);
    assert.equal(checked, 1);
    const current = store.get(session.id);
    for (const key of ['status', 'endReason', 'revision', 'courseVersion', 'attempts', 'conversation', 'completedGoals']) assert.deepEqual(current[key], original[key]);
    await assert.rejects(engine.languageReview('other', session.id, { revision: session.revision }), { code: 'NOT_FOUND' });
  }
});

test('反馈失败缓存为暂不可用，不能把任务完成撤销成错误', async () => {
  const { provider, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  let calls = 0;
  provider.reviewLanguage = async () => { calls++; throw Object.assign(new Error('fixture'), { code: 'PROVIDER_TIMEOUT' }); };
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.status, 'unavailable');
  await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(calls, 1);
  assert.equal(engine.get('owner', session.id).status, session.status);
});

test('通用结束链路过滤已改口的候选，独立复核与私有证据保留其他建议', async () => {
  const { provider, store, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  const record = store.get(session.id);
  record.attempts[0].transcript = 'Where is you? Where are you? We can make a party together.';
  store.set(record);
  let checked = 0;
  provider.reviewLanguage = async input => ({ items: [
    suggestion(input.attempts[0].id, 'Where is you?', 'Where are you?', 'correction'),
    suggestion(input.attempts[0].id, 'We can make a party together.', 'We can have a party together.')
  ] });
  provider.checkLanguageReview = async input => {
    checked++;
    assert.equal(input.items.length, 1);
    assert.equal(input.items[0].kind, 'natural');
    return reviewDecisions('natural_expression');
  };
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.status, 'ready');
  assert.equal(result.review.items.length, 1);
  const audit = store.get(session.id).privateAudits.at(-1);
  assert.equal(audit.candidate.items.length, 2);
  assert.deepEqual(audit.checked, reviewDecisions('natural_expression'));
  assert.equal(checked, 1);
  assert.equal(JSON.stringify(engine.get('owner', session.id)).includes('natural_expression'), false);
});

test('复核拒绝原因留在私有记录，不绕过复核或重试增加费用', async () => {
  const { provider, store, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  let generated = 0;
  let checked = 0;
  provider.reviewLanguage = async input => {
    generated++;
    return { items: [suggestion(input.attempts[0].id, 'We can make a party together.', 'We can have a party together.')] };
  };
  provider.checkLanguageReview = async () => { checked++; return reviewDecisions('uncertain'); };
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.status, 'ready');
  assert.deepEqual(result.review.items, []);
  assert.deepEqual(store.get(session.id).privateAudits.at(-1).checked, reviewDecisions('uncertain'));
  await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(generated, 1);
  assert.equal(checked, 1);
  assert.equal(engine.get('owner', session.id).status, session.status);
});

test('全部候选已自行修正时不再调用独立复核', async () => {
  const { provider, store, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  const record = store.get(session.id);
  record.attempts[0].transcript = 'She like cats. She likes cats.';
  store.set(record);
  provider.reviewLanguage = async input => ({ items: [suggestion(input.attempts[0].id, 'She like cats.', 'She likes cats.', 'correction')] });
  let checked = 0;
  provider.checkLanguageReview = async () => { checked++; return reviewDecisions('grammar_correction'); };
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.status, 'ready');
  assert.deepEqual(result.review.items, []);
  assert.equal(checked, 0);
});

test('策略升级不自动改历史或调用模型，显式生成后按新策略缓存', async () => {
  const { reviewPolicy } = await reviewModule();
  const { provider, store, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  const record = store.get(session.id);
  const previous = { policyVersion: 'end-language-review-v1', status: 'ready', partial: false, items: [] };
  record.languageReview = previous;
  store.set(record);
  let generated = 0;
  provider.reviewLanguage = async () => { generated++; return { items: [] }; };
  assert.deepEqual(engine.get('owner', session.id).languageReview, previous);
  assert.equal(generated, 0);
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.policyVersion, reviewPolicy);
  assert.notEqual(reviewPolicy, previous.policyVersion);
  await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(generated, 1);
});

test('建议生成并发复用，删除取消晚到结果，不复活会话', async () => {
  const { provider, store, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  provider.reviewLanguage = async () => { entered(); return new Promise(resolve => { release = resolve; }); };
  const first = engine.languageReview('owner', session.id, { revision: session.revision });
  const second = engine.languageReview('owner', session.id, { revision: session.revision });
  const observed = Promise.allSettled([first, second]);
  await started;
  engine.remove('owner', session.id);
  release({ items: [] });
  const results = await observed;
  assert.ok(results.every(result => result.status === 'rejected'));
  assert.equal(store.get(session.id), undefined);
});

test('自愿听取建议使用服务端正文并缓存，不能借接口合成任意文本', async () => {
  const { provider, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  provider.reviewLanguage = async input => ({ items: [suggestion(input.attempts[0].id, 'We can make a party together.', 'We can have a party together.')] });
  provider.checkLanguageReview = async () => reviewDecisions('natural_expression');
  const { review } = await engine.languageReview('owner', session.id, { revision: session.revision });
  let calls = 0;
  provider.synthesize = async ({ text }) => { calls++; assert.equal(text, review.items[0].better); return { bytes: Buffer.from('fake-audio'), mimeType: 'audio/wav' }; };
  const input = { revision: session.revision, itemId: review.items[0].id };
  const audio = await engine.languageReviewAudio('owner', session.id, input);
  assert.ok(audio.audioUrl);
  const cached = await engine.languageReviewAudio('owner', session.id, input);
  assert.equal(cached.audioUrl, audio.audioUrl);
  assert.equal(calls, 1);
  const mediaId = audio.audioUrl.split('/').at(-1);
  assert.equal(engine.getMedia('owner', session.id, mediaId).bytes.toString(), 'fake-audio');
  assert.throws(() => engine.getMedia('other', session.id, mediaId), { code: 'NOT_FOUND' });
  await assert.rejects(engine.languageReviewAudio('owner', session.id, { ...input, text: 'injected' }), { code: 'INVALID_REVIEW_REQUEST' });
});

test('真实适配器生成与独立复核保留费用记录，不加入每轮语义判定', async () => {
  const responses = [{ items: [] }, reviewDecisions()];
  const calls = [];
  const provider = createProvider({ mode: 'live', config: loadConfig({ SPEAKING_TEXT_API_KEY: 'test-only' }), fetchImpl: async (url, options) => {
    calls.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(responses.shift()) } }], usage: { prompt_tokens: 20, completion_tokens: 10 } }), { status: 200 });
  } });
  assert.equal(typeof provider.reviewLanguage, 'function');
  assert.deepEqual(await provider.reviewLanguage({ attempts: [], context: {} }), { items: [] });
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /self.correct|self-repair/iu);
  assert.equal(provider.usage[0].stage, 'generate');
  assert.deepEqual(await provider.checkLanguageReview({ attempts: [], items: [], context: {} }), reviewDecisions());
  assert.equal(provider.usage[1].stage, 'check');
  assert.equal(calls[0].max_tokens, 1200);
  assert.equal(calls[1].max_tokens, 1200);
  const { reviewPolicy } = await reviewModule();
  assert.equal(JSON.parse(calls[0].messages[1].content).reviewPolicy, reviewPolicy);
  assert.equal(JSON.parse(calls[1].messages[1].content).reviewPolicy, reviewPolicy);
  assert.match(calls[1].messages[0].content, /Do not reject natural merely because the original is understandable or has no grammar error/u);
  assert.match(calls[1].messages[0].content, /exactly one decision per item, including rejections/u);
});

test('最近有效输入有上限且标明不完整，不回顾技术失败', async () => {
  const { reviewInput } = await reviewModule();
  const input = reviewInput({ attempts: Array.from({ length: 25 }, (_, index) => attempt(String(index), `I like apples ${index}.`)) }, { course: { title: '新场景', instructions: {} } });
  assert.equal(input.attempts.length, 20);
  assert.equal(input.attempts[0].id, '5');
  assert.equal(input.partial, true);
  const empty = reviewInput({ attempts: [attempt('failed', 'I likes apples.', { technicalError: 'PROVIDER_TIMEOUT' })] }, { course: { title: '新场景', instructions: {} } });
  assert.equal(empty.attempts.length, 0);
});

test('真正超时也缓存失败，释放操作锁，不能反复产生额外费用', async () => {
  const { provider, engine, session: active } = await setup('fruit-picnic', { config: { ...loadConfig({}), timeoutMs: 20 } });
  const session = engine.stop('owner', active.id);
  let calls = 0;
  provider.reviewLanguage = async (input, signal) => {
    calls++;
    signal.throwIfAborted();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 100);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    return { items: [] };
  };
  const result = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(result.review.status, 'unavailable');
  await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(calls, 1);
});

test('生成中撤回数据授权，不继续复核或合成建议', async () => {
  const { provider, engine, session: active } = await setup();
  const session = engine.stop('owner', active.id);
  let authorized = true;
  let checked = 0;
  provider.reviewLanguage = async input => {
    authorized = false;
    return { items: [suggestion(input.attempts[0].id, 'We can make a party together.', 'We can have a party together.')] };
  };
  provider.checkLanguageReview = async () => { checked++; return reviewDecisions('natural_expression'); };
  const result = await engine.languageReview('owner', session.id, { revision: session.revision }, () => { if (!authorized) throw new Error('consent withdrawn'); });
  assert.equal(result.review.status, 'unavailable');
  assert.equal(checked, 0);
  assert.equal(engine.get('owner', session.id).status, session.status);
});

test('建议音频随正文、会话和有效期失效，费用只追加一次', async () => {
  let time = Date.now();
  const { provider, engine, store, session: active } = await setup('fruit-picnic', { now: () => time });
  const session = engine.stop('owner', active.id);
  provider.reviewLanguage = async input => {
    provider.usage.push({ stage: 'generate', estimatedCny: 0.01 });
    return { items: [suggestion(input.attempts[0].id, 'We can make a party together.', 'We can have a party together.')] };
  };
  provider.checkLanguageReview = async () => { provider.usage.push({ stage: 'check', estimatedCny: 0.01 }); return reviewDecisions('natural_expression'); };
  const { review } = await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(store.get(session.id).usage.filter(item => ['generate', 'check'].includes(item.stage)).length, 2);
  await engine.languageReview('owner', session.id, { revision: session.revision });
  assert.equal(store.get(session.id).usage.filter(item => ['generate', 'check'].includes(item.stage)).length, 2);
  provider.synthesize = async () => ({ bytes: Buffer.from('fixture'), mimeType: 'audio/wav' });
  const input = { revision: session.revision, itemId: review.items[0].id };
  const audio = await engine.languageReviewAudio('owner', session.id, input);
  const mediaId = audio.audioUrl.split('/').at(-1);
  const record = store.get(session.id);
  record.languageReview.items[0].better = 'Another expression.';
  store.set(record);
  assert.throws(() => engine.getMedia('owner', session.id, mediaId), { code: 'MEDIA_EXPIRED' });
  record.languageReview = review;
  store.set(record);
  time += 15 * 60 * 1000 + 1;
  assert.throws(() => engine.getMedia('owner', session.id, mediaId), { code: 'MEDIA_EXPIRED' });
  engine.remove('owner', session.id);
  await assert.rejects(engine.languageReviewAudio('owner', session.id, input), { code: 'NOT_FOUND' });
});
