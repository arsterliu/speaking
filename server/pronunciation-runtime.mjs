import { createHash } from 'node:crypto';
import { fault, requireValue } from './errors.mjs';
import { normalizeAudio, inputAudioHash } from './audio.mjs';
import { pcmFromWave, waveFromPcm, validateAssessmentResult } from './pronunciation-assessment.mjs';
import { loadAssessmentConfig, assertAssessmentConfig, assessmentIdentity, assessmentReservation, createAssessor } from './pronunciation-provider.mjs';
import { tencentFailureDetails, normalizeTencentReference } from './pronunciation-tencent.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

// Only results and reservations are persisted. The uploaded recording stays in memory.
export function createPronunciationRuntime({ store, engine, config = loadAssessmentConfig, assessorFactory = createAssessor, normalize = normalizeAudio, now = Date.now }) {
  const pending = new Map();
  function capabilities() {
    try {
      const settings = config();
      assertAssessmentConfig(settings);
      const reservation = assessmentReservation(settings, { durationSeconds: 30 });
      return { ready: true, provider: settings.provider, currency: settings.currency, reservation: reservation.amount,
        budget: settings.currency === 'CNY' ? 1 : 0.2, maxSeconds: 30, adultOnly: true, mode: settings.provider === 'tencent' ? 'sentence' : 'unscripted',
        modes: settings.provider === 'tencent' ? ['sentence', 'unscripted'] : ['unscripted'], maxWords: settings.provider === 'tencent' ? 30 : null };
    } catch {
      return { ready: false, message: '发音评测未准备好，请检查本机评测凭证和计费单价，重启服务后再试。', maxSeconds: 30, adultOnly: true };
    }
  }
  function own(owner, id) {
    const visible = engine.get(owner, id);
    requireValue(!visible.readOnly && visible.provider === 'live' && visible.endReason !== 'safety', 'ASSESSMENT_NOT_ALLOWED', '仅支持当前课程的成人真实录音验证。', 409);
    const record = store.get(id);
    requireValue(record?.owner === owner, 'NOT_FOUND', '找不到这次练习。', 404);
    return record;
  }
  const resultOf = (record, entry) => ({ entry: structuredClone(entry), validation: structuredClone(record.pronunciationValidation) });
  function matchedAudio(record, input) {
    const attempt = record.attempts.find(item => item.id === input.attemptId && item.inputMode === 'audio');
    requireValue(attempt?.inputAudioHash && input.audio && Object.keys(input.audio).length === 2
      && typeof input.audio.base64 === 'string' && typeof input.audio.mimeType === 'string'
      && input.audio.base64.length <= Math.ceil(8 * 1024 * 1024 / 3) * 4
      && inputAudioHash(input.audio) === attempt.inputAudioHash, 'ASSESSMENT_AUDIO_MISMATCH', '只能评测本次练习已提交的同一段录音。');
    return attempt;
  }
  function playbackOf(pcm) {
    return { mimeType: 'audio/wav', base64: waveFromPcm(pcm).toString('base64'), durationSeconds: pcm.length / 32000, pcmSha256: hash(pcm) };
  }
  async function normalizeSample(input, signal) {
    const audio = await normalize(input.audio, signal);
    requireValue(audio.durationSeconds <= 30, 'ASSESSMENT_TOO_LONG', '成人发音验证每段至多 30 秒；这段对话已保留，请用下一段较短录音验证。');
    signal.throwIfAborted();
    return pcmFromWave(Buffer.from(audio.base64, 'base64'));
  }
  return {
    capabilities,
    busy: id => pending.has(id),
    clear(id) { pending.get(id)?.controller.abort(); },
    clearOwner(owner) { for (const task of pending.values()) if (task.owner === owner) task.controller.abort(); },
    close() { for (const task of pending.values()) task.controller.abort(); },
    async prepareAudio(owner, id, input, authorize) {
      requireValue(input && Object.keys(input).length === 2 && Object.keys(input).every(key => ['attemptId', 'audio'].includes(key)),
        'ASSESSMENT_AUDIO_MISMATCH', '请使用本次练习刚才的录音。');
      authorize();
      matchedAudio(own(owner, id), input);
      requireValue(!engine.isBusy?.(id) && !pending.has(id), 'ASSESSMENT_BUSY', '请等当前请求完成，再准备试听音频。', 409);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      const task = { key: `playback:${input.attemptId}`, owner, controller };
      task.promise = Promise.resolve().then(async () => {
        const pcm = await normalizeSample(input, signal);
        signal.throwIfAborted();
        authorize();
        matchedAudio(own(owner, id), input);
        return { playbackAudio: playbackOf(pcm) };
      }).finally(() => { if (pending.get(id) === task) pending.delete(id); });
      pending.set(id, task);
      return task.promise;
    },
    async assess(owner, id, input, authorize) {
      requireValue(input && [4, 5].includes(Object.keys(input).length) && Object.keys(input).every(key => ['attemptId', 'audio', 'adultOnly', 'consent', 'referenceText'].includes(key))
        && input.adultOnly === true && input.consent === true, 'ASSESSMENT_CONSENT_REQUIRED', '请确认这段是自愿成人录音，并同意发送给所选发音评测服务。', 400);
      authorize();
      const record = own(owner, id);
      const attempt = matchedAudio(record, input);
      requireValue(!engine.isBusy?.(id), 'TURN_BUSY', '请先等当前对话处理完成，再评测录音。', 409);
      let settings;
      try { settings = config(); assertAssessmentConfig(settings); }
      catch { throw fault('ASSESSMENT_NOT_CONFIGURED', capabilities().message, 503); }
      const identity = assessmentIdentity(settings);
      let referenceText;
      if (Object.hasOwn(input, 'referenceText')) {
        requireValue(settings.provider === 'tencent', 'ASSESSMENT_MODE_UNSUPPORTED', '此供应商尚未接入参考文本评测。');
        try { referenceText = normalizeTencentReference(input.referenceText); }
        catch (error) { throw fault('ASSESSMENT_REFERENCE_INVALID', error.message, 400); }
        identity.mode = 'sentence';
        identity.referenceTextHash = hash(referenceText);
      }
      const key = `${attempt.id}:${hash(JSON.stringify(identity))}`;
      const ledger = record.pronunciationValidation ?? { currency: settings.currency, reservedAmount: 0, budget: settings.currency === 'CNY' ? 1 : 0.2, entries: [] };
      requireValue(ledger.currency === settings.currency, 'ASSESSMENT_CURRENCY_CHANGED', '评测币种已改变，请开始新的成人验证练习。', 409);
      const cached = ledger.entries.find(item => item.key === key);
      if (cached && cached.status !== 'submitted') return resultOf(record, cached);
      requireValue(!cached || pending.has(id), 'ASSESSMENT_INTERRUPTED', '这段评测曾被中断，费用未知；不会自动重新发送，请录制新的样本。', 409);
      const active = pending.get(id);
      if (active) {
        requireValue(active.key === key, 'ASSESSMENT_BUSY', '上一段评测仍在处理中。', 409);
        return active.promise;
      }
      const reservation = assessmentReservation(settings, { durationSeconds: 30 });
      requireValue(ledger.entries.length < 10 && ledger.reservedAmount + reservation.amount <= ledger.budget + 1e-8,
        'ASSESSMENT_BUDGET', '本次成人验证的评测预算或请求次数已到上限。', 429);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]);
      const task = { key, owner, controller };
      task.promise = Promise.resolve().then(async () => {
        const pcm = await normalizeSample(input, signal);
        const durationSeconds = pcm.length / 32000;
        signal.throwIfAborted();
        authorize();
        const current = own(owner, id);
        const assessor = await assessorFactory(settings);
        signal.throwIfAborted();
        authorize();
        const entry = { key, attemptId: attempt.id, provider: settings.provider, identity, status: 'submitted',
          reservedAmount: reservation.amount, durationSeconds, pcmSha256: hash(pcm), requestedAt: now(), result: null, actualBilledAmount: null };
        if (referenceText !== undefined) entry.referenceText = referenceText;
        current.pronunciationValidation = ledger;
        ledger.entries.push(entry);
        ledger.reservedAmount = Number((ledger.reservedAmount + reservation.amount).toFixed(8));
        store.set(current);
        try {
          entry.result = validateAssessmentResult(await assessor.assess(pcm, { durationSeconds, signal, timeoutMs: 38000, ...(referenceText === undefined ? {} : { referenceText }) }));
          signal.throwIfAborted();
          authorize();
          entry.status = 'succeeded';
        } catch (error) {
          entry.status = 'failed';
          entry.result = null;
          const details = settings.provider === 'tencent' ? tencentFailureDetails(error) : null;
          if (details) {
            entry.diagnostic = details.diagnostic;
            entry.message = `${details.message}不会自动重试，不影响对话成果。`;
          } else entry.message = '评测失败或中断，费用状态未知；不会自动重试，不影响对话成果。';
        }
        entry.finishedAt = now();
        const saved = store.get(id);
        requireValue(saved?.owner === owner, 'NOT_FOUND', '这次练习已删除或过期。', 404);
        saved.pronunciationValidation = ledger;
        store.set(saved);
        return { ...resultOf(saved, entry), playbackAudio: playbackOf(pcm) };
      }).finally(() => { if (pending.get(id) === task) pending.delete(id); });
      pending.set(id, task);
      return task.promise;
    }
  };
}
