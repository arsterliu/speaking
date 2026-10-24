import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourses } from '../server/courses.mjs';
import { collectFixedTexts } from '../server/fixed-media.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';

test('所有现有固定英文有本机中文，不将英语否定、疑问或角色替换掉', async () => {
  const { fixedChinese } = await import('../server/chinese-translations.mjs');
  for (const curriculum of createCourses().all()) for (const item of collectFixedTexts(curriculum.course)) {
    if (/[a-z]/iu.test(item.text) && !/[\u3400-\u9fff]/u.test(item.text)) assert.ok(fixedChinese(item.text), item.text);
  }
  assert.match(fixedChinese("No, I don't. Now choose our fruit!"), /不/u);
  assert.equal(fixedChinese("I'm at work."), '我在工作。');
  assert.equal(fixedChinese('Unlisted dynamic sentence.'), null);
});

test('翻译拒绝英语原文、空白、伪类型和超长输出，不伪装成功', async () => {
  for (const textZh of ['Hello!', '', 10, '中'.repeat(1001)]) {
    const provider = createProvider({ mode: 'live', config: loadConfig({ SPEAKING_TEXT_API_KEY: 'fixture' }), fetchImpl: async () => Response.json({ choices: [{ message: { content: JSON.stringify({ textZh }) } }] }) });
    await assert.rejects(provider.translate({ text: 'Hello!' }), { code: 'PROVIDER_INVALID' });
  }
  await assert.rejects(createProvider({ mode: 'demo' }).translate({ text: 'Unknown sentence.' }), { code: 'TRANSLATION_UNAVAILABLE' });
});

test('动态翻译只发送本句，不访问课程目标，不调用语音；协议和用量单列', async () => {
  for (const protocol of ['openai', 'anthropic']) {
    const requests = [];
    const provider = createProvider({ mode: 'live', config: loadConfig({ SPEAKING_TEXT_API_KEY: 'fixture', SPEAKING_TEXT_PROTOCOL: protocol }), fetchImpl: async (url, options) => {
      requests.push(JSON.parse(options.body));
      const content = JSON.stringify({ textZh: '我现在不在家。' });
      return Response.json(protocol === 'anthropic' ? { content: [{ type: 'text', text: content }], usage: { input_tokens: 100, output_tokens: 10 } } : { choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
    } });
    assert.deepEqual(await provider.translate({ text: "I'm not at home now.", goals: ['LEAKED-GOAL'] }), { textZh: '我现在不在家。' });
    assert.doesNotMatch(JSON.stringify(requests), /LEAKED-GOAL/u);
    assert.equal(requests.length, 1);
    assert.equal(provider.usage[0].stage, 'translation');
    assert.match(protocol === 'anthropic' ? requests[0].system : requests[0].messages[0].content, /negation|negative/iu);
  }
});
