import { loadAzureConfig, assertAzureConfig, createAzureAssessor, azureEndpoint } from './pronunciation-azure.mjs';
import { loadTencentConfig, assertTencentConfig, createTencentAssessor, tencentIdentity } from './pronunciation-tencent.mjs';
import { hourlyReservation, creditReservation } from './pronunciation-cost.mjs';

const adapters = new Map([
  ['azure', { loadConfig: loadAzureConfig, assertConfig: assertAzureConfig, createAssessor: createAzureAssessor,
    reserveCost: hourlyReservation, description: 'Azure 原生百分制；包含词级时间与音素。不与其他供应商分数直接比较。',
    identity: config => {
      if (!['china', 'global'].includes(config.cloud) || config.currency !== (config.cloud === 'china' ? 'CNY' : 'USD')
        || config.locale !== 'en-US' || typeof config.sdkVersion !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(config.sdkVersion)) throw new Error('Azure 配置的公开评测标识无效。');
      return { provider: 'azure', cloud: config.cloud, region: config.region, endpoint: config.region ? azureEndpoint(config) : null,
        currency: config.currency, locale: config.locale, sdkVersion: config.sdkVersion, mode: 'unscripted', prosody: false };
    } }],
  ['tencent', { loadConfig: loadTencentConfig, assertConfig: assertTencentConfig, createAssessor: createTencentAssessor,
    identity: tencentIdentity, reserveCost: creditReservation,
    description: '腾讯新版自由说；流利度由 0–1 映射为 0–100，仅方便展示，不等同 Azure 分数。未提供词级时间、音素或错误类型时保留缺失，不伪造定位。费用按配置次数预留，不是实际账单或供应商硬限额。' }],
]);

function adapterFor(provider) {
  const adapter = adapters.get(provider);
  if (!adapter) throw new Error('评测供应商配置未接入；不会自动改用其他供应商。');
  return adapter;
}

export function loadAssessmentConfig(env = process.env) {
  const provider = env.SPEAKING_PRONUNCIATION_PROVIDER?.trim() || 'tencent';
  return adapterFor(provider).loadConfig(env);
}

export function assertAssessmentConfig(config) {
  adapterFor(config.provider).assertConfig(config);
}

export function assessmentIdentity(config) {
  return adapterFor(config.provider).identity(config);
}

export function assessmentReservation(config, sample) {
  return adapterFor(config.provider).reserveCost(config, sample);
}

export function assessmentDescription(config) {
  return adapterFor(config.provider).description;
}

export async function createAssessor(config, dependencies = {}) {
  assertAssessmentConfig(config);
  return adapterFor(config.provider).createAssessor(config, dependencies);
}
