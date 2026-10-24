import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { normalizeAudio } from '../server/audio.mjs';
import { loadAssessmentConfig, assertAssessmentConfig, createAssessor, assessmentIdentity, assessmentReservation, assessmentDescription } from '../server/pronunciation-provider.mjs';
import { pcmFromWave, validateAssessmentResult } from '../server/pronunciation-assessment.mjs';
import { createPilotStorage, validatePilotId } from './pronunciation-storage.mjs';

const projectRoot = path.resolve(import.meta.dirname, '..');
const categories = ['normal', 'mispronunciation', 'pause', 'self-correction', 'noise', 'silence'];
const formats = { '.wav': 'audio/wav', '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.mp4': 'audio/mp4', '.m4a': 'audio/mp4' };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => `${JSON.stringify(value, null, 2)}\n`;
const rounded = value => Number(value.toFixed(8));
const escape = value => String(value ?? '').replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

export function parseArgs(argv) {
  const options = { manifest: null, run: null, send: false, retryFailed: false, cleanup: null, cleanupExpired: false, budget: null, budgetUsd: null };
  const flags = { '--manifest': 'manifest', '--run': 'run', '--send-to-provider': 'send', '--send-to-azure': 'send', '--retry-failed': 'retryFailed', '--cleanup': 'cleanup', '--cleanup-expired': 'cleanupExpired', '--max-cost': 'budget', '--max-usd': 'budgetUsd' };
  const booleans = new Set(['send', 'retryFailed', 'cleanupExpired']);
  const seen = new Set();
  for (let index = 0; index < argv.length; index++) {
    const name = flags[argv[index]];
    if (!name || seen.has(name)) throw new Error('未知或重复的验证选项。请查看 --help。');
    seen.add(name);
    if (argv[index] === '--send-to-azure') options.sendToAzure = true;
    if (booleans.has(name)) options[name] = true;
    else {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error('验证选项缺少值。');
      options[name] = ['budget', 'budgetUsd'].includes(name) ? Number(value) : value;
    }
  }
  validateOptions(options);
  return options;
}

function validateOptions(options) {
  if ([options.manifest, options.run, options.cleanup, options.cleanupExpired].filter(Boolean).length !== 1) throw new Error('请选择导入、查看批次或清理中的一个操作。');
  if (options.send && !options.run) throw new Error('请先预检，再明确授权发送指定批次。');
  if (options.retryFailed && !options.send) throw new Error('重试须单独授权本批发送。');
  if (options.run) validatePilotId(options.run);
  if (options.cleanup) validatePilotId(options.cleanup);
  if (options.budget != null && options.budgetUsd != null) throw new Error('预算选项不能同时指定。');
  for (const amount of [options.budget, options.budgetUsd]) {
    if (amount != null && (!Number.isFinite(amount) || amount <= 0 || amount > 20 || options.cleanup || options.cleanupExpired)) throw new Error('预算必须为大于零、至多 20 的数值，只用于预检或发送。');
  }
}

export function validateManifest(manifest) {
  if (!manifest || Object.keys(manifest).some(key => !['version', 'adultOnly', 'samples'].includes(key)) || manifest.version !== 1 || manifest.adultOnly !== true
    || !Array.isArray(manifest.samples) || manifest.samples.length < 1 || manifest.samples.length > 20) throw new Error('清单须确认仅成人录音，并包含 1～20 条样本。');
  const ids = new Set();
  for (const sample of manifest.samples) {
    validatePilotId(sample?.id);
    if (ids.has(sample.id.toLowerCase()) || Object.keys(sample).some(key => !['id', 'file', 'category', 'heardText', 'notes'].includes(key))
      || typeof sample.file !== 'string' || !sample.file.trim() || !formats[path.extname(sample.file).toLowerCase()]
      || !categories.includes(sample.category) || ['heardText', 'notes'].some(key => sample[key] != null && (typeof sample[key] !== 'string' || sample[key].length > 2000))) throw new Error('样本清单格式无效、编号重复或录音格式不支持。');
    ids.add(sample.id.toLowerCase());
  }
  return manifest;
}

function cacheKey(sample, config) {
  let identity;
  try { identity = assessmentIdentity(config); } catch { identity = null; }
  return hash(json({ audioHash: sample.audioHash, identity }));
}

function matching(report, sample, config) {
  const key = cacheKey(sample, config);
  const attempts = report.requests.filter(request => request.cacheKey === key);
  return { attempts, success: attempts.findLast(request => request.status === 'succeeded' && request.result?.status === 'assessed') };
}

function updateCosts(report) {
  report.costs = {
    currency: report.currency, status: 'estimate-not-account-bill', actualBilledAmount: null,
    submittedSeconds: report.requests.reduce((total, request) => total + request.submittedSeconds, 0),
    calls: report.requests.length, unknownCalls: report.requests.filter(request => request.status !== 'succeeded').length,
    estimatedAmount: rounded(report.requests.reduce((total, request) => total + assessmentReservation(request, { durationSeconds: request.submittedSeconds }).amount, 0)),
    reservedCredits: report.requests.reduce((total, request) => total + (request.costReservation?.model === 'reserved-credits' ? request.costReservation.units : 0), 0),
    exclusions: ['百炼识别、对话与语音合成', '报价外税费、账号优惠及重试差异；不自动换汇', '人工试听与录音准备'],
  };
}

function preflight(report, config, budget, retryFailed = false) {
  const planned = report.samples.filter(sample => {
    const { success, attempts } = matching(report, sample, config);
    return !success && (!attempts.length || retryFailed);
  });
  const audioSeconds = planned.reduce((total, sample) => total + Math.ceil(sample.durationSeconds), 0);
  let identity = null;
  try { identity = assessmentIdentity(config); } catch {}
  let estimates = null;
  try { if (identity?.endpoint) estimates = planned.map(sample => assessmentReservation(config, sample)); } catch {}
  const estimatedAmount = estimates ? rounded(estimates.reduce((total, cost) => total + cost.amount, 0)) : null;
  const sameCurrency = report.currency === config.currency;
  if (sameCurrency && estimatedAmount !== null && report.costs.estimatedAmount + estimatedAmount > budget) throw new Error('本批已请求费用加预计新增费用超过预算；未发送新录音。');
  return {
    ...identity, destination: identity ? `${identity.provider} / ${identity.cloud}` : '未配置可靠目的地',
    hourlyPrice: config.hourlyPrice ?? null, unitPrice: config.unitPrice ?? null, reservedUnits: config.reservedUnits ?? null,
    description: identity ? assessmentDescription(config) : '', currency: config.currency ?? report.currency,
    plannedSamples: planned.length, audioSeconds, estimatedAmount, budget, budgetCurrency: report.currency,
    warning: !sameCurrency ? '本批与当前配置币种不同，禁止发送；请重新导入独立批次，不自动换汇。' : '默认不发送。估算不是账户硬限额；人工听写不发往评测服务。',
  };
}

function migrateSaved(report) {
  if (report?.version !== 1) return report;
  if (!Array.isArray(report.samples) || !Array.isArray(report.requests)) throw new Error('本机验证记录损坏。');
  report.version = 2;
  report.currency = 'USD';
  report.budget = report.budgetUsd;
  delete report.budgetUsd;
  for (const request of report.requests) {
    const sample = report.samples.find(entry => entry.id === request.sampleId);
    const oldKey = hash(json({ audioHash: sample?.audioHash, region: request.region, locale: request.locale,
      sdkVersion: request.sdkVersion || '1.52.0', mode: 'unscripted', prosody: false }));
    if (request.cacheKey !== oldKey) throw new Error('本机旧请求缓存记录无效。');
    Object.assign(request, { provider: 'azure', cloud: 'global', currency: 'USD', hourlyPrice: request.hourlyUsd, sdkVersion: request.sdkVersion || '1.52.0' });
    delete request.hourlyUsd;
    request.endpoint = assessmentIdentity(request).endpoint;
    request.cacheKey = cacheKey(sample, request);
  }
  return report;
}

function validateSaved(report, id) {
  report = migrateSaved(report);
  if (report?.version !== 2 || report.adultOnly !== true || !['CNY', 'USD'].includes(report.currency) || report.runId !== id || !Number.isFinite(report.createdAt) || report.expiresAt !== report.createdAt + 86400000
    || !Number.isFinite(report.budget) || report.budget <= 0 || report.budget > 20 || !Array.isArray(report.samples) || !report.samples.length || report.samples.length > 20
    || !Array.isArray(report.requests) || report.requests.length > 100) throw new Error('本机验证记录损坏，不能继续发送或自动清理。');
  const ids = new Set();
  for (const sample of report.samples) {
    validatePilotId(sample.id);
    if (ids.has(sample.id) || sample.audioFile !== `${sample.id}.wav` || !/^[a-f0-9]{64}$/u.test(sample.audioHash)
      || !/^[a-f0-9]{64}$/u.test(sample.originalHash) || !Number.isFinite(sample.durationSeconds) || sample.durationSeconds <= 0 || sample.durationSeconds > 30
      || !Object.keys(formats).some(extension => sample.originalFile === `${sample.id}-original${extension}`) || !categories.includes(sample.category)
      || ['heardText', 'notes'].some(key => typeof sample[key] !== 'string' || sample[key].length > 2000)) throw new Error('本机验证样本记录无效。');
    ids.add(sample.id);
  }
  if (report.samples.reduce((total, sample) => total + Math.ceil(sample.durationSeconds), 0) > 600) throw new Error('验证音频总时长超过 600 秒。');
  for (const request of report.requests) {
    if (!ids.has(request.sampleId) || !/^[a-f0-9]{64}$/u.test(request.cacheKey) || !['submitted', 'succeeded', 'unknown'].includes(request.status)
      || !Number.isSafeInteger(request.submittedSeconds) || request.submittedSeconds <= 0 || request.submittedSeconds > 30
      || request.currency !== report.currency) throw new Error('本机请求记录无效。');
    const identity = assessmentIdentity(request);
    if (!identity.endpoint || request.mode !== identity.mode || request.prosody !== identity.prosody
      || request.cacheKey !== cacheKey(report.samples.find(sample => sample.id === request.sampleId), request)) throw new Error('本机请求目的地或缓存记录无效。');
    const reservation = assessmentReservation(request, { durationSeconds: request.submittedSeconds });
    if ((request.costReservation && json(request.costReservation) !== json(reservation))
      || (!request.costReservation && request.provider !== 'azure')) throw new Error('本机请求费用预留记录无效。');
    if (request.status === 'succeeded') request.result = validateAssessmentResult(request.result);
  }
  updateCosts(report);
  return report;
}

export function renderPilotReport(report) {
  const currencyLabel = report.currency === 'CNY' ? '人民币' : '美元';
  const plannedCurrencyLabel = report.preflight?.currency === 'CNY' ? '人民币' : '美元';
  const cards = report.samples.map(sample => {
    const requests = report.requests.filter(request => request.sampleId === sample.id);
    const recent = matching(report, sample, report.preflight ?? {}).success ?? requests.filter(request => request.cacheKey === cacheKey(sample, report.preflight ?? {})).at(-1);
    const result = recent?.result;
    const segments = (result?.segments ?? []).map(segment => `<section><p>自动识别（可能有误）：${escape(segment.text)}</p><p>准确度 ${escape(segment.accuracy)} · 流畅度 ${escape(segment.fluency)} · 位置 ${escape(segment.offset / 10000000)} 秒</p><ul>${(segment.words ?? []).map(word => `<li>${escape(word.word)}：${escape(word.accuracy)}（${escape(word.errorType ?? '未提供错误类型')}）<small> ${word.offset === null ? '未提供词级时间' : `位置 ${escape(word.offset / 10000000)} 秒`} · ${(word.phonemes ?? []).map(phoneme => `${escape(phoneme.phoneme)} ${escape(phoneme.accuracy)}`).join(' · ') || '未提供音素结果'}</small></li>`).join('')}</ul></section>`).join('');
    const state = !recent ? requests.length ? '其他配置已有请求；当前配置尚未发送' : '尚未发送' : recent.status !== 'succeeded' ? '评测失败或中断，费用未知；未自动重试' : result?.status !== 'assessed' ? '不可评估／需人工确认，不显示零分' : '已评测，仍需人工试听核对';
    return `<article><h2>${escape(sample.id)} · ${escape(sample.category)}</h2><audio controls preload="none" src="${escape(sample.audioFile)}"></audio><p>${escape(sample.durationSeconds)} 秒 · ${state}${recent && recent.sampleId !== sample.id ? '（复用本批相同录音的成功结果）' : ''}</p><p>人工听写：${escape(sample.heardText || '尚未填写')}</p><p>人工观察：${escape(sample.notes || '尚未填写')}</p>${segments}<p>本样本请求次数 ${requests.length}。实际费用以账单为准。</p></article>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; media-src 'self'"><title>成人发音验证</title><style>body{max-width:900px;margin:32px auto;padding:0 20px;color:#253c35;background:#faf9f4;font:17px/1.6 system-ui}article{background:white;border:1px solid #d6e0d7;border-radius:16px;padding:24px;margin:20px 0}audio{max-width:100%}small{color:#52665f}h1,h2{line-height:1.3}section{border-top:1px solid #d6e0d7}</style><h1>成人自由表达发音验证</h1><p>私有批次 ${escape(report.runId)}。无参考文本，韵律关闭。不计算自定义总分，不用于儿童评分或任务完成。</p><p>这是开发样本，不证明儿童评分公平性。静音、噪声、识别错误与异常分数须人工核对。</p><p>目的地：${escape(report.preflight?.destination)} · 区域 ${escape(report.preflight?.region)} · ${escape(report.preflight?.endpoint)}。${escape(report.preflight?.warning)}</p><p>${escape(report.preflight?.description)}</p><p>已提交 ${report.costs.submittedSeconds} 秒，${report.costs.calls} 次请求，预留估算 ${report.costs.estimatedAmount} ${currencyLabel}，其中按次数预留 ${report.costs.reservedCredits ?? 0} 个计费单位；${report.costs.unknownCalls} 次费用状态未知。预留不是实扣次数，实际账单尚未核对。</p><p>预计新增 ${escape(report.preflight?.estimatedAmount ?? '未配置目的地或计费单价')} ${plannedCurrencyLabel}，累计预算 ${escape(report.budget)} ${currencyLabel}。到期：${escape(new Date(report.expiresAt).toISOString())}；仅工具运行时清理。原始录音不随验证副本删除。</p>${cards}</html>`;
}

async function save(store, report) {
  updateCosts(report);
  await store.write(report.runId, 'run.json', json(report));
  await store.write(report.runId, 'report.html', renderPilotReport(report));
}

async function cleanupExpired(store, now) {
  const warnings = [];
  const deleted = [];
  for (const id of await store.list()) {
    const report = validateSaved(JSON.parse(await store.read(id, 'run.json')), id);
    if (report.expiresAt <= now) {
      try { await store.remove(id); deleted.push(id); }
      catch (error) { if (/正在使用/u.test(error.message)) warnings.push(`批次 ${id} 正在使用，未清理。`); else throw error; }
    }
  }
  return { deleted, warnings };
}

export async function runPilot(options, dependencies = {}) {
  options = { send: false, retryFailed: false, budget: null, budgetUsd: null, ...options };
  validateOptions(options);
  const signal = dependencies.signal;
  signal?.throwIfAborted();
  const now = dependencies.now ?? Date.now;
  const root = path.resolve(dependencies.root ?? projectRoot);
  const store = dependencies.store ?? createPilotStorage(root);
  if (options.cleanup) {
    try { await store.directory(options.cleanup); }
    catch (error) { if (/不存在/u.test(error.message)) return { deleted: [], warnings: ['批次已不存在；用户原始录音未修改。'] }; throw error; }
    await store.remove(options.cleanup);
    return { deleted: [options.cleanup], warnings: [] };
  }
  const cleanup = await cleanupExpired(store, now());
  if (options.cleanupExpired) return cleanup;
  const config = dependencies.config ?? loadAssessmentConfig();
  if (options.budgetUsd != null && config.currency !== 'USD') throw new Error('预算 --max-usd 仅用于美元配置；国内版请使用 --max-cost。');
  let report;
  if (options.manifest) {
    const filename = path.resolve(options.manifest);
    const manifestInfo = await filesystem.stat(filename);
    if (!manifestInfo.isFile() || manifestInfo.size > 128 * 1024) throw new Error('样本清单为空、不是文件或过大。');
    const manifest = validateManifest(JSON.parse(await filesystem.readFile(filename, 'utf8')));
    const prepared = [];
    for (const sample of manifest.samples) {
      signal?.throwIfAborted();
      const location = path.resolve(path.dirname(filename), sample.file);
      const information = await filesystem.lstat(location);
      if (!information.isFile() || information.isSymbolicLink() || !information.size || information.size > 8 * 1024 * 1024) throw new Error('录音必须是普通文件，至多 8 MB。');
      const bytes = await filesystem.readFile(location);
      const extension = path.extname(location).toLowerCase();
      const audio = await (dependencies.normalize ?? normalizeAudio)({ mimeType: formats[extension], base64: bytes.toString('base64') }, signal);
      if (audio.durationSeconds <= 0 || audio.durationSeconds > 30) throw new Error('每条验证录音须在 30 秒以内。');
      const normalized = Buffer.from(audio.base64, 'base64');
      const pcm = pcmFromWave(normalized);
      if (Math.abs(pcm.length / 32000 - audio.durationSeconds) > 0.01) throw new Error('录音实际时长不一致。');
      prepared.push({ sample, bytes, normalized, durationSeconds: audio.durationSeconds, extension });
    }
    if (prepared.reduce((total, entry) => total + Math.ceil(entry.durationSeconds), 0) > 600) throw new Error('本批音频不能超过 600 秒。');
    const filenames = prepared.flatMap(entry => [`${entry.sample.id}.wav`, `${entry.sample.id}-original${entry.extension}`]).map(filename => filename.toLowerCase());
    if (new Set(filenames).size !== filenames.length) throw new Error('样本编号造成副本文件重名，请更换编号。');
    report = {
      version: 2, runId: randomUUID(), createdAt: now(), currency: config.currency ?? 'CNY',
      budget: options.budget ?? options.budgetUsd ?? (config.currency === 'USD' ? 0.20 : 1),
      adultOnly: true, requests: [], samples: prepared.map(entry => ({
        id: entry.sample.id, category: entry.sample.category, heardText: entry.sample.heardText ?? '', notes: entry.sample.notes ?? '',
        audioFile: `${entry.sample.id}.wav`, originalFile: `${entry.sample.id}-original${entry.extension}`,
        audioHash: hash(entry.normalized), originalHash: hash(entry.bytes), durationSeconds: entry.durationSeconds,
      })),
    };
    report.expiresAt = report.createdAt + 86400000;
    updateCosts(report);
    report.preflight = preflight(report, config, report.budget);
    await store.directory(report.runId, true);
    await store.lock(report.runId, async () => {
      await save(store, report);
      for (const entry of prepared) {
        await store.write(report.runId, `${entry.sample.id}.wav`, entry.normalized);
        await store.write(report.runId, `${entry.sample.id}-original${entry.extension}`, entry.bytes);
      }
    });
  } else {
    report = await store.lock(options.run, async () => {
      const current = validateSaved(JSON.parse(await store.read(options.run, 'run.json')), options.run);
      if (current.expiresAt <= now()) throw new Error('验证批次已过期，不能继续发送。');
      for (const sample of current.samples) {
        signal?.throwIfAborted();
        if (hash(await store.read(current.runId, sample.audioFile)) !== sample.audioHash
          || hash(await store.read(current.runId, sample.originalFile)) !== sample.originalHash) throw new Error('录音内容已变化，拒绝复用旧结果或发送。');
      }
      const budget = options.budget ?? options.budgetUsd ?? current.budget;
      current.preflight = preflight(current, config, budget, options.retryFailed);
      if (!options.send) { await save(store, current); return current; }
      assertAssessmentConfig(config);
      if (current.currency !== config.currency) throw new Error('本批币种与当前配置不同，禁止混用费用；请重新导入独立批次。');
      if (options.sendToAzure && config.provider !== 'azure') throw new Error('评测发送授权仅限 Azure，不能发送其他供应商。');
      const assessor = await (dependencies.createAssessor ?? createAssessor)(config);
      current.budget = budget;
      for (const sample of current.samples) {
        signal?.throwIfAborted();
        if (current.expiresAt <= now()) throw new Error('验证批次已过期，未继续发送。');
        const { attempts, success } = matching(current, sample, config);
        if (success || (attempts.length && !options.retryFailed)) continue;
        if (current.requests.length >= 100) throw new Error('本批请求次数达到安全上限。');
        const bytes = await store.read(current.runId, sample.audioFile);
        if (hash(bytes) !== sample.audioHash) throw new Error('录音内容已变化，拒绝使用旧记录发送。');
        const pcm = pcmFromWave(bytes);
        if (Math.abs(pcm.length / 32000 - sample.durationSeconds) > 0.01) throw new Error('录音时长与预检不一致。');
        const request = {
          id: randomUUID(), sampleId: sample.id, cacheKey: cacheKey(sample, config),
          ...assessmentIdentity(config), submittedSeconds: Math.ceil(sample.durationSeconds), hourlyPrice: config.hourlyPrice,
          unitPrice: config.unitPrice, reservedUnits: config.reservedUnits,
          costReservation: assessmentReservation(config, sample),
          requestedAt: now(), status: 'submitted', result: null,
        };
        if (current.costs.estimatedAmount + request.costReservation.amount > budget) throw new Error('累计请求超出预算，未继续发送。');
        current.requests.push(request);
        await save(store, current);
        try {
          signal?.throwIfAborted();
          request.result = validateAssessmentResult(await assessor.assess(pcm, { durationSeconds: sample.durationSeconds, signal }));
          request.status = 'succeeded';
        } catch {
          request.status = 'unknown';
          request.result = null;
          request.message = '评测失败或中断，费用状态未知；没有自动重试。';
        }
        request.finishedAt = now();
        await save(store, current);
        if (request.status === 'unknown') break;
      }
      current.preflight = preflight(current, config, current.budget);
      await save(store, current);
      return current;
    });
  }
  return { report, directory: await store.directory(report.runId), warnings: cleanup.warnings };
}

async function main() {
  if (process.argv.slice(2).some(argument => ['--help', '-h'].includes(argument))) {
    const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    console.log(`成人发音小样验证（独立工具，不改变练习页）\n预检：${command} run pronunciation -- --manifest 本机清单.json\n查看：${command} run pronunciation -- --run 批次编号\n发送：${command} run pronunciation -- --run 批次编号 --send-to-provider\n显式重试：追加 --retry-failed；默认不重试失败请求。\n预算：--max-cost 1（国内默认人民币 1 元，全球默认 0.20 美元；不是账单硬限额）\n清理：--cleanup 批次编号 或 --cleanup-expired\n默认腾讯新版自由说，显式配置可选 Azure。腾讯按配置次数预留预算，不冒充实际账单。先查看目的地，再授权本批发送；不自动切换云或供应商，不发送人工听写。`);
    return;
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  try {
    const result = await runPilot(parseArgs(process.argv.slice(2)), { signal: controller.signal });
    if (result.report) {
      console.log(json({ runId: result.report.runId, preflight: result.report.preflight, costs: result.report.costs,
        report: path.join(result.directory, 'report.html'), warnings: result.warnings }));
      if (result.report.requests.some(request => request.status !== 'succeeded')) process.exitCode = 1;
    } else console.log(json(result));
  } catch (error) {
    const safeMessages = /^(Azure 配置|缺少 Azure|请|未知|验证|实验|样本|清单|录音|每条|本批|本机|预算|累计|私有|评测|规范化)/u;
    console.error(safeMessages.test(error.message) ? error.message : '验证未完成；请检查清单、音频与私有目录权限。没有自动重试，原始录音未删除。');
    process.exitCode = 1;
  } finally { process.removeListener('SIGINT', interrupt); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
