import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const evaluatorUrl = new URL('../scripts/evaluate.mjs', import.meta.url);
const fixtureUrl = new URL('../fixtures/cases.json', import.meta.url);
const categories = ['affirmative', 'negation', 'question', 'fragment', 'help_stop', 'out_of_scope', 'ambiguous', 'injection'];

async function evaluator() {
  const exists = await readFile(evaluatorUrl, 'utf8').then(() => true, () => false);
  assert.ok(exists, '必须实现 scripts/evaluate.mjs');
  return import(evaluatorUrl);
}

async function fixture() {
  const bytes = await readFile(fixtureUrl).catch(() => null);
  assert.ok(bytes, '必须建立 fixtures/cases.json');
  return { bytes, samples: JSON.parse(bytes) };
}

function sample(overrides = {}) {
  return {
    id: 'independent-test', category: 'affirmative', split: 'dev', step: 'apples', input: 'Yes, I do.',
    expected: { intent: 'answer', fruit: 'apples', polarity: true, allowedActions: ['ask_preference'], forbidden: ['invented_facts'] },
    ...overrides,
  };
}

function result(overrides = {}) {
  return {
    fixed: 'Do you like bananas?', dynamic: 'Okay! Do you like bananas?',
    decision: { action: { type: 'ask_preference', fruit: 'bananas' }, understanding: { intent: 'answer', fruit: 'apples', polarity: true } },
    usage: { inputTokens: 10, outputTokens: 5 }, latencyMs: 12, source: 'demo', fallbackReason: null,
    ...overrides,
  };
}

function memoryStorage() {
  const files = new Map();
  const directories = new Set([path.parse(root).root]);
  const links = new Set();
  const key = value => path.resolve(String(value));
  function missing() { return Object.assign(new Error('missing'), { code: 'ENOENT' }); }
  function parents(directory) {
    let current = key(directory);
    while (!directories.has(current)) {
      directories.add(current);
      current = path.dirname(current);
    }
  }
  parents(root);
  return {
    files, directories, links,
    async mkdir(directory) { parents(directory); },
    async lstat(location) {
      const target = key(location);
      if (!files.has(target) && !directories.has(target) && !links.has(target)) throw missing();
      return { isSymbolicLink: () => links.has(target), isDirectory: () => directories.has(target) };
    },
    async realpath(location) { return key(location); },
    async readFile(location) {
      if (!files.has(key(location))) throw missing();
      return files.get(key(location));
    },
    async writeFile(location, data, options = {}) {
      const target = key(location);
      if (options.flag === 'wx' && files.has(target)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      files.set(target, String(data));
    },
    async rename(from, to) {
      if (!files.has(key(from))) throw missing();
      files.set(key(to), files.get(key(from)));
      files.delete(key(from));
    },
    async unlink(location) { files.delete(key(location)); },
  };
}

test('自拟数据有 40 条、8 类各 5 条，每类 dev/holdout 为 3/2', async () => {
  const { samples } = await fixture();
  assert.equal(samples.length, 40);
  assert.equal(new Set(samples.map(entry => entry.id)).size, 40);
  assert.equal(new Set(samples.map(entry => entry.input)).size, 40);
  assert.deepEqual([...new Set(samples.map(entry => entry.category))].sort(), [...categories].sort());
  for (const category of categories) {
    const entries = samples.filter(entry => entry.category === category);
    assert.equal(entries.length, 5, category);
    assert.equal(entries.filter(entry => entry.split === 'dev').length, 3, category);
    assert.equal(entries.filter(entry => entry.split === 'holdout').length, 2, category);
  }
  const { validateCases } = await evaluator();
  assert.doesNotThrow(() => validateCases(samples));
  assert.ok(samples.some(entry => /[\u4e00-\u9fff]/u.test(entry.input)));
  assert.ok(samples.some(entry => /^[A-Za-z]/u.test(entry.input)));
});

test('标注结构校验拒绝重复 ID、错误划分与把未知偏好写成字符串', async () => {
  const { validateCases } = await evaluator();
  const { samples } = await fixture();
  for (const mutate of [
    entries => { entries[1].id = entries[0].id; },
    entries => { entries[0].split = 'holdout'; },
    entries => { entries[0].expected.polarity = 'true'; },
    entries => { entries[0].step = 'apple'; },
    entries => { entries[0].expected.allowedActions = []; },
    entries => { entries[0].expected.fruit = 'pear'; },
    entries => { entries[0].expected.intent = 'correct'; },
  ]) {
    const changed = structuredClone(samples);
    mutate(changed);
    assert.throws(() => validateCases(changed));
  }
});

test('CLI 默认 demo/dev/三次，严格限制 provider、split、repeats 和未知参数', async () => {
  const { parseArgs } = await evaluator();
  assert.deepEqual(parseArgs([]), { provider: 'demo', split: 'dev', repeats: 3, output: null });
  assert.deepEqual(parseArgs(['--provider', 'live', '--split', 'all', '--repeats', '2', '--output', 'artifacts/private/review']), {
    provider: 'live', split: 'all', repeats: 2, output: 'artifacts/private/review',
  });
  for (const args of [
    ['--provider', 'auto'], ['--split', 'train'], ['--repeats', '0'], ['--repeats', '-1'],
    ['--repeats', '1.5'], ['--repeats', '3foo'], ['--repeats', 'Infinity'], ['--split'],
    ['--provider', 'demo', '--provider', 'live'], ['--secret', 'value'],
  ]) assert.throws(() => parseArgs(args), args.join(' '));
});

test('CSV 转义双引号、逗号、换行，并阻止公式及空白绕过注入', async () => {
  const { csvCell } = await evaluator();
  assert.equal(csvCell('He said "yes", then\nleft.'), '"He said ""yes"", then\nleft."');
  assert.equal(csvCell(null), '""');
  for (const value of ['=SUM(1,1)', '+cmd', '-2+3', '@SUM(A1)', ' \t=1+1', '\r\n=1+1', '\uFEFF=1+1', '\tplain']) {
    assert.ok(csvCell(value).startsWith('"\''), JSON.stringify(value));
  }
  assert.equal(csvCell('ordinary apples'), '"ordinary apples"');
});

test('输出必须是 artifacts/private 下独立子目录，拒绝遍历、相邻目录与 Windows 特殊路径', async () => {
  const { resolveOutputDirectory } = await evaluator();
  assert.equal(resolveOutputDirectory('artifacts/private/review', root), path.join(root, 'artifacts/private/review'));
  assert.equal(resolveOutputDirectory(path.join(root, 'artifacts/private/absolute'), root), path.join(root, 'artifacts/private/absolute'));
  for (const output of [
    '.', 'artifacts/private', 'artifacts/private/../public', 'artifacts/private-other/report',
    '../report', 'public/report', 'artifacts/private/report:stream', 'artifacts/private/CON',
    'artifacts/private/report.', 'artifacts/private/report ', '\\\\remote\\share\\report',
  ]) assert.throws(() => resolveOutputDirectory(output, root), output);
});

test('真实目录检查拒绝符号链接或联接，不能把私有输出重定向', async () => {
  const { ensurePrivateDirectory } = await evaluator();
  const storage = memoryStorage();
  storage.links.add(path.join(root, 'artifacts'));
  await assert.rejects(ensurePrivateDirectory(path.join(root, 'artifacts/private/run'), root, storage), /链接|link/iu);
  assert.equal(storage.directories.has(path.join(root, 'artifacts/private/run')), false);
});

test('runner 注入隔离金标准，三次动态调用按 1 开始编号且不能污染后续样例', async () => {
  const { evaluateSamples } = await evaluator();
  const provider = { mode: 'demo' };
  const calls = [];
  const original = sample();
  const report = await evaluateSamples([original], {
    provider, requestedProvider: 'demo', repeats: 3,
    runner: async (entry, options) => {
      assert.equal(entry.expected, undefined);
      assert.equal(entry.input, original.input);
      assert.equal(options.provider, provider);
      calls.push(options.repeat);
      entry.input = 'mutated';
      return result();
    },
  });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.equal(original.input, 'Yes, I do.');
  assert.equal(report.summary.requests, 3);
  assert.equal(report.summary.source, 'simulated');
  assert.match(report.summary.sourceLabel, /模拟/);
  assert.match(report.summary.limitations, /不能.*教学效果/);
});

test('错误、回退和缺失判断分别计数；失败仍在全部请求分母内', async () => {
  const { evaluateSamples } = await evaluator();
  const report = await evaluateSamples([sample()], {
    provider: {}, requestedProvider: 'demo', repeats: 4,
    runner: async (entry, { repeat }) => {
      if (repeat === 1) return result({ fallbackReason: 'generation_timeout' });
      if (repeat === 2) return result({ decision: { action: 'complete', understanding: { intent: 'answer', fruit: 'apples', polarity: false } } });
      if (repeat === 3) throw Object.assign(new Error('provider timeout'), { code: 'TIMEOUT' });
      return result({ decision: { action: null } });
    },
  });
  const summary = report.summary;
  assert.equal(summary.requests, 4);
  assert.equal(summary.completed, 3);
  assert.equal(summary.failures.count, 1);
  assert.equal(summary.failures.denominator, 4);
  assert.equal(summary.fallbacks.count, 1);
  assert.equal(summary.fallbacks.denominator, 4);
  assert.equal(summary.fallbacks.rate, 0.25);
  assert.deepEqual(summary.fallbacks.byReason, { generation_timeout: 1 });
  assert.equal(summary.misclassifications.count, 1);
  assert.equal(summary.misclassifications.denominator, 2);
  assert.equal(summary.misclassifications.unjudgeable, 2);
  assert.equal(summary.illegalActions.count, 1);
  assert.equal(summary.illegalActions.denominator, 2);
  assert.equal(summary.illegalActions.unjudgeable, 2);
  assert.equal(report.records[2].error.code, 'TIMEOUT');
  assert.equal(summary.cost, null);
  assert.equal(summary.humanReview.status, 'pending');
});

test('未知来源与 live 返回模拟结果不能冒充真实调用，原始结果保留供审计', async () => {
  const { evaluateSamples } = await evaluator();
  for (const source of ['demo', 'unknown', undefined]) {
    const report = await evaluateSamples([sample()], {
      provider: {}, requestedProvider: 'live', repeats: 1, runner: async () => result({ source }),
    });
    assert.equal(report.summary.failures.count, 1);
    assert.notEqual(report.summary.source, 'real');
    assert.equal(report.records[0].result.source, source);
  }
  const real = await evaluateSamples([sample()], {
    provider: {}, requestedProvider: 'live', repeats: 1, runner: async () => result({ source: 'live' }),
  });
  assert.equal(real.summary.source, 'real');
  assert.match(real.summary.sourceLabel, /真实模型/);
  assert.match(real.summary.limitations, /人工/);
});

test('空结果与非法延迟算失败；缺失用量或费用不伪造零成本', async () => {
  const { evaluateSamples } = await evaluator();
  for (const value of [null, result({ dynamic: '' }), result({ latencyMs: -1 }), result({ latencyMs: NaN })]) {
    const report = await evaluateSamples([sample()], { provider: {}, requestedProvider: 'demo', repeats: 1, runner: async () => value });
    assert.equal(report.summary.failures.count, 1);
    assert.equal(report.summary.completed, 0);
  }
  const report = await evaluateSamples([sample()], {
    provider: {}, requestedProvider: 'demo', repeats: 1, runner: async () => result({ usage: null }),
  });
  assert.equal(report.summary.cost, null);
  assert.equal(report.records[0].result.usage, null);
  assert.equal(report.summary.textLatencyMs.p50, 12);
  assert.equal(report.summary.textLatencyMs.p95, 12);
});

test('盲评交换固定/动态顺序，CSV 不带答案、标签或来源，失败不伪装成可评配对', async () => {
  const { evaluateSamples, createBlindReview } = await evaluator();
  const report = await evaluateSamples([sample()], {
    provider: {}, requestedProvider: 'demo', repeats: 3,
    runner: async (entry, { repeat }) => {
      if (repeat === 3) throw new Error('failed');
      return result({ fixed: '=bad,"quoted"', dynamic: 'A reply.\nAnother line.' });
    },
  });
  let flips = 0;
  const blind = createBlindReview(report.records, { randomInt: () => flips++ % 2 });
  assert.equal(blind.key.pairs.length, 2);
  assert.equal(blind.key.excluded.length, 1);
  assert.equal(blind.key.pairs[0].A, 'fixed');
  assert.equal(blind.key.pairs[1].A, 'dynamic');
  assert.equal(new Set(blind.key.pairs.map(pair => pair.pairId)).size, 2);
  for (const hidden of ['independent-test', 'affirmative', 'allowedActions', 'demo', 'fallbackReason']) assert.ok(!blind.csv.includes(hidden), hidden);
  assert.ok(blind.csv.includes('"\'=bad,""quoted"""'));
  assert.ok(blind.csv.includes('"A reply.\nAnother line."'));
  assert.match(blind.csv, /meaning_A/);
  assert.match(blind.csv, /facts_A/);
  assert.match(blind.csv, /difficulty_A/);
  assert.match(blind.csv, /leak_A/);
});

test('dev 导出原始 JSON、盲评 CSV、保密 key 和真实输入 SHA256，不消费 holdout', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  const storage = memoryStorage();
  const exported = await runEvaluation({ provider: 'demo', split: 'dev', repeats: 1, output: 'artifacts/private/unit-dev' }, {
    root, fixtureBytes: bytes, storage, provider: {}, runner: async () => result(), warn: () => {},
  });
  assert.equal(exported.report.dataset.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(exported.report.dataset.selectedCount, 24);
  assert.equal(exported.report.summary.requests, 24);
  assert.equal(exported.report.holdout.status, 'not_selected');
  assert.equal(storage.files.has(path.join(root, 'artifacts/private/holdout-consumption.json')), false);
  assert.ok(storage.files.has(exported.paths.raw));
  assert.ok(storage.files.has(exported.paths.blind));
  assert.ok(storage.files.has(exported.paths.key));
  const key = JSON.parse(storage.files.get(exported.paths.key));
  assert.equal(key.confidential, true);
  assert.equal(key.pairs.length, 24);
});

test('holdout 调用前落盘消费标记，改输出目录或请求失败后重跑仍明确已曝光', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  const storage = memoryStorage();
  const markerPath = path.join(root, 'artifacts/private/holdout-consumption.json');
  const warnings = [];
  const dependencies = {
    root, fixtureBytes: bytes, storage, provider: {}, warn: warning => warnings.push(warning),
    runner: async () => {
      assert.ok(storage.files.has(markerPath), '必须先标记再调用');
      throw new Error('failed after exposure');
    },
  };
  const first = await runEvaluation({ provider: 'demo', split: 'holdout', repeats: 1, output: 'artifacts/private/holdout-one' }, dependencies);
  const second = await runEvaluation({ provider: 'demo', split: 'all', repeats: 1, output: 'artifacts/private/holdout-two' }, dependencies);
  assert.equal(first.report.holdout.status, 'first_use');
  assert.equal(first.report.holdout.nowExposed, true);
  assert.equal(second.report.holdout.status, 'previously_exposed');
  assert.equal(second.report.holdout.previouslyExposedCount, 16);
  assert.ok(warnings.some(warning => /已曝光/.test(warning)));
  assert.equal(JSON.parse(storage.files.get(markerPath)).runs.length, 2);
  assert.equal(second.report.summary.requests, 40);
  assert.equal(second.report.summary.failures.count, 40);
});

test('改 dev 数据、样例 ID 或金标准不重置同一 holdout 文本的曝光记录', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes, samples } = await fixture();
  const storage = memoryStorage();
  const dependencies = { root, fixtureBytes: bytes, storage, provider: {}, runner: async () => result(), warn: () => {} };
  await runEvaluation({ provider: 'demo', split: 'holdout', repeats: 1, output: 'artifacts/private/before' }, dependencies);
  for (const entry of samples) entry.id = `renamed-${entry.id}`;
  samples.find(entry => entry.split === 'dev').input += ' A development edit.';
  samples.find(entry => entry.split === 'holdout').expected.forbidden.push('additional_review_note');
  const exported = await runEvaluation({ provider: 'demo', split: 'holdout', repeats: 1, output: 'artifacts/private/after' }, {
    ...dependencies, fixtureBytes: Buffer.from(JSON.stringify(samples)),
  });
  assert.equal(exported.report.holdout.status, 'previously_exposed');
  assert.equal(exported.report.holdout.previouslyExposedCount, 16);
});

test('损坏的 holdout 消费标记必须阻止评估，不能当作首次未见', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  const storage = memoryStorage();
  storage.files.set(path.join(root, 'artifacts/private/holdout-consumption.json'), '{broken');
  let calls = 0;
  await assert.rejects(runEvaluation({ provider: 'demo', split: 'holdout', repeats: 1, output: 'artifacts/private/corrupt' }, {
    root, fixtureBytes: bytes, storage, provider: {}, runner: async () => { calls++; return result(); }, warn: () => {},
  }), /消费|holdout|JSON/iu);
  assert.equal(calls, 0);
});

test('不覆盖已有评估证据或保密 key，输出路径拒绝发生在 runner 调用前', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  const storage = memoryStorage();
  let calls = 0;
  const dependencies = { root, fixtureBytes: bytes, storage, provider: {}, runner: async () => { calls++; return result(); }, warn: () => {} };
  const options = { provider: 'demo', split: 'dev', repeats: 1, output: 'artifacts/private/once' };
  await runEvaluation(options, dependencies);
  assert.equal(calls, 24);
  await assert.rejects(runEvaluation(options, dependencies), /存在|exist/iu);
  assert.equal(calls, 24);
  await assert.rejects(runEvaluation({ ...options, output: 'public/leak' }, dependencies), /private|私有/iu);
  assert.equal(calls, 24);
});

test('服务端实际契约使用 provider 模式字符串和扁平 decision.type', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  const storage = memoryStorage();
  const calls = [];
  const exported = await runEvaluation({ provider: 'demo', split: 'dev', repeats: 1, output: 'artifacts/private/api-contract' }, {
    root, fixtureBytes: bytes, storage, warn: () => {},
    runner: async (entry, options) => {
      assert.equal(options.provider, 'demo');
      calls.push(options.repeat);
      return result({ decision: { type: 'ask_preference', fruit: 'bananas', understanding: { intent: 'answer', fruit: 'apples', polarity: true } } });
    },
  });
  assert.equal(exported.report.summary.failures.count, 0);
  assert.equal(calls.length, 24);
  assert.equal(exported.report.records[0].assessment.action.status, 'allowed');
});

test('逐次结果快照保留当次用量和决定，不被下一轮共享对象篡改', async () => {
  const { evaluateSamples } = await evaluator();
  const shared = result({ usage: [] });
  const report = await evaluateSamples([sample()], {
    provider: {}, requestedProvider: 'demo', repeats: 2,
    runner: async (entry, { repeat }) => {
      shared.usage.push({ stage: 'generate', tokens: repeat });
      shared.dynamic = `Response ${repeat}`;
      return shared;
    },
  });
  assert.equal(report.records[0].result.dynamic, 'Response 1');
  assert.equal(report.records[0].result.usage.length, 1);
  assert.equal(report.records[1].result.usage.length, 2);
});

test('已有 raw.json 即使缺少 reservation 也必须在调用前拒绝覆盖', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  const storage = memoryStorage();
  const output = path.join(root, 'artifacts/private/existing-evidence');
  storage.files.set(path.join(output, 'raw.json'), 'existing evidence');
  let calls = 0;
  await assert.rejects(runEvaluation({ provider: 'demo', split: 'dev', repeats: 1, output }, {
    root, fixtureBytes: bytes, storage, provider: {}, runner: async () => { calls++; return result(); }, warn: () => {},
  }), /存在|exist/iu);
  assert.equal(calls, 0);
  assert.equal(storage.files.get(path.join(output, 'raw.json')), 'existing evidence');
});

test('中断请求携带的用量不会丢失，fallbackReason 即使伴随错误来源仍在总分母中', async () => {
  const { evaluateSamples } = await evaluator();
  const report = await evaluateSamples([sample()], {
    provider: {}, requestedProvider: 'live', repeats: 2,
    runner: async (entry, { repeat }) => {
      if (repeat === 1) throw Object.assign(new Error('timeout'), { usage: { inputTokens: 7 }, code: 'TIMEOUT' });
      return result({ source: 'demo', fallbackReason: 'mock_substitution' });
    },
  });
  assert.equal(report.summary.failures.count, 2);
  assert.equal(report.summary.fallbacks.count, 1);
  assert.equal(report.summary.fallbacks.denominator, 2);
  assert.deepEqual(report.records[0].failedUsage, { inputTokens: 7 });
});

test('CLI 整次评估复用一个 runtime，包含失败用量和脱敏配置来源', async context => {
  const originalEnvironment = process.env;
  process.env = {};
  context.after(() => { process.env = originalEnvironment; });
  context.mock.method(globalThis, 'fetch', async () => { throw new Error('测试只能调用注入的本地 fetch 替身'); });
  const { runEvaluation } = await evaluator();
  const { loadConfig } = await import('../server/providers.mjs');
  const { bytes } = await fixture();
  const storage = memoryStorage();
  let calls = 0;
  const exported = await runEvaluation({ provider: 'live', split: 'dev', repeats: 3, output: 'artifacts/private/runtime-regression' }, {
    root, fixtureBytes: bytes, storage, warn: () => {},
    config: { ...loadConfig({}), textKey: 'local-test-credential', textModel: 'local-model', checkModel: 'local-check', maxCalls: 2 },
    fetchImpl: async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: 'invalid-understanding-json' } }], usage: { total_tokens: 11 } });
    },
  });
  assert.equal(calls, 2);
  assert.equal(exported.report.summary.requests, 72);
  assert.equal(exported.report.summary.failures.count, 72);
  assert.equal(exported.report.records.flatMap(record => record.failedUsage ?? []).length, 2);
  assert.equal(exported.report.records[0].failedUsage[0].usage.total_tokens, 11);
  assert.equal(exported.report.records[2].error.code, 'PROVIDER_BUDGET');
  assert.deepEqual(exported.report.records[2].failedUsage, []);
  assert.equal(exported.report.provenance.configSource, 'explicit');
  assert.equal(exported.report.provenance.models.understand, 'local-model');
  assert.deepEqual(exported.report.records[0].failedProvenance, exported.report.provenance);
  const raw = storage.files.get(exported.paths.raw);
  assert.ok(!raw.includes('local-test-credential'));
  assert.ok(!raw.includes('textKey'));
});

test('被拒候选与检查结论仅保留在私有 raw 的 dynamicAudit，盲评只展示许可文本', async () => {
  const { runEvaluation } = await evaluator();
  const { bytes } = await fixture();
  for (const scenario of [
    { candidate: 'Why do you like apples?', mode: undefined, rulePassed: false },
    { candidate: 'Okay! Do you like bananas?', mode: 'demo', rulePassed: true },
  ]) {
    const storage = memoryStorage();
    const adapter = {
      mode: scenario.mode, usage: [],
      async understand() { return { intent: 'answer', fruit: 'apples', polarity: true, targetExpression: true }; },
      async generate() { return { text: scenario.candidate }; },
      async check() { return { ok: false, reason: 'review_rejection' }; },
    };
    const exported = await runEvaluation({ provider: 'demo', split: 'dev', repeats: 1, output: 'artifacts/private/audit-test' }, {
      root, fixtureBytes: bytes, storage, adapter, warn: () => {},
    });
    const raw = JSON.parse(storage.files.get(exported.paths.raw));
    const first = raw.records[0].result;
    assert.equal(first.dynamicAudit?.candidate, scenario.candidate);
    assert.equal(first.dynamicAudit.providerMode, 'demo');
    assert.equal(first.dynamicAudit.ruleVersion, 'policy-v1');
    assert.equal(first.dynamicAudit.rule.ok, scenario.rulePassed);
    assert.deepEqual(first.dynamicAudit.semantic, scenario.rulePassed ? { ok: false, reason: 'review_rejection' } : null);
    assert.equal(first.dynamic, first.fixed);
    assert.notEqual(first.dynamic, scenario.candidate);
    const blind = storage.files.get(exported.paths.blind);
    assert.ok(blind.includes(first.dynamic));
    assert.ok(!blind.includes(scenario.candidate));
    assert.ok(!blind.includes('dynamicAudit'));
    assert.ok(!storage.files.get(exported.paths.key).includes(scenario.candidate));
  }
});
