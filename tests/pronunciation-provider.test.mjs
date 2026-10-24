import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAssessmentConfig, assertAssessmentConfig, createAssessor, assessmentIdentity } from '../server/pronunciation-provider.mjs';
import { validateAssessmentResult } from '../server/pronunciation-assessment.mjs';

test('供应商入口默认腾讯，显式 Azure 国内版，未知供应商不降级', async () => {
  assert.equal(loadAssessmentConfig({}).provider, 'tencent');
  const config = loadAssessmentConfig({ SPEAKING_PRONUNCIATION_PROVIDER: 'azure', AZURE_SPEECH_REGION: 'chinaeast2', AZURE_SPEECH_KEY: 'secret', AZURE_SPEECH_HOURLY_PRICE: '3' });
  assert.equal(config.provider, 'azure');
  assert.equal(config.cloud, 'china');
  assert.doesNotThrow(() => assertAssessmentConfig(config));
  assert.throws(() => loadAssessmentConfig({ SPEAKING_PRONUNCIATION_PROVIDER: 'unknown' }), /供应商/);
  await assert.rejects(createAssessor({ ...config, provider: 'unknown' }), /供应商/);
  const identity = assessmentIdentity(config);
  assert.equal(identity.currency, 'CNY');
  assert.equal(identity.endpoint.includes('.azure.cn/'), true);
  assert.equal(JSON.stringify(identity).includes('secret'), false);
});

test('统一结果校验与 Azure SDK 无关，不可靠结果不能伪造零分', () => {
  const result = { status: 'assessed', segments: [{ text: 'Hello.', offset: 0, duration: 100, accuracy: 80, fluency: 90, words: [] }], issues: [] };
  assert.equal(validateAssessmentResult(result).segments[0].accuracy, 80);
  assert.throws(() => validateAssessmentResult({ ...result, segments: [{ ...result.segments[0], accuracy: null }] }));
  assert.equal(validateAssessmentResult({ status: 'unassessable', segments: [], issues: ['no-match'] }).status, 'unassessable');
});
