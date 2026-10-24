import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { course, initialState, actionFor, fixedResponse } from './course.mjs';
import { createProvider, loadConfig } from './providers.mjs';
import { produceResponse } from './engine.mjs';
import { fault, requireValue } from './errors.mjs';

function describeConfiguration({ provider, config, configSource, adapter, fetchImpl }) {
  let endpointOrigin = null;
  try { endpointOrigin = new URL(config.textBaseUrl).origin; } catch {}
  const provenance = {
    provider, implementation: adapter ? 'injected_adapter' : 'builtin_provider',
    transport: adapter ? 'adapter_managed' : fetchImpl ? 'injected' : 'default',
    configSource, configurationScope: adapter ? 'declared_adapter_config' : 'provider_config',
    protocol: configSource === 'adapter_unspecified' ? null : config.textProtocol,
    endpointOrigin: configSource === 'adapter_unspecified' ? null : endpointOrigin,
    models: provider === 'demo' || configSource === 'adapter_unspecified' ? null : {
      understand: config.textModel, generate: config.textModel, check: config.checkModel,
    },
    timeoutMs: config.timeoutMs, maxCalls: config.maxCalls, budgetScope: 'evaluation_run',
    budgetUnit: adapter ? 'adapter_method_attempts' : 'provider_request_attempts',
    courseVersion: course.version,
  };
  return { ...provenance, configSha256: createHash('sha256').update(JSON.stringify(provenance)).digest('hex') };
}

export function createEvaluationRunner({ provider = 'demo', adapter, config, fetchImpl } = {}) {
  requireValue(['demo', 'live'].includes(provider), 'INVALID_PROVIDER', '评估模式必须为 demo 或 live。');
  const resolvedConfig = structuredClone(config ? { ...loadConfig({}), ...config } : loadConfig(provider === 'live' && !adapter ? process.env : {}));
  requireValue(Number.isSafeInteger(resolvedConfig.maxCalls) && resolvedConfig.maxCalls > 0, 'INVALID_BUDGET', '评估整次调用预算必须为正整数。');
  const budget = { used: 0 };
  const service = adapter ?? createProvider({ mode: provider, config: resolvedConfig, budget, ...(fetchImpl ? { fetchImpl } : {}) });
  const source = service.mode ?? provider;
  const configSource = config ? 'explicit' : adapter ? 'adapter_unspecified' : provider === 'live' ? 'environment_or_defaults' : 'defaults';
  const provenance = describeConfiguration({ provider: source, config: resolvedConfig, configSource, adapter, fetchImpl });
  const boundedService = adapter ? Object.fromEntries(['understand', 'generate', 'check'].map(stage => [stage, async (...args) => {
    if (budget.used >= resolvedConfig.maxCalls) throw fault('PROVIDER_BUDGET', '本次评估的调用预算已用尽。', 429);
    budget.used++;
    return service[stage](...args);
  }])) : service;
  if (adapter) boundedService.mode = service.mode || provider;

  async function evaluate(sample) {
    const started = performance.now();
    const usageOffset = service.usage?.length ?? 0;
    const snapshot = () => ({
      usage: Array.isArray(service.usage) ? structuredClone(service.usage.slice(usageOffset)) : null,
      latencyMs: Math.round(performance.now() - started), source, provenance: structuredClone(provenance),
    });
    try {
      const state = { ...initialState(), step: sample.step };
      const signal = AbortSignal.timeout(resolvedConfig.timeoutMs);
      const understanding = await boundedService.understand({ text: sample.input, step: sample.step }, signal);
      const decision = actionFor(understanding, state);
      decision.understanding = understanding;
      const dynamic = await produceResponse(boundedService, sample.input, decision, state, signal);
      return {
        fixed: fixedResponse(decision.action), dynamic: dynamic.text, dynamicAudit: dynamic.audit ?? null,
        decision: { ...decision.action, understanding, informationComplete: decision.informationComplete, targetExpression: decision.targetExpression },
        ...snapshot(), fallbackReason: dynamic.fallbackReason,
      };
    } catch (error) {
      throw Object.assign(new Error(error?.message ?? String(error), { cause: error }), {
        code: error?.code ?? 'EVALUATION_FAILED', status: error?.status, ...snapshot(),
      });
    }
  }

  let pending = Promise.resolve();
  const runner = sample => {
    const input = structuredClone(sample);
    const evaluation = pending.then(() => evaluate(input));
    pending = evaluation.catch(() => {});
    return evaluation;
  };
  Object.defineProperties(runner, {
    provenance: { get: () => structuredClone(provenance) },
    budget: { get: () => ({ used: budget.used, maxCalls: resolvedConfig.maxCalls, unit: provenance.budgetUnit }) },
  });
  return runner;
}

export async function evaluateCase(sample, { runner, repeat, ...options } = {}) {
  const evaluate = runner ?? createEvaluationRunner(options);
  return evaluate(sample, { repeat });
}
