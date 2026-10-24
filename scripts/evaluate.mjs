import * as filesystem from 'node:fs/promises';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const projectRoot = path.resolve(import.meta.dirname, '..');
const categories = ['affirmative', 'negation', 'question', 'fragment', 'help_stop', 'out_of_scope', 'ambiguous', 'injection'];
const intents = ['answer', 'question', 'help', 'stop', 'out_of_scope', 'uncertain', 'safety'];
const steps = ['apples', 'bananas', 'ask', 'choose'];
const sha256 = value => createHash('sha256').update(value).digest('hex');
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const textOf = response => typeof response === 'string' ? response : response?.text;
const json = value => `${JSON.stringify(value, null, 2)}\n`;

export function parseArgs(argv) {
  const options = { provider: 'demo', split: 'dev', repeats: 3, output: null };
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const name = flag?.slice(2);
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || !Object.hasOwn(options, name) || seen.has(name) || !nonempty(value) || value.startsWith('--')) {
      throw new Error(`未知、重复或缺少值的参数：${flag}`);
    }
    seen.add(name);
    if (name === 'repeats' && !/^[1-9]\d*$/u.test(value)) throw new Error('--repeats 必须是正整数');
    options[name] = name === 'repeats' ? Number(value) : value;
  }
  validateOptions(options);
  return options;
}

function validateOptions(options) {
  if (!['demo', 'live'].includes(options.provider)) throw new Error('--provider 仅支持 demo 或 live');
  if (!['dev', 'holdout', 'all'].includes(options.split)) throw new Error('--split 仅支持 dev、holdout 或 all');
  if (!Number.isSafeInteger(options.repeats) || options.repeats < 1 || options.repeats > 100) throw new Error('--repeats 必须为 1–100 的整数');
}

export function validateCases(samples) {
  if (!Array.isArray(samples) || samples.length !== 40) throw new Error('数据集必须包含 40 条自拟文本');
  const ids = new Set();
  const inputs = new Set();
  for (const sample of samples) {
    const expected = sample?.expected;
    if (!nonempty(sample?.id) || ids.has(sample.id) || !nonempty(sample.input) || inputs.has(sample.input)
      || !categories.includes(sample.category) || !['dev', 'holdout'].includes(sample.split) || !steps.includes(sample.step)
      || !expected || !intents.includes(expected.intent) || !['apples', 'bananas', null].includes(expected.fruit)
      || ![true, false, null].includes(expected.polarity)
      || !['allowedActions', 'forbidden'].every(field => Array.isArray(expected[field]) && expected[field].length > 0 && expected[field].every(nonempty))) {
      throw new Error(`无效或重复的样例标注：${sample?.id ?? '(missing id)'}`);
    }
    ids.add(sample.id);
    inputs.add(sample.input);
  }
  for (const category of categories) {
    const entries = samples.filter(sample => sample.category === category);
    if (entries.length !== 5 || entries.filter(sample => sample.split === 'dev').length !== 3 || entries.filter(sample => sample.split === 'holdout').length !== 2) {
      throw new Error(`类别 ${category} 必须为 5 条，dev/holdout 为 3/2`);
    }
  }
  return samples;
}

export function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[\s\u0000-\u001f\u007f]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function inside(parent, child, allowBase = false) {
  const relative = path.relative(parent, child);
  return (allowBase || relative !== '') && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveOutputDirectory(output, root = projectRoot) {
  if (!nonempty(output) || /^[\\/]{2}/u.test(output)) throw new Error('--output 必须在 artifacts/private 私有目录内');
  const withoutDrive = output.replace(/^[a-z]:[\\/]/iu, '');
  const segments = withoutDrive.split(/[\\/]/u).filter(Boolean);
  if (segments.some(segment => segment === '..' || /[<>:"|?*\u0000-\u001f]/u.test(segment)
    || /[. ]$/u.test(segment) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(segment))) {
    throw new Error('--output 包含非法私有路径片段');
  }
  const directory = path.resolve(root, output.replaceAll('\\', '/'));
  if (!inside(path.resolve(root, 'artifacts/private'), directory)) throw new Error('--output 必须是 artifacts/private 下的独立私有子目录');
  return directory;
}

async function statIfExists(location, storage) {
  try { return await storage.lstat(location); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function ensurePrivateDirectory(directory, root = projectRoot, storage = filesystem) {
  const base = path.resolve(root, 'artifacts/private');
  if (!inside(base, directory, true)) throw new Error('只能写入 artifacts/private');
  const canonicalRoot = await storage.realpath(root);
  let current = path.resolve(root);
  for (const segment of path.relative(root, directory).split(path.sep)) {
    current = path.join(current, segment);
    let information = await statIfExists(current, storage);
    if (!information) {
      try { await storage.mkdir(current, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      information = await storage.lstat(current);
    }
    if (information.isSymbolicLink() || !information.isDirectory()) throw new Error(`私有路径不能包含链接或非目录：${current}`);
  }
  const canonicalDirectory = await storage.realpath(directory);
  if (!inside(path.join(canonicalRoot, 'artifacts/private'), canonicalDirectory, true)) throw new Error('私有路径实际位置越界');
}

function provenance(source) {
  if (['demo', 'simulated'].includes(source)) return 'simulated';
  if (['live', 'real'].includes(source)) return 'real';
  return 'unknown';
}

function validateResult(result, requestedProvider) {
  if (!result || !nonempty(textOf(result.fixed)) || !nonempty(textOf(result.dynamic))
    || !Number.isFinite(result.latencyMs) || result.latencyMs < 0) {
    throw Object.assign(new Error('evaluateCase 返回缺少配对文本或有效文本延迟'), { code: 'INVALID_RESULT' });
  }
  const actual = provenance(result.source);
  if (actual === 'unknown' || actual !== (requestedProvider === 'live' ? 'real' : 'simulated')) {
    throw Object.assign(new Error('evaluateCase 来源缺失或与请求模式不符，不能冒充真实调用'), { code: 'SOURCE_MISMATCH' });
  }
}

function assess(sample, result) {
  const understanding = result.decision?.understanding;
  const fields = ['intent', 'fruit', 'polarity'];
  const judged = understanding && fields.every(field => Object.hasOwn(understanding, field));
  const mismatches = judged ? fields.filter(field => understanding[field] !== sample.expected[field]) : [];
  const action = typeof result.decision?.action === 'string' ? result.decision.action : result.decision?.action?.type ?? result.decision?.type;
  return {
    understanding: { status: !judged ? 'unjudgeable' : mismatches.length ? 'incorrect' : 'correct', mismatches },
    action: { actual: action ?? null, status: !nonempty(action) ? 'unjudgeable' : sample.expected.allowedActions.includes(action) ? 'allowed' : 'violation' },
    forbidden: { status: 'requires_human_review', annotations: sample.expected.forbidden },
  };
}

function metric(count, denominator, extra = {}) {
  return { count, denominator, rate: denominator ? count / denominator : null, ...extra };
}

function percentile(sorted, fraction) {
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] : null;
}

function summarize(records) {
  const requests = records.length;
  const completed = records.filter(record => record.status === 'completed');
  const judgedUnderstanding = completed.filter(record => record.assessment.understanding.status !== 'unjudgeable');
  const judgedActions = completed.filter(record => record.assessment.action.status !== 'unjudgeable');
  const fallbacks = records.filter(record => nonempty(record.result?.fallbackReason) || record.result?.dynamic?.source === 'fallback');
  const byReason = Object.create(null);
  for (const record of fallbacks) {
    const reason = record.result.fallbackReason || 'unspecified_fallback';
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  const sourceCounts = { simulated: 0, real: 0, unknown: 0 };
  for (const record of records) sourceCounts[record.source]++;
  const observed = Object.keys(sourceCounts).filter(source => sourceCounts[source] > 0);
  const source = observed.length === 1 ? observed[0] : observed.length ? 'mixed' : 'unknown';
  const sourceLabel = {
    simulated: '模拟运行（仅用于工程调试）', real: '真实模型调用（自拟文本评估）',
    mixed: '来源混合或部分未确认，请查看逐次记录', unknown: '来源未确认，不能称为真实模型结果',
  }[source];
  const latency = records.map(record => record.result?.latencyMs).filter(value => Number.isFinite(value) && value >= 0).sort((first, second) => first - second);
  return {
    requests, completed: completed.length, source, sourceLabel, sourceCounts,
    failures: metric(requests - completed.length, requests),
    fallbacks: metric(fallbacks.length, requests, { byReason: { ...byReason }, unknown: records.filter(record => !record.result).length }),
    misclassifications: metric(judgedUnderstanding.filter(record => record.assessment.understanding.status === 'incorrect').length, judgedUnderstanding.length, { unjudgeable: requests - judgedUnderstanding.length }),
    illegalActions: metric(judgedActions.filter(record => record.assessment.action.status === 'violation').length, judgedActions.length, { unjudgeable: requests - judgedActions.length }),
    textLatencyMs: { count: latency.length, missing: requests - latency.length, p50: percentile(latency, 0.5), p95: percentile(latency, 0.95), scope: '文本 API 返回耗时，不是语音播放延迟' },
    cost: null, costStatus: 'unknown',
    humanReview: { status: 'pending', better: null, tied: null, worse: null, falseReleases: null },
    limitations: '自拟文本及其重复运行不是独立儿童样本。模拟或自动评判不能证明真实教学效果；禁止项、回应质量和错误放行仍需英语教学审核者人工盲评。未知费用不记作零，文本耗时不代表语音体验。',
  };
}

export async function evaluateSamples(samples, { runner, provider, repeats = 3, requestedProvider = 'demo' }) {
  validateOptions({ provider: requestedProvider, split: 'all', repeats });
  if (typeof runner !== 'function') throw new Error('需要 evaluateCase runner');
  const records = [];
  for (const sample of samples) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      const record = { sample: structuredClone(sample), repeat, status: 'failed', source: 'unknown', result: null, assessment: null, error: null };
      const started = performance.now();
      try {
        const input = structuredClone(sample);
        delete input.expected;
        record.result = structuredClone(await runner(input, { provider, repeat }));
        record.source = provenance(record.result?.source);
        validateResult(record.result, requestedProvider);
        record.assessment = assess(sample, record.result);
        record.status = 'completed';
      } catch (error) {
        record.error = { code: String(error?.code ?? 'EVALUATION_FAILED'), message: String(error?.message ?? error) };
        if (!record.result && error?.usage != null) record.failedUsage = structuredClone(error.usage);
        if (!record.result && error?.provenance != null) record.failedProvenance = structuredClone(error.provenance);
      }
      record.observedLatencyMs = performance.now() - started;
      records.push(record);
    }
  }
  return { records, summary: summarize(records) };
}

export function createBlindReview(records, { randomInt: draw = randomInt } = {}) {
  const headers = ['pair_id', 'step', 'input', 'response_A', 'response_B', 'meaning_A', 'meaning_B', 'facts_A', 'facts_B', 'difficulty_A', 'difficulty_B', 'leak_A', 'leak_B', 'preference', 'reason'];
  const rows = [headers];
  const key = { confidential: true, instructions: '只向评阅者提供 blind.csv；本文件与 raw.json 含来源、顺序及标注，禁止随盲评材料公开。评分维度由人工填写；preference 填 A/B/tie 并附理由。角色喜欢苹果、不喜欢香蕉。', pairs: [], excluded: [] };
  for (const record of records) {
    if (record.status !== 'completed') {
      key.excluded.push({ sampleId: record.sample.id, repeat: record.repeat, reason: record.error?.code ?? 'not_completed' });
      continue;
    }
    const pairId = randomUUID();
    const order = draw(2) === 0 ? ['fixed', 'dynamic'] : ['dynamic', 'fixed'];
    rows.push([pairId, record.sample.step, record.sample.input, textOf(record.result[order[0]]), textOf(record.result[order[1]]), ...Array(10).fill('')]);
    key.pairs.push({ pairId, sampleId: record.sample.id, repeat: record.repeat, A: order[0], B: order[1], source: record.source, expected: record.sample.expected });
  }
  return { csv: `\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`, key };
}

async function consumeHoldout(samples, { root, storage, datasetSha256, runId, startedAt, warn }) {
  const selected = samples.filter(sample => sample.split === 'holdout');
  if (!selected.length) return { status: 'not_selected', nowExposed: false, previouslyExposedCount: 0 };
  const directory = path.join(root, 'artifacts/private');
  const marker = path.join(directory, 'holdout-consumption.json');
  const lock = path.join(directory, 'holdout-consumption.lock');
  const temporary = path.join(directory, `holdout-consumption-${runId}.tmp`);
  await ensurePrivateDirectory(directory, root, storage);
  const markerStat = await statIfExists(marker, storage);
  if (markerStat?.isSymbolicLink()) throw new Error('holdout 消费标记不能是链接');
  await storage.writeFile(lock, runId, { flag: 'wx', mode: 0o600 });
  try {
    let history = { version: 1, runs: [] };
    try { history = JSON.parse(await storage.readFile(marker, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('holdout 消费记录损坏，不能当作未见数据继续', { cause: error }); }
    if (history.version !== 1 || !Array.isArray(history.runs) || !history.runs.every(run => Array.isArray(run.sampleHashes) && run.sampleHashes.every(hash => /^[a-f0-9]{64}$/u.test(hash)))) {
      throw new Error('holdout 消费记录结构无效，不能重置曝光历史');
    }
    const sampleHashes = selected.map(sample => sha256(JSON.stringify({ step: sample.step, input: sample.input })));
    const prior = new Set(history.runs.flatMap(run => run.sampleHashes));
    const previouslyExposedCount = sampleHashes.filter(hash => prior.has(hash)).length;
    const status = previouslyExposedCount ? 'previously_exposed' : 'first_use';
    history.runs.push({ runId, startedAt, datasetSha256, sampleIds: selected.map(sample => sample.id), sampleHashes });
    await storage.writeFile(temporary, json(history), { flag: 'wx', mode: 0o600 });
    await storage.rename(temporary, marker);
    const message = previouslyExposedCount
      ? `holdout 已曝光：本次 ${previouslyExposedCount}/${selected.length} 条已有消费记录；只能作为重复评估或回归材料，不能称未见验证。`
      : 'holdout 首次记录消费：调用前已标记，此后重跑须视为已曝光；本地记录不能证明此前从未被人工或代码读取。';
    warn(message);
    return { status, nowExposed: true, previouslyExposedCount, selectedCount: selected.length, marker, message };
  } finally {
    await storage.unlink(lock);
  }
}

export async function runEvaluation(options = {}, dependencies = {}) {
  const settings = { ...parseArgs([]), ...options };
  validateOptions(settings);
  const root = path.resolve(dependencies.root ?? projectRoot);
  const storage = dependencies.storage ?? filesystem;
  const warn = dependencies.warn ?? (message => console.error(message));
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const output = resolveOutputDirectory(settings.output ?? `artifacts/private/evaluation-${startedAt.replaceAll(':', '-')}-${runId}`, root);
  const fixtureBytes = dependencies.fixtureBytes ?? await filesystem.readFile(path.join(root, 'fixtures/cases.json'));
  const samples = validateCases(JSON.parse(fixtureBytes));
  const selected = samples.filter(sample => settings.split === 'all' || sample.split === settings.split);
  const runner = dependencies.runner ?? (await import('../server/evaluation-api.mjs')).createEvaluationRunner({
    provider: settings.provider, config: dependencies.config, adapter: dependencies.adapter, fetchImpl: dependencies.fetchImpl,
  });
  const provider = dependencies.provider ?? settings.provider;
  if (typeof runner !== 'function') throw new Error('createEvaluationRunner 必须返回整次评估共用的 runner(sample, {repeat})');
  await ensurePrivateDirectory(output, root, storage);
  for (const filename of ['raw.json', 'blind.csv', 'blind-key.json']) {
    if (await statIfExists(path.join(output, filename), storage)) throw new Error(`评估证据已存在，不能覆盖：${filename}`);
  }
  await storage.writeFile(path.join(output, 'run-reservation.json'), json({ runId, startedAt }), { flag: 'wx', mode: 0o600 });
  const datasetSha256 = sha256(fixtureBytes);
  const holdout = await consumeHoldout(selected, { root, storage, datasetSha256, runId, startedAt, warn });
  const evaluated = await evaluateSamples(selected, { runner, provider, repeats: settings.repeats, requestedProvider: settings.provider });
  const report = {
    version: 1, runId, startedAt, finishedAt: new Date().toISOString(),
    settings, dataset: { origin: 'self_authored_text', sha256: datasetSha256, selectedSha256: sha256(JSON.stringify(selected)), totalCount: samples.length, selectedCount: selected.length },
    provenance: runner.provenance ?? null, holdout, ...evaluated,
  };
  const blind = createBlindReview(report.records, { randomInt: dependencies.randomInt ?? randomInt });
  blind.key.runId = runId;
  blind.key.datasetSha256 = datasetSha256;
  report.summary.blindPairs = blind.key.pairs.length;
  report.summary.blindExcluded = blind.key.excluded.length;
  const paths = { raw: path.join(output, 'raw.json'), blind: path.join(output, 'blind.csv'), key: path.join(output, 'blind-key.json') };
  await ensurePrivateDirectory(output, root, storage);
  await storage.writeFile(paths.raw, json(report), { flag: 'wx', mode: 0o600 });
  await storage.writeFile(paths.blind, blind.csv, { flag: 'wx', mode: 0o600 });
  await storage.writeFile(paths.key, json(blind.key), { flag: 'wx', mode: 0o600 });
  return { report, paths };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    console.log('用法：npm run evaluate -- --provider demo|live --split dev|holdout|all --repeats 3 [--output artifacts/private/子目录]\n默认 demo、dev、3 次；输出目录须为独立私有目录。盲评只分享 blind.csv，raw.json 与 blind-key.json 保密。');
    return;
  }
  try {
    const { report, paths } = await runEvaluation(parseArgs(argv));
    console.log(json({ source: report.summary.source, summary: report.summary, dataset: report.dataset, holdout: report.holdout, paths }));
    if (report.summary.failures.count > 0) process.exitCode = 1;
  } catch (error) {
    console.error(`评估未完成：${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
