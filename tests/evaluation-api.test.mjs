import test from 'node:test';
import assert from 'node:assert/strict';
import * as evaluationApi from '../server/evaluation-api.mjs';
import { createProvider, loadConfig } from '../server/providers.mjs';

const sample = { id: 'runtime-test', step: 'apples', input: 'Yes, I do.' };
const understanding = { intent: 'answer', fruit: 'apples', polarity: true, targetExpression: true };
const generation = { text: 'Do you like bananas?' };
const approval = { ok: true, reason: 'test' };

function configuration(overrides = {}) {
  return { ...loadConfig({}), textKey: 'test-placeholder-only', textModel: 'test-text-model', checkModel: 'test-check-model', maxCalls: 10, ...overrides };
}

function scriptedFetch(contents) {
  const calls = [];
  return {
    calls,
    async fetchImpl(url, options) {
      const index = calls.length;
      calls.push({ url, body: JSON.parse(options.body) });
      assert.ok(index < contents.length, '不得超过预期的本地替身调用次数');
      const content = typeof contents[index] === 'string' ? contents[index] : JSON.stringify(contents[index]);
      return Response.json({ id: `local-request-${index + 1}`, choices: [{ message: { content } }], usage: { total_tokens: index + 1 } });
    },
  };
}

function runner(options) {
  assert.equal(typeof evaluationApi.createEvaluationRunner, 'function', '必须公开整次评估共用的 createEvaluationRunner');
  return evaluationApi.createEvaluationRunner(options);
}

test('公开 runner 跨样例和重复运行共用请求预算，达到上限后不再执行请求', async () => {
  const transport = scriptedFetch([understanding, generation, approval, understanding]);
  const evaluate = runner({ provider: 'live', config: configuration({ maxCalls: 4 }), fetchImpl: transport.fetchImpl });
  const first = await evaluate(sample, { repeat: 1 });
  const second = await evaluate({ ...sample, id: 'second' }, { repeat: 2 });
  await assert.rejects(evaluate(sample, { repeat: 3 }), error => {
    assert.equal(error.code, 'PROVIDER_BUDGET');
    assert.deepEqual(error.usage, []);
    return true;
  });
  assert.equal(transport.calls.length, 4);
  assert.deepEqual(first.usage.map(entry => entry.stage), ['understand', 'generate', 'check']);
  assert.deepEqual(second.usage.map(entry => entry.stage), ['understand']);
  assert.equal(second.fallbackReason, 'PROVIDER_BUDGET');
  assert.equal(evaluate.budget.used, 4);
  assert.equal(evaluate.budget.maxCalls, 4);
  assert.equal(evaluate.provenance.budgetScope, 'evaluation_run');
});

test('理解解析失败附带本条已发生请求用量和 provenance，保留原错误码', async () => {
  const config = configuration();
  const transport = scriptedFetch(['not-json']);
  const adapter = createProvider({ mode: 'live', config, fetchImpl: transport.fetchImpl });
  await assert.rejects(evaluationApi.evaluateCase(sample, { provider: 'live', config, adapter }), error => {
    assert.equal(error.code, 'PROVIDER_INVALID');
    assert.equal(error.usage?.length, 1);
    assert.equal(error.usage[0].usage.total_tokens, 1);
    assert.equal(error.provenance.models.understand, 'test-text-model');
    assert.ok(Number.isFinite(error.latencyMs));
    return true;
  });
});

test('复用 adapter 时成功和失败都只截取本条用量，历史结果是独立快照', async () => {
  const config = configuration();
  const transport = scriptedFetch([understanding, generation, approval, 'not-json', understanding, generation, approval]);
  const adapter = createProvider({ mode: 'live', config, fetchImpl: transport.fetchImpl });
  const first = await evaluationApi.evaluateCase(sample, { provider: 'live', config, adapter });
  let failure;
  await assert.rejects(evaluationApi.evaluateCase(sample, { provider: 'live', config, adapter }), error => { failure = error; return true; });
  const third = await evaluationApi.evaluateCase(sample, { provider: 'live', config, adapter });
  assert.equal(first.usage.length, 3);
  assert.equal(failure.usage?.length, 1);
  assert.equal(third.usage.length, 3);
  assert.deepEqual([first.usage, failure.usage, third.usage].flat().map(entry => entry.requestId), Array.from({ length: 7 }, (_, index) => `local-request-${index + 1}`));
  adapter.usage[0].usage.total_tokens = 999;
  assert.equal(first.usage[0].usage.total_tokens, 1);
});

test('同一 runner 并发调用串行归属用量，理解失败不会阻塞后续样例', async () => {
  const transport = scriptedFetch(['invalid-json', understanding, generation, approval]);
  const evaluate = runner({ provider: 'live', config: configuration(), fetchImpl: transport.fetchImpl });
  const [failed, completed] = await Promise.allSettled([evaluate(sample), evaluate({ ...sample, id: 'next' })]);
  assert.equal(failed.status, 'rejected');
  assert.equal(completed.status, 'fulfilled');
  assert.equal(failed.reason.usage.length, 1);
  assert.equal(completed.value.usage.length, 3);
  assert.deepEqual(completed.value.usage.map(entry => entry.requestId), ['local-request-2', 'local-request-3', 'local-request-4']);
});

test('provenance 只记录模型、配置来源与脱敏端点，不含密钥或 URL 凭证参数', async () => {
  const secrets = ['fake-text-secret', 'fake-speech-secret', 'fake-url-user', 'fake-url-password', 'fake-query-secret', 'fake-fragment-secret'];
  const config = configuration({
    textKey: secrets[0], speechKey: secrets[1],
    textBaseUrl: `https://${secrets[2]}:${secrets[3]}@provider.invalid/v1?token=${secrets[4]}#${secrets[5]}`,
  });
  const transport = scriptedFetch([understanding, generation, approval]);
  const evaluate = runner({ provider: 'live', config, fetchImpl: transport.fetchImpl });
  const response = await evaluate(sample);
  const provenance = response.provenance;
  assert.equal(provenance.configSource, 'explicit');
  assert.equal(provenance.endpointOrigin, 'https://provider.invalid');
  assert.deepEqual(provenance.models, { understand: 'test-text-model', generate: 'test-text-model', check: 'test-check-model' });
  assert.equal(provenance.transport, 'injected');
  assert.match(provenance.configSha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(provenance, evaluate.provenance);
  const serialized = JSON.stringify({ response, runner: evaluate.provenance });
  for (const secret of secrets) assert.ok(!serialized.includes(secret), secret);
  assert.ok(!serialized.includes('textKey'));
  assert.ok(!serialized.includes('speechKey'));
  config.textModel = 'changed-after-runtime-creation';
  provenance.models.understand = 'changed-result';
  assert.equal(evaluate.provenance.models.understand, 'test-text-model');
});

test('evaluateCase 可以复用明确创建的 runner，不能因调用包装函数重置预算', async () => {
  const transport = scriptedFetch([understanding]);
  const evaluate = runner({ provider: 'live', config: configuration({ maxCalls: 1 }), fetchImpl: transport.fetchImpl });
  const response = await evaluationApi.evaluateCase(sample, { runner: evaluate, repeat: 1 });
  assert.equal(response.fallbackReason, 'PROVIDER_BUDGET');
  await assert.rejects(evaluationApi.evaluateCase(sample, { runner: evaluate, repeat: 2 }), { code: 'PROVIDER_BUDGET' });
  assert.equal(transport.calls.length, 1);
});

test('注入 adapter 的阶段调用也受同一 runner 预算限制', async () => {
  const usage = [];
  const adapter = {
    mode: 'demo', usage,
    async understand() { usage.push({ stage: 'understand' }); return understanding; },
    async generate() { usage.push({ stage: 'generate' }); return generation; },
    async check() { usage.push({ stage: 'check' }); return approval; },
  };
  const evaluate = runner({ provider: 'demo', adapter, config: configuration({ maxCalls: 1 }) });
  assert.equal((await evaluate(sample)).fallbackReason, 'PROVIDER_BUDGET');
  await assert.rejects(evaluate(sample), { code: 'PROVIDER_BUDGET' });
  assert.deepEqual(usage, [{ stage: 'understand' }]);
  assert.equal(evaluate.provenance.budgetUnit, 'adapter_method_attempts');
});

test('adapter 未提供配置时模型和端点保持未知，不冒用默认供应商配置', () => {
  const evaluate = runner({ provider: 'live', adapter: { mode: 'live', usage: [] } });
  assert.equal(evaluate.provenance.configSource, 'adapter_unspecified');
  assert.equal(evaluate.provenance.models, null);
  assert.equal(evaluate.provenance.endpointOrigin, null);
  assert.equal(evaluate.provenance.protocol, null);
});
