import { randomUUID } from 'node:crypto';
import { fault, requireValue } from './errors.mjs';
import { reviewInput, validateReview, validateCheckedReview, reviewPolicy } from './language-review.mjs';
import { summarizeCosts } from './costs.mjs';

export function createLanguageReviewRuntime({ store, own, courseFor, getProvider, config, now, addAudio, mediaAvailable, translationBusy }) {
  const pending = new Map();
  const audioCache = new Map();
  const resultOf = session => ({ review: structuredClone(session.languageReview), costs: summarizeCosts(session.usage) });

  function validate(owner, id, input, audio = false) {
    requireValue(input && Object.keys(input).every(key => (audio ? ['revision', 'itemId'] : ['revision']).includes(key)), 'INVALID_REVIEW_REQUEST', '表达建议请求格式无效。');
    const session = own(owner, id);
    requireValue(!courseFor(session).archived, 'COURSE_ARCHIVED', '归档记录不再生成新建议。', 409);
    requireValue(session.status !== 'active' && !['safety', 'course_archived'].includes(session.endReason), 'REVIEW_NOT_READY', '聊天结束以后再看表达建议。', 409);
    requireValue(Number.isInteger(input.revision) && input.revision === session.revision, 'STALE_TURN', '练习记录已改变，请刷新。', 409);
    requireValue(!translationBusy(id), 'TRANSLATION_BUSY', '中文参考正在准备，请稍等。', 409);
    return session;
  }

  function operation(session, key, work) {
    const existing = pending.get(session.id);
    if (existing) {
      requireValue(existing.key === key, 'REVIEW_BUSY', '表达建议或语音正在准备，请稍等。', 409);
      return existing.promise;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs)]);
    const current = (allowTimeout = false) => {
      if (!allowTimeout) signal.throwIfAborted();
      controller.signal.throwIfAborted();
      const record = store.get(session.id);
      requireValue(record && record.owner === session.owner && record.revision === session.revision && record.status === session.status,
        'REVIEW_CANCELLED', '本次建议已取消，不会更改练习。', 409);
      return record;
    };
    const provider = getProvider(session);
    const offset = provider.usage?.length ?? 0;
    const task = { key, controller };
    task.promise = Promise.resolve().then(() => work({ provider, signal, current })).finally(() => {
      const record = store.get(session.id);
      try {
        if (record && record.owner === session.owner) {
          const usage = provider.usage?.slice(offset) ?? [];
          if (usage.length) { record.usage.push(...structuredClone(usage)); store.set(record); }
        }
      } finally {
        if (pending.get(session.id) === task) pending.delete(session.id);
      }
    }).then(result => ({ ...result, costs: summarizeCosts(store.get(session.id)?.usage ?? []) }));
    pending.set(session.id, task);
    return task.promise;
  }

  return {
    busy: id => pending.has(id),
    clear(id) {
      pending.get(id)?.controller.abort(fault('REVIEW_CANCELLED', '表达建议已取消。', 409));
      for (const key of audioCache.keys()) if (key.startsWith(`${id}:`)) audioCache.delete(key);
    },
    sweep() {
      for (const id of pending.keys()) if (!store.get(id)) this.clear(id);
      for (const [key, value] of audioCache) if (value.expiresAt <= now() || !store.get(value.sessionId)) audioCache.delete(key);
    },
    async review(owner, id, input, authorize = () => {}) {
      const session = validate(owner, id, input);
      if (session.languageReview?.policyVersion === reviewPolicy) return resultOf(session);
      return operation(session, 'text', async ({ provider, signal, current }) => {
        const input = reviewInput(session, courseFor(session));
        let review = { policyVersion: reviewPolicy, status: 'ready', items: [], partial: input.partial, reviewedAttempts:input.attempts.length };
        let audit;
        try {
          current();
          if (input.attempts.length) {
            authorize();
            const candidate = await provider.reviewLanguage(input, signal);
            current();
            const items = validateReview(candidate, input);
            audit = { stage: 'language-review', candidate };
            if (items.length) {
              authorize();
              const checked = await provider.checkLanguageReview({ ...input, items }, signal);
              current();
              audit.checked = checked;
              review.items = validateCheckedReview(checked, items).map(item => ({ ...item, id: randomUUID() }));
            }
          }
        } catch (error) {
          current(true);
          review = { ...review, status: 'unavailable', items: [] };
          audit = { ...audit, stage: 'language-review', errorCode: error.code ?? 'review_failed' };
        }
        const record = current(review.status === 'unavailable');
        record.languageReview = review;
        if (audit) { record.privateAudits ??= []; record.privateAudits.push(audit); }
        store.set(record);
        return resultOf(record);
      });
    },
    async audio(owner, id, input, authorize = () => {}) {
      const session = validate(owner, id, input, true);
      const item = session.languageReview?.status === 'ready' && session.languageReview.items.find(item => item.id === input.itemId);
      requireValue(item, 'INVALID_REVIEW_REQUEST', '只能听本次已确认的推荐表达。');
      const voice=session.speech?.roles?.[session.learnerRoleId]??session.speech?.defaultVoice??config.ttsVoice;
      const key = `${id}:${item.id}:${voice}:${session.speech?.serviceFingerprint??''}`;
      const cached = audioCache.get(key);
      if (cached && cached.expiresAt > now() && (!cached.audioUrl || mediaAvailable(cached.audioUrl))) return { ...cached.result, costs: summarizeCosts(session.usage) };
      return operation(session, `audio:${item.id}`, async ({ provider, signal, current }) => {
        let result;
        try {
          current();
          authorize();
          const audio = await provider.synthesize({ text: item.better,voice }, signal);
          const record = current();
          const audioUrl = addAudio(record, item, audio);
          result = audioUrl ? { audioUrl } : { audioUrl: null, message: '语音暂时没准备好，可以先看文字自己说说。' };
        } catch (error) {
          current(true);
          result = { audioUrl: null, message: '语音暂时没准备好，可以先看文字自己说说。' };
        }
        audioCache.set(key, { sessionId: id, expiresAt: now() + 15 * 60 * 1000, audioUrl: result.audioUrl, result });
        return result;
      });
    }
  };
}
