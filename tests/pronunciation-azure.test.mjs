import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function azure() {
  assert.ok(await readFile(new URL('../server/pronunciation-azure.mjs', import.meta.url)).then(() => true, () => false), '必须实现Azure独立适配器');
  return import('../server/pronunciation-azure.mjs');
}

function sdkFixture(events = ['speech', 'speech', 'eof', 'end']) {
  const state = { closed: 0, prosody: false };
  const sdk = {
    SpeechConfig: { fromEndpoint(endpoint, key) { state.key = key; state.endpoint = endpoint.href; return { close() { state.closed++; } }; } },
    AudioStreamFormat: { getWaveFormatPCM: () => ({}) },
    AudioInputStream: { createPushStream: () => ({ write(bytes) { state.bytes = bytes; }, close() { state.closed++; } }) },
    AudioConfig: { fromStreamInput: () => ({ close() { state.closed++; } }) },
    PronunciationAssessmentGradingSystem: { HundredMark: 100 }, PronunciationAssessmentGranularity: { Phoneme: 1 },
    ResultReason: { RecognizedSpeech: 3, NoMatch: 0 }, PropertyId: { SpeechServiceResponse_JsonResult: 'json' },
    CancellationReason: { Error: 0, EndOfStream: 1 }, CancellationErrorCode: { NoError: 0 },
    PronunciationAssessmentConfig: class {
      constructor(...args) { state.parameters = args; }
      applyTo() {} enableProsodyAssessment() { state.prosody = true; }
    },
    SpeechRecognizer: class {
      close() { state.closed++; }
      stopContinuousRecognitionAsync(success) { success(); }
      startContinuousRecognitionAsync(success) {
        success();
        queueMicrotask(() => {
          for (const event of events) {
            if (event === 'speech') this.recognized(this, { result: { reason: 3, properties: { getProperty: () => JSON.stringify({ RecognitionStatus: 'Success', Offset: 0, Duration: 10000000, NBest: [{ Display: 'Hello.', PronunciationAssessment: { AccuracyScore: 80, FluencyScore: 90 }, Words: [{ Word: 'Hello', Offset: 0, Duration: 10000000, PronunciationAssessment: { AccuracyScore: 80 }, Phonemes: [{ Phoneme: 'h', PronunciationAssessment: { AccuracyScore: 75 } }] }] }] }) } } });
            if (event === 'nomatch') this.recognized(this, { result: { reason: 0 } });
            if (event === 'end') this.sessionStopped(this, {});
            if (event === 'cancel') this.canceled(this, { errorDetails: 'secret must not leak' });
            if (event === 'eof') this.canceled(this, { reason: 1, errorCode: 0 });
          }
        });
      }
    },
  };
  return { sdk, state };
}

test('配置默认国内云，拒绝云区域错配、域名注入和未知单价', async () => {
  const { loadAzureConfig, assertAzureConfig } = await azure();
  assert.throws(() => assertAzureConfig(loadAzureConfig({})), /配置/);
  const config = loadAzureConfig({ AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_REGION: 'chinaeast2', AZURE_SPEECH_HOURLY_PRICE: '3' });
  assert.equal(config.locale, 'en-US');
  assert.equal(config.cloud, 'china');
  assert.equal(config.currency, 'CNY');
  assert.doesNotThrow(() => assertAzureConfig(config));
  for (const region of ['https://evil.example', 'chinaeast2/evil', 'chinaeast2?key=secret', 'eastasia', 'chinaeast']) assert.throws(() => assertAzureConfig({ ...config, region }));
  for (const invalid of [{ cloud: 'unknown' }, { hourlyPrice: null }, { currency: 'USD' }, { endpoint: 'wss://evil.example' }]) assert.throws(() => assertAzureConfig({ ...config, ...invalid }));
  const old = loadAzureConfig({ AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_REGION: 'eastasia', AZURE_SPEECH_HOURLY_USD: '1' });
  assert.throws(() => assertAzureConfig(old), /配置/);
});

const globalConfig = { provider: 'azure', cloud: 'global', key: 'secret', region: 'eastasia', hourlyPrice: 1, currency: 'USD', locale: 'en-US', sdkVersion: '1.52.0' };

test('国内云使用明确的 azure.cn 端点，全球云必须显式选择', async () => {
  const { loadAzureConfig, createAzureAssessor } = await azure();
  for (const region of ['chinaeast2', 'chinanorth2', 'chinanorth3']) {
    const { sdk, state } = sdkFixture();
    const config = loadAzureConfig({ AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_REGION: region, AZURE_SPEECH_HOURLY_PRICE: '3' });
    const assessor = await createAzureAssessor(config, { sdk });
    await assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 });
    assert.equal(new URL(state.endpoint).hostname, `${region}.stt.speech.azure.cn`);
    assert.equal(state.key, 'secret');
  }
  const { sdk, state } = sdkFixture();
  const assessor = await createAzureAssessor(globalConfig, { sdk });
  await assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 });
  assert.equal(new URL(state.endpoint).hostname, 'eastasia.stt.speech.microsoft.com');
});

test('国内服务失败只关闭资源，不调用全球端点重试', async () => {
  const { loadAzureConfig, createAzureAssessor } = await azure();
  const config = loadAzureConfig({ AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_REGION: 'chinaeast2', AZURE_SPEECH_HOURLY_PRICE: '3' });
  const { sdk, state } = sdkFixture(['cancel']);
  let calls = 0;
  const fromEndpoint = sdk.SpeechConfig.fromEndpoint;
  sdk.SpeechConfig.fromEndpoint = (...args) => { calls++; return fromEndpoint(...args); };
  const assessor = await createAzureAssessor(config, { sdk });
  await assert.rejects(assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 }), /中止/);
  assert.equal(calls, 1);
  assert.equal(new URL(state.endpoint).hostname, 'chinaeast2.stt.speech.azure.cn');
});

test('连续自由表达保持所有分段，无参考文本且韵律关闭，并释放资源', async () => {
  const { createAzureAssessor } = await azure();
  const { sdk, state } = sdkFixture();
  const assessor = await createAzureAssessor(globalConfig, { sdk });
  const result = await assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 });
  assert.deepEqual(state.parameters, ['', 100, 1, false]);
  assert.equal(state.prosody, false);
  assert.equal(result.segments.length, 2);
  assert.equal(result.status, 'assessed');
  assert.equal(result.segments[0].words[0].phonemes[0].accuracy, 75);
  assert.ok(state.closed >= 3);
});

test('静音、取消和超时不返回零分；取消错误不泄露供应商细节', async () => {
  const { createAzureAssessor } = await azure();
  const config = globalConfig;
  const empty = await createAzureAssessor(config, sdkFixture(['nomatch', 'eof', 'end']));
  assert.equal((await empty.assess(Buffer.alloc(96000), { durationSeconds: 3 })).status, 'unassessable');
  const canceled = await createAzureAssessor(config, sdkFixture(['cancel']));
  await assert.rejects(canceled.assess(Buffer.alloc(96000), { durationSeconds: 3 }), error => !error.message.includes('secret'));
  const hanging = await createAzureAssessor(config, sdkFixture([]));
  await assert.rejects(hanging.assess(Buffer.alloc(96000), { durationSeconds: 3, timeoutMs: 10 }), /超时/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(hanging.assess(Buffer.alloc(96000), { durationSeconds: 3, signal: controller.signal }), /取消/);
});

test('缺少、越界与非数值评分不可评估，不能伪造整体分数', async () => {
  const { projectAzureSegment } = await azure();
  const raw = { RecognitionStatus: 'Success', Offset: 0, Duration: 100, NBest: [{ Display: 'Hello', PronunciationAssessment: { AccuracyScore: 90, FluencyScore: 80 }, Words: [] }] };
  assert.equal(projectAzureSegment(raw).accuracy, 90);
  assert.equal(Object.hasOwn(projectAzureSegment(raw), 'overall'), false);
  for (const value of [null, '90', -1, 101, NaN]) assert.throws(() => projectAzureSegment({ ...raw, NBest: [{ ...raw.NBest[0], PronunciationAssessment: { AccuracyScore: value, FluencyScore: 80 } }] }));
});

test('真实 SDK 正常结束音频流的 canceled 事件不是服务失败', async () => {
  const { createAzureAssessor } = await azure();
  const assessor = await createAzureAssessor(globalConfig, sdkFixture(['speech', 'eof', 'end']));
  assert.equal((await assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 })).status, 'assessed');
});

test('未确认音频完整结束时标记需人工核对，不当作有效完整评测', async () => {
  const { createAzureAssessor } = await azure();
  const assessor = await createAzureAssessor(globalConfig, sdkFixture(['speech', 'end']));
  const result = await assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 });
  assert.equal(result.status, 'unassessable');
  assert.ok(result.issues.includes('incomplete-stream'));
});

test('SDK初始化失败也释放已经创建的音频与配置资源', async () => {
  const { createAzureAssessor } = await azure();
  const { sdk, state } = sdkFixture();
  sdk.SpeechRecognizer = class { constructor() { throw new Error('constructor-failed'); } };
  const assessor = await createAzureAssessor(globalConfig, { sdk });
  await assert.rejects(assessor.assess(Buffer.alloc(96000), { durationSeconds: 3 }));
  assert.ok(state.closed >= 3);
});
