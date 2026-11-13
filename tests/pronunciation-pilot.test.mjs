import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

async function pilot() {
  assert.ok(await readFile(new URL('../scripts/pronunciation-pilot.mjs', import.meta.url)).then(() => true, () => false), '必须实现独立发音验证工具');
  return import('../scripts/pronunciation-pilot.mjs');
}

export function wave(seconds = 3) {
  const bytes = Buffer.alloc(44 + Math.floor(seconds * 16000) * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

const temporaryRoots = [];
after(async () => {
  for (const root of temporaryRoots) {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture(samples = [{ id: 'normal', file: 'normal.wav', category: 'normal', heardText: '<script>alert(1)</script>', notes: '成人测试' }]) {
  const root = await mkdtemp(path.join(tmpdir(), 'speaking-pilot-'));
  temporaryRoots.push(root);
  await mkdir(path.join(root, 'inputs'));
  await writeFile(path.join(root, 'inputs', 'normal.wav'), wave());
  await writeFile(path.join(root, 'inputs', 'samples.json'), JSON.stringify({ version: 1, adultOnly: true, samples }));
  return { root, manifest: path.join(root, 'inputs', 'samples.json') };
}

const config = { provider: 'azure', cloud: 'china', key: 'test-secret', region: 'chinaeast2', hourlyPrice: 3, currency: 'CNY', locale: 'en-US', sdkVersion: '1.52.0' };
const result = { status: 'assessed', segments: [{ text: 'Hello.', offset: 0, duration: 10000000, accuracy: 80, fluency: 90, words: [] }], issues: [] };
const tencentConfig = { provider: 'tencent', cloud: 'china', currency: 'CNY', region: 'china', locale: 'en-US', sdkVersion: 'native-ws-1',
  appId: '1234567890', secretId: 'private-id', secretKey: 'private-key', scoreCoeff: 4, unitPrice: 0.005, reservedUnits: 15 };

test('默认预检且 CLI 拒绝歧义、未知选项和无批次发送', async () => {
  const { parseArgs } = await pilot();
  assert.equal(parseArgs(['--manifest', 'samples.json']).send, false);
  for (const args of [[], ['--send-to-azure'], ['--manifest', 'x', '--send-to-azure'], ['--run', 'x', '--unknown'], ['--run', 'x', '--run', 'y'], ['--run', '../x'], ['--run', 'x', '--retry-failed']]) assert.throws(() => parseArgs(args));
  assert.equal(parseArgs(['--run', 'batch-1', '--send-to-azure']).send, true);
  assert.equal(parseArgs(['--run', 'batch-1', '--send-to-azure']).sendToAzure, true);
  assert.equal(parseArgs(['--run', 'batch-1', '--send-to-provider', '--max-cost', '1']).budget, 1);
  assert.throws(() => parseArgs(['--run', 'batch-1', '--send-to-provider', '--send-to-azure']));
});

test('成人清单严格校验，不接受未成年人、重复编号或参考答案字段', async () => {
  const { validateManifest } = await pilot();
  const good = { version: 1, adultOnly: true, samples: [{ id: 'a', file: 'a.wav', category: 'normal' }] };
  assert.doesNotThrow(() => validateManifest(good));
  for (const value of [{ ...good, adultOnly: false }, { ...good, samples: [] }, { ...good, samples: [...good.samples, ...good.samples] }, { ...good, samples: [{ ...good.samples[0], referenceText: 'Hello' }] }]) assert.throws(() => validateManifest(value));
});

test('预检导入私有副本、保留原始文件且不加载供应商或发送', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config, createAssessor: () => assert.fail('预检不能加载供应商') });
  assert.equal(imported.report.requests.length, 0);
  assert.equal(imported.report.samples[0].durationSeconds, 3);
  assert.equal(imported.report.costs.estimatedAmount, 0);
  assert.ok(imported.report.preflight.estimatedAmount > 0);
  assert.equal(imported.report.currency, 'CNY');
  assert.equal(imported.report.budget, 1);
  assert.ok((await readFile(path.join(imported.directory, 'report.html'), 'utf8')).includes('人民币'));
  assert.deepEqual(await readFile(path.join(input.root, 'inputs', 'normal.wav')), wave());
  assert.ok((await readFile(path.join(imported.directory, 'report.html'), 'utf8')).includes('&lt;script&gt;'));
  assert.equal(imported.report.expiresAt - imported.report.createdAt, 86400000);
});

test('发送前必须配置；成功缓存、跨批次不复用且失败不会自动重试', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  await assert.rejects(runPilot({ run: imported.report.runId, send: true }, { root: input.root, config: {} }), /配置/);
  let calls = 0;
  const dependencies = { root: input.root, config, createAssessor: async () => ({ assess: async () => { calls++; return result; } }) };
  const sent = await runPilot({ run: imported.report.runId, send: true }, dependencies);
  assert.equal(sent.report.requests.length, 1);
  assert.equal(sent.report.requests[0].status, 'succeeded');
  assert.equal(sent.report.costs.submittedSeconds, 3);
  assert.equal(sent.report.costs.actualBilledAmount, null);
  assert.equal(sent.report.costs.currency, 'CNY');
  assert.equal(sent.report.costs.estimatedAmount, 0.0025);
  assert.equal(sent.report.requests[0].cloud, 'china');
  await runPilot({ run: imported.report.runId, send: true }, dependencies);
  assert.equal(calls, 1);
  const other = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  const failure = await runPilot({ run: other.report.runId, send: true }, { ...dependencies, createAssessor: async () => ({ assess: async () => { calls++; throw new Error('test-secret https://private'); } }) });
  assert.equal(failure.report.requests[0].status, 'unknown');
  assert.equal(failure.report.costs.unknownCalls, 1);
  assert.equal(JSON.stringify(failure.report).includes('test-secret'), false);
  await runPilot({ run: other.report.runId, send: true }, dependencies);
  assert.equal(calls, 2);
  const retried = await runPilot({ run: other.report.runId, send: true, retryFailed: true }, dependencies);
  assert.equal(calls, 3);
  assert.equal(retried.report.requests.length, 2);
});

test('预检预算、过期和已取消时不请求；清理不删除用户原始录音', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  await assert.rejects(runPilot({ manifest: input.manifest, budget: 0.0001 }, { root: input.root, config }), /预算/);
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config, now: () => 1000 });
  await assert.rejects(runPilot({ run: imported.report.runId, send: true }, { root: input.root, config, now: () => 86401000 }), /过期|不存在/);
  await runPilot({ cleanup: imported.report.runId }, { root: input.root });
  assert.deepEqual(await readFile(path.join(input.root, 'inputs', 'normal.wav')), wave());
  assert.equal(await readFile(path.join(imported.directory, 'run.json')).then(() => true, () => false), false);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runPilot({ manifest: input.manifest }, { root: input.root, config, signal: controller.signal }), /abort|取消/iu);
});

test('导入拒绝损坏和超长音频，不发送、不生成评分', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  await writeFile(path.join(input.root, 'inputs', 'normal.wav'), wave(31));
  await assert.rejects(runPilot({ manifest: input.manifest }, { root: input.root, config }), /30/);
  await writeFile(path.join(input.root, 'inputs', 'normal.wav'), 'broken');
  await assert.rejects(runPilot({ manifest: input.manifest }, { root: input.root, config }));
});

test('导入样本编号不能造成原始副本与另一条规范化文件重名', async () => {
  const { runPilot } = await pilot();
  const input = await fixture([
    { id: 'normal', file: 'normal.wav', category: 'normal' },
    { id: 'normal-original', file: 'normal.wav', category: 'normal' },
  ]);
  await assert.rejects(runPilot({ manifest: input.manifest }, { root: input.root, config }), /重名/);
});

test('不带发送选项查看批次时不加载供应商，即使配置齐全', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  await runPilot({ run: imported.report.runId }, { root: input.root, config, createAssessor: () => assert.fail('查看不能加载SDK') });
});

test('修改导入录音后拒绝发送；跨区域缓存不能冒充已评测', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  const normalized = await readFile(path.join(imported.directory, 'normal.wav'));
  await writeFile(path.join(imported.directory, 'normal.wav'), wave(4));
  await assert.rejects(runPilot({ run: imported.report.runId, send: true }, { root: input.root, config,
    createAssessor: async () => ({ assess: () => assert.fail('音频变化后不能发送') }) }), /变化/);
  await writeFile(path.join(imported.directory, 'normal.wav'), normalized);
  let calls = 0;
  const createAssessor = async () => ({ assess: async () => { calls++; return result; } });
  const dependencies = { root: input.root, config, createAssessor };
  await runPilot({ run: imported.report.runId, send: true }, dependencies);
  await runPilot({ run: imported.report.runId, send: true }, { ...dependencies, config: { ...config, region: 'chinanorth2' } });
  assert.equal(calls, 2);
});

test('供应商返回异常投影不能持久化为成功分数', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  const sent = await runPilot({ run: imported.report.runId, send: true }, { root: input.root, config,
    createAssessor: async () => ({ assess: async () => ({ ...result, segments: [{ ...result.segments[0], accuracy: 500 }] }) }) });
  assert.equal(sent.report.requests[0].status, 'unknown');
  assert.equal(sent.report.requests[0].result, null);
});

test('取消当前请求后不继续后续样本，提交记录仍按未知费用保留', async () => {
  const { runPilot } = await pilot();
  const input = await fixture([
    { id: 'first', file: 'normal.wav', category: 'normal' },
    { id: 'second', file: 'normal.wav', category: 'pause' },
  ]);
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  const controller = new AbortController();
  let calls = 0;
  const sent = await runPilot({ run: imported.report.runId, send: true }, { root: input.root, config, signal: controller.signal,
    createAssessor: async () => ({ assess: async () => { calls++; controller.abort(); throw new Error('cancel'); } }) });
  assert.equal(calls, 1);
  assert.equal(sent.report.requests.length, 1);
  assert.equal(sent.report.requests[0].status, 'unknown');
});

test('预算累计包括失败请求，重试超过预算时不再次发送', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest, budget: 0.003 }, { root: input.root, config });
  let calls = 0;
  const dependencies = { root: input.root, config, createAssessor: async () => ({ assess: async () => { calls++; throw new Error('failed'); } }) };
  await runPilot({ run: imported.report.runId, send: true }, dependencies);
  await assert.rejects(runPilot({ run: imported.report.runId, send: true, retryFailed: true }, dependencies), /预算/);
  assert.equal(calls, 1);
});

test('Windows大小写不同的编号也不能重复', async () => {
  const { validateManifest } = await pilot();
  assert.throws(() => validateManifest({ version: 1, adultOnly: true, samples: [
    { id: 'Normal', file: 'normal.wav', category: 'normal' },
    { id: 'normal', file: 'normal.wav', category: 'normal' },
  ] }));
});

test('相同录音成功复用时报告说明来源，不冒充第二次请求', async () => {
  const { runPilot } = await pilot();
  const input = await fixture([
    { id: 'first', file: 'normal.wav', category: 'normal' },
    { id: 'second', file: 'normal.wav', category: 'normal' },
  ]);
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  let calls = 0;
  const sent = await runPilot({ run: imported.report.runId, send: true }, { root: input.root, config,
    createAssessor: async () => ({ assess: async () => { calls++; return result; } }) });
  assert.equal(calls, 1);
  assert.equal(sent.report.requests.length, 1);
  assert.ok((await readFile(path.join(sent.directory, 'report.html'), 'utf8')).includes('复用本批相同录音'));
});

test('已有成功结果的音频被替换时，缓存读取也必须拒绝', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  const dependencies = { root: input.root, config, createAssessor: async () => ({ assess: async () => result }) };
  await runPilot({ run: imported.report.runId, send: true }, dependencies);
  await writeFile(path.join(imported.directory, 'normal.wav'), wave(4));
  await assert.rejects(runPilot({ run: imported.report.runId }, dependencies), /变化/);
  await assert.rejects(runPilot({ run: imported.report.runId, send: true }, dependencies), /变化/);
});

test('国内批次切换全球配置可预览但禁止混算币种或自动发送', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config });
  const globalConfig = { ...config, cloud: 'global', region: 'eastasia', currency: 'USD', hourlyPrice: 1 };
  const dependencies = { root: input.root, config: globalConfig, createAssessor: () => assert.fail('币种错配不加载供应商') };
  const preview = await runPilot({ run: imported.report.runId }, dependencies);
  assert.equal(preview.report.currency, 'CNY');
  assert.equal(preview.report.preflight.currency, 'USD');
  assert.match(preview.report.preflight.warning, /币种/);
  await assert.rejects(runPilot({ run: imported.report.runId, send: true }, dependencies), /币种/);
  await assert.rejects(runPilot({ manifest: input.manifest, budgetUsd: 1 }, { root: input.root, config }), /max-usd/);
});

test('显式全球新批次保留美元预算，国内云配置失败不回退全球', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const globalConfig = { ...config, cloud: 'global', region: 'eastasia', currency: 'USD', hourlyPrice: 1 };
  const imported = await runPilot({ manifest: input.manifest }, { root: input.root, config: globalConfig });
  assert.equal(imported.report.budget, 0.20);
  const sent = await runPilot({ run: imported.report.runId, send: true }, { root: input.root, config: globalConfig,
    createAssessor: async () => ({ assess: async () => result }) });
  assert.equal(sent.report.costs.currency, 'USD');
  assert.equal(sent.report.costs.estimatedAmount, 0.00083333);
  assert.equal(sent.report.requests[0].endpoint.includes('.microsoft.com/'), true);
  await assert.rejects(runPilot({ run: imported.report.runId, send: true }, { root: input.root,
    config: { ...globalConfig, cloud: 'china' }, createAssessor: () => assert.fail('不能回退海外') }), /配置/);
});

test('旧美元记录迁移后仍是全球批次，不冒充国内结果或丢失已请求费用', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const globalConfig = { ...config, cloud: 'global', region: 'eastasia', currency: 'USD', hourlyPrice: 1 };
  const dependencies = { root: input.root, config: globalConfig, createAssessor: async () => ({ assess: async () => result }) };
  const imported = await runPilot({ manifest: input.manifest }, dependencies);
  const sent = await runPilot({ run: imported.report.runId, send: true }, dependencies);
  const saved = structuredClone(sent.report);
  saved.version = 1;
  saved.budgetUsd = saved.budget;
  delete saved.budget;
  delete saved.currency;
  for (const request of saved.requests) {
    const sample = saved.samples.find(entry => entry.id === request.sampleId);
    request.cacheKey = createHash('sha256').update(`${JSON.stringify({ audioHash: sample.audioHash, region: request.region,
      locale: request.locale, sdkVersion: request.sdkVersion, mode: 'unscripted', prosody: false }, null, 2)}\n`).digest('hex');
    request.hourlyUsd = request.hourlyPrice;
    for (const field of ['provider', 'cloud', 'currency', 'endpoint', 'hourlyPrice']) delete request[field];
  }
  await writeFile(path.join(sent.directory, 'run.json'), JSON.stringify(saved));
  const preview = await runPilot({ run: imported.report.runId }, { root: input.root, config });
  assert.equal(preview.report.version, 2);
  assert.equal(preview.report.currency, 'USD');
  assert.equal(preview.report.requests[0].cloud, 'global');
  assert.equal(preview.report.costs.estimatedAmount, 0.00083333);
  assert.equal(preview.report.preflight.plannedSamples, 1);
  assert.match(preview.report.preflight.warning, /币种/);
  await runPilot({ run: imported.report.runId, send: true }, { ...dependencies, createAssessor: async () => ({ assess: () => assert.fail('旧成功结果应复用') }) });
});

test('持久记录中修改请求币种或目的地，查看与发送均拒绝', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  const dependencies = { root: input.root, config, createAssessor: async () => ({ assess: async () => result }) };
  const imported = await runPilot({ manifest: input.manifest }, dependencies);
  const sent = await runPilot({ run: imported.report.runId, send: true }, dependencies);
  for (const changes of [{ currency: 'USD' }, { endpoint: 'wss://evil.example/' }, { cloud: 'global' }]) {
    const saved = structuredClone(sent.report);
    Object.assign(saved.requests[0], changes);
    await writeFile(path.join(sent.directory, 'run.json'), JSON.stringify(saved));
    await assert.rejects(runPilot({ run: imported.report.runId }, dependencies), /配置|请求/);
  }
});

test('腾讯预检、发送、缓存与按次数预留独立于 Azure SDK，不保存凭证', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  let calls = 0;
  const dependencies = { root: input.root, config: tencentConfig, createAssessor: async () => ({ assess: async () => { calls++; return result; } }) };
  const imported = await runPilot({ manifest: input.manifest }, dependencies);
  assert.equal(calls, 0);
  assert.equal(imported.report.preflight.estimatedAmount, 0.075);
  const sent = await runPilot({ run: imported.report.runId, send: true }, dependencies);
  assert.equal(calls, 1);
  assert.equal(sent.report.costs.estimatedAmount, 0.075);
  assert.equal(sent.report.costs.reservedCredits, 15);
  assert.equal(sent.report.costs.actualBilledAmount, null);
  assert.equal(sent.report.requests[0].provider, 'tencent');
  const saved = await readFile(path.join(sent.directory, 'run.json'), 'utf8');
  assert.equal(/private-key|private-id|signature/u.test(saved), false);
  await runPilot({ run: imported.report.runId, send: true }, dependencies);
  assert.equal(calls, 1);
  await assert.rejects(runPilot({ run: imported.report.runId, send: true, sendToAzure: true }, dependencies), /授权/);
  await runPilot({ run: imported.report.runId, send: true }, { ...dependencies, config: { ...tencentConfig, scoreCoeff: 1 } });
  assert.equal(calls, 2);
  const preview = await runPilot({ run: imported.report.runId }, { ...dependencies, config });
  assert.equal(preview.report.preflight.plannedSamples, 1);
  assert.match(await readFile(path.join(sent.directory, 'report.html'), 'utf8'), /预留不是实扣次数/);
});

test('腾讯失败仍占预留预算，重试与篡改计费记录不能绕过限制', async () => {
  const { runPilot } = await pilot();
  const input = await fixture();
  let calls = 0;
  const dependencies = { root: input.root, config: tencentConfig, createAssessor: async () => ({ assess: async () => { calls++; throw new Error('private-key'); } }) };
  await assert.rejects(runPilot({ manifest: input.manifest, budget: 0.05 }, dependencies), /预算/);
  const imported = await runPilot({ manifest: input.manifest, budget: 0.1 }, dependencies);
  const sent = await runPilot({ run: imported.report.runId, send: true }, dependencies);
  assert.equal(sent.report.costs.unknownCalls, 1);
  assert.equal(sent.report.costs.estimatedAmount, 0.075);
  await assert.rejects(runPilot({ run: imported.report.runId, send: true, retryFailed: true }, dependencies), /预算/);
  assert.equal(calls, 1);
  for (const changes of [{ reservedUnits: 0 }, { unitPrice: null }, { costReservation: { model: 'audio-seconds', unitPrice: 0, units: 1, amount: 0 } }, { endpoint: 'wss://evil.example' }]) {
    const saved = structuredClone(sent.report);
    Object.assign(saved.requests[0], changes);
    await writeFile(path.join(sent.directory, 'run.json'), JSON.stringify(saved));
    await assert.rejects(runPilot({ run: imported.report.runId }, dependencies), /配置|费用|计费/);
  }
});
