import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { course, fixed, actionFor, fixedResponse, parseChoice } from './course.mjs';
import { checkCandidate } from './policy.mjs';
import { createProvider, loadConfig } from './providers.mjs';
import { requireValue, fault } from './errors.mjs';
import { normalizeAudio, inputAudioHash } from './audio.mjs';
import { createCourses, fruitAdapter } from './courses.mjs';
import { summarizeCosts } from './costs.mjs';
import { conversationOf, seedConversation, appendConversation } from './conversation.mjs';
import { fixedChinese, validChinese } from './chinese-translations.mjs';
import { verifyOralEvidence } from './oral-model-contract.mjs';
import {localSceneEvidence} from './scene-local-evidence.mjs';
import { recoveryFor, recoveryContext, checkRecoveryCandidate, recoveryTexts } from './conversation-recovery.mjs';
import { createLanguageReviewRuntime } from './language-review-runtime.mjs';
import { synthesizeRoleSpeech } from './role-speech.mjs';
import {fixedSpeechIdentity} from './fixed-speech-cache.mjs';
import {speechRuntime} from './speech-profile.mjs';
import {communicationPolicyVersion} from './communication-judgment.mjs';
import {redundantSceneHints} from './scene-course.mjs';
import {currentFollowUp} from './scene-follow-up.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const sessionDurationMs = 15 * 60 * 1000;
const expressionHelpKinds = new Set(['voice', 'focus', 'keyword', 'starter', 'example', 'material', 'translation']);

function currentFocusHint(curriculum, session, target = session.step) {
  if (!curriculum.focusHint || session.status !== 'active' || target !== session.step) return null;
  const attempt = session.attempts.at(-1);
  if (attempt?.target !== target || attempt.technicalError || attempt.informationComplete
    || !['goal_unconfirmed','scene_follow_up'].includes(attempt.response?.recovery?.kind)) return null;
  const pending = currentFollowUp(session);
  return curriculum.focusHint(attempt.transcript, session, pending?.missingPointId);
}

function applyDecision(session, decision, inputMode) {
  session.step = decision.next.step;
  session.status = decision.next.status;
  session.unknownCount = decision.next.unknownCount;
  if (decision.next.endReason) session.endReason = decision.next.endReason;
  session.decision = { ...decision.next.decision, inputMode };
}

export async function produceResponse(provider, text, decision, state, signal, curriculum = fruitAdapter, assertCurrent = () => signal?.throwIfAborted()) {
  if (decision.recovery) {
    const recovery = decision.recovery;
    const baseline = { text: recovery.text, speaker: recovery.speaker, source: 'fixed', fallbackReason: null,
      recovery: { kind: recovery.kind } };
    if (recovery.kind !== 'conversation') return baseline;
    const audit = { providerMode: provider.mode, ruleVersion: 'conversation-recovery-v1', candidate: null, rule: null, semantic: null };
    try {
      assertCurrent();
      const context = recoveryContext(curriculum, state);
      const input = { text, recovery: baseline.recovery, context, baseline: recovery.text };
      const candidate = await provider.generateRecovery(input, signal);
      assertCurrent();
      audit.candidate = candidate.text;
      audit.rule = checkRecoveryCandidate(candidate.text, { ...input, curriculum, state });
      if (!audit.rule.ok) return { ...baseline, source: 'fallback', fallbackReason: audit.rule.reason, audit };
      audit.semantic = await provider.checkRecovery({ ...input, candidate: candidate.text }, signal);
      assertCurrent();
      if (audit.semantic.ok !== true) return { ...baseline, source: 'fallback', fallbackReason: 'semantic_rejected', audit };
      return { ...baseline, text: candidate.text, source: 'dynamic', audit };
    } catch (error) {
      audit.errorCode = error.code || 'generation_failed';
      return { ...baseline, source: 'fallback', fallbackReason: audit.errorCode,
        recovery: { ...baseline.recovery, notice: recoveryTexts.response_service }, audit };
    }
  }
  if (curriculum.course.engineType === 'oral') {
    const baseline = curriculum.fixedResponse(decision.action);
    if (decision.action.type !== 'oral_continue') return { text: baseline, source: 'fixed', fallbackReason: null };
    const audit = { providerMode: provider.mode, ruleVersion: 'oral-policy-v1', candidate: null, rule: null, semantic: null };
    try {
      assertCurrent();
      const input = { text, understanding: decision.understanding, action: decision.action, current: curriculum.context(state), next: curriculum.context(decision.next) };
      const candidate = await provider.generateOralTask(input, signal);
      assertCurrent();
      audit.candidate = candidate.text; audit.rule = curriculum.checkCandidate(candidate.text, input);
      if (!audit.rule.ok) return { text: baseline, source: 'fallback', fallbackReason: audit.rule.reason, audit };
      audit.semantic = await provider.checkOralTask({ ...input, candidate: candidate.text }, signal);
      if (audit.semantic.ok !== true) return { text: baseline, source: 'fallback', fallbackReason: 'semantic_rejected', audit };
      return { text: candidate.text, source: 'dynamic', fallbackReason: null, audit };
    } catch (error) { audit.errorCode = error.code || 'generation_failed'; return { text: baseline, source: 'fallback', fallbackReason: audit.errorCode, audit }; }
  }
  if (curriculum.course.id !== course.id) {
    const baseline = curriculum.fixedResponse(decision.action);
    if (decision.action.type !== 'next_task') return { text:baseline,source:'fixed',fallbackReason:null };
    const audit={providerMode:provider.mode,ruleVersion:'party-policy-v1',candidate:null,rule:null,semantic:null};
    try {
      assertCurrent();
      const input={text,understanding:decision.understanding,action:decision.action,current:curriculum.context(state),next:curriculum.context({step:decision.action.step})};
      const candidate=await provider.generateTask(input,signal);
      assertCurrent();
      audit.candidate=candidate.text;
      audit.rule=curriculum.checkCandidate(candidate.text,input);
      if(!audit.rule.ok) return {text:baseline,source:'fallback',fallbackReason:audit.rule.reason,audit};
      audit.semantic=await provider.checkTask({...input,candidate:candidate.text},signal);
      if(audit.semantic.ok !== true) return {text:baseline,source:'fallback',fallbackReason:'semantic_rejected',audit};
      return {text:candidate.text,source:'dynamic',fallbackReason:null,audit};
    } catch(error) {
      audit.errorCode=error.code || 'generation_failed';
      return {text:baseline,source:'fallback',fallbackReason:audit.errorCode,audit};
    }
  }
  const baseline = fixedResponse(decision.action);
  if (!['ask_preference', 'invite_question', 'answer_robot'].includes(decision.action.type)) return { text: baseline, source: 'fixed', fallbackReason: null };
  const audit = { providerMode: provider.mode, ruleVersion: 'policy-v1', candidate: null, rule: null, semantic: null };
  try {
    assertCurrent();
    const input = { text, understanding: decision.understanding, action: decision.action, state: { step: state.step, preferences: state.preferences, asked: state.asked } };
    const candidate = await provider.generate(input, signal);
    assertCurrent();
    audit.candidate = candidate.text;
    const rule = checkCandidate(candidate.text, input);
    audit.rule = rule;
    if (!rule.ok) return { text: baseline, source: 'fallback', fallbackReason: rule.reason, audit };
    const semantic = await provider.check({ ...input, candidate: candidate.text }, signal);
    audit.semantic = semantic;
    if (semantic.ok !== true) return { text: baseline, source: 'fallback', fallbackReason: 'semantic_rejected', audit };
    return { text: candidate.text, source: 'dynamic', fallbackReason: null, audit };
  } catch (error) {
    audit.errorCode = error.code || 'generation_failed';
    return { text: baseline, source: 'fallback', fallbackReason: audit.errorCode, audit };
  }
}

export function createEngine({ store, providerFactory, config = loadConfig(), now = Date.now, newSessionId = randomUUID, maxTurns, enforceSessionLimits = true, fixedMedia = new Map(), courseMedia = new Map(), courses = createCourses(), maxMediaBytes = 32 * 1024 * 1024, fixedSpeechCache=null, speechCacheScope='', onTranscript, realtimeSpeech, measure=(_,work)=>work() } = {}) {
  const providers = new Map();
  const running = new Map();
  const translating = new Map();
  const media = new Map();
  const budget = { used: 0 };
  function courseFor(session) {
    const selected=courses.get(session.courseId || course.id);
    const curriculum=selected?.forRole&&(!selected.selectedRoleId||selected.selectedRoleId!==session.learnerRoleId)?selected.forRole(session.learnerRoleId):selected;
    requireValue(curriculum && curriculum.course.version === session.courseVersion, 'COURSE_UNAVAILABLE', '这次练习的课程版本不可用，请保留记录并重新开始。', 409);
    return curriculum;
  }
  // Trusted server construction only; learner requests cannot select this policy.
  const turnLimit=session=>enforceSessionLimits?(maxTurns??(courseFor(session).sceneMode?Math.min(140,Math.max(40,10+6*courseFor(session).course.steps.length)):40)):Infinity;
  const getProvider = session => {
    if (!providers.has(session.id)) providers.set(session.id, providerFactory ? providerFactory(session.provider) : createProvider({ mode: session.provider, config:speechRuntime(config,session.speech??config.speechProfile), budget }));
    return providers.get(session.id);
  };

  function own(owner, id) {
    const session = store.get(id);
    requireValue(session && session.owner === owner, 'NOT_FOUND', '找不到这次练习。', 404);
    return expireIfNeeded(session);
  }

  function markSessionLimit(session) {
    if (session.status !== 'active') return;
    seedConversation(session);
    session.status = 'stopped';
    session.endReason = 'session_limit';
    session.revision += 1;
    session.response = { text: '本次练习达到次数或时间上限，先休息一下，再开始新的练习。', source: 'fixed', fallbackReason: null, audioUrl: null };
    if (courseFor(session).platformDialogue) session.response.dialogue = courseFor(session).platformDialogue();
    appendConversation(session, 'session_limit', {}, now());
    purgeMedia(session.id);
    running.get(session.id)?.controller.abort(fault('STALE_TURN', '本次练习已到上限，进行中的回应已取消。', 409));
    translating.get(session.id)?.controller.abort(fault('TRANSLATION_CANCELLED', '中文查看已取消，不会更改练习。', 409));
  }

  function expireIfNeeded(session) {
    if (enforceSessionLimits && session.status === 'active' && (Object.keys(session.requests).length >= turnLimit(session) || now() >= session.createdAt + sessionDurationMs)) {
      markSessionLimit(session);
      store.set(session);
    }
    return session;
  }

  function visible(session) {
    const curriculum=courseFor(session);
    const selectedCourse=curriculum.course;
    const { owner, requests, createdAt, privateAudits, chineseTranslations, translationCallsCount, ...result } = clone(session);
    result.expiresAt = enforceSessionLimits ? createdAt + sessionDurationMs : null;
    const history = conversationOf(session);
    result.conversation = history.messages;
    result.conversationIncomplete = history.incomplete;
    if (curriculum.archived) {
      result.readOnly = true;
      result.status = 'stopped';
      result.endReason = 'course_archived';
      result.response.audioUrl = null;
    }
    result.attempts = result.attempts.map(attempt => {
      delete attempt.inputAudioHash;
      const { intent, fruit, polarity, targetExpression } = attempt.understanding;
      return { ...attempt, understanding: selectedCourse.id === course.id ? { intent, fruit, polarity, targetExpression } : {intent,targetExpression,goalIds:attempt.understanding.goalIds} };
    });
    result.courseId=selectedCourse.id;
    result.courseTitle=selectedCourse.title;
    result.courseKind=selectedCourse.kind ?? 'fruit';
    result.stepNames=selectedCourse.stepNames ?? {};
    result.steps=selectedCourse.steps;
    result.progress = { current: Math.min(selectedCourse.steps.length, selectedCourse.steps.indexOf(session.step) + 1 || selectedCourse.steps.length), total: selectedCourse.steps.length };
    if (selectedCourse.engineType === 'oral') { result.progress = curriculum.progress(session); result.taskView = curriculum.view(session); }
    result.summary = curriculum.summarize(session);
    result.costs=summarizeCosts(session.usage);
    result.languageFeedback = result.attempts.flatMap(attempt => attempt.languageFeedback ?? []).slice(-3);
    result.instruction = selectedCourse.instructions[session.step];
    result.needsHelp = session.unknownCount >= 2;
    if (result.status === 'active') {
      if (currentFollowUp(session)) result.canContinueAnswer = true;
      if (currentFocusHint(curriculum, session)) {
        result.canFocusHint = true;
        if (session.response?.tutoring && session.helpHistory.at(-1)?.kind === 'focus') result.focusHintShown = true;
      }
      const redundant = redundantSceneHints(curriculum, session);
      if (redundant.length) result.redundantHints = redundant;
    }
    result.reviewStatus = selectedCourse.reviewStatus;
    return result;
  }

  function purgeMedia(id) {
    for (const [key, value] of media) if (value.sessionId === id || value.expiresAt < now()) media.delete(key);
  }

  function attachMedia(session, audio) {
    purgeMedia(session.id);
    session.response.audioUrl = null;
    if (!audio?.bytes?.length) return;
    if (audio.bytes.length > maxMediaBytes) { session.response.audioUnavailableReason = 'media_limit'; return; }
    let used = [...media.values()].reduce((total, item) => total + item.bytes.length, 0);
    for (const [key, item] of media) {
      if (used + audio.bytes.length <= maxMediaBytes) break;
      media.delete(key);
      used -= item.bytes.length;
    }
    const mediaId = randomUUID();
    media.set(mediaId, { sessionId: session.id, owner: session.owner, revision: session.revision, courseVersion: session.courseVersion, textHash: hash(session.response.text), bytesHash: hash(audio.bytes), bytes: Buffer.from(audio.bytes), mimeType: audio.mimeType, expiresAt: now() + 15 * 60 * 1000 });
    session.response.audioUrl = `/api/sessions/${session.id}/media/${mediaId}`;
    session.response.audioSource = audio.source || 'live-synthesis';
    session.response.audioReviewStatus = audio.reviewStatus || 'unreviewed';
    if(audio.segments)session.response.audioSegments=clone(audio.segments);
  }

  function addReviewAudio(session, item, audio) {
    if (!audio?.bytes?.length || audio.bytes.length > maxMediaBytes) return null;
    let used = [...media.values()].reduce((total, item) => total + item.bytes.length, 0);
    for (const [key, stored] of media) {
      if (used + audio.bytes.length <= maxMediaBytes) break;
      media.delete(key);
      used -= stored.bytes.length;
    }
    const id = randomUUID();
    media.set(id, { kind: 'language-review', itemId: item.id, sessionId: session.id, owner: session.owner, revision: session.revision,
      courseVersion: session.courseVersion, textHash: hash(item.better), bytesHash: hash(audio.bytes), bytes: Buffer.from(audio.bytes),
      mimeType: audio.mimeType, expiresAt: now() + 15 * 60 * 1000 });
    return `/api/sessions/${session.id}/media/${id}`;
  }

  const languageReviews = createLanguageReviewRuntime({ store, own, courseFor, getProvider, config, now, addAudio: addReviewAudio,
    mediaAvailable: url => { const item = media.get(url.split('/').at(-1)); return item && item.expiresAt > now(); },
    translationBusy: id => translating.has(id) });

  async function prepareAudio(provider, response, signal, fallbackText, courseId = course.id, session) {
    signal.throwIfAborted();
    if (response.speaker === 'system') return null;
    const selectedMedia=courseId === course.id ? fixedMedia : courseMedia.get(courseId) ?? new Map();
    const currentConfig=speechRuntime(config,session?.speech??config.speechProfile);
    const candidateMedia=selectedMedia.get(response.text);
    const existing=currentConfig.speechProfile&&!currentConfig.speechProfile.legacyMedia?null:candidateMedia;
    const recovered = ['conversation', 'meaning_unclear', 'scene_follow_up'].includes(response.recovery?.kind);
    // Authored courses may have no prepared audio. Live practice synthesizes
    // their fixed lines through the same speech service as dynamic replies.
    if (response.source !== 'dynamic' && !recovered && existing) return existing;
    if (provider.mode === 'demo') {
      if (!existing) response.audioUnavailableReason = 'demo_audio_missing';
      return existing || null;
    }
    if (recovered && existing) return existing;
    try {
      const curriculum=courses.get(courseId),roles=curriculum?.sceneDefinition?.roles??curriculum?.definition?.rolePlan?.roles;
      const cached=provider.mode==='live'&&response.source==='fixed'&&!response.recovery&&fixedSpeechCache;
      const speaker=cached?{synthesize:(input,signal)=>cached.getOrCreate(
        fixedSpeechIdentity(speechCacheScope,curriculum.course,currentConfig,input),signal,()=>provider.synthesize(input,signal))}:provider;
      if(response.dialogueTurns?.length||roles?.length&&response.dialogue?.speakerRoleId&&response.dialogue.speakerRoleId!=='platform')return await synthesizeRoleSpeech(speaker,response,roles,currentConfig,signal,curriculum?.sceneDefinition?.turns);
      return await speaker.synthesize({ text: response.text,voice:response.speechRoleId?currentConfig.speechProfile?.roles?.[response.speechRoleId]??currentConfig.ttsVoice:currentConfig.ttsVoice }, signal);
    }
    catch (error) {
      if (recovered) {
        response.fallbackReason = response.fallbackReason || error.code || 'synthesis_failed';
        response.audioUnavailableReason = 'recovery_audio_unavailable';
        response.recovery.notice = recoveryTexts.audio_service;
        return null;
      }
      if (response.source === 'dynamic') { response.text = fallbackText; response.source = 'fallback'; }
      response.fallbackReason = response.fallbackReason || error.code || 'synthesis_failed';
      if (!selectedMedia.has(response.text)) response.audioUnavailableReason = 'fixed_audio_missing';
      return selectedMedia.get(response.text) || null;
    }
  }

  function validateTurn(session, input) {
    requireValue(session.endReason !== 'session_limit', 'SESSION_LIMIT', '本次练习达到次数或时间上限，请休息后重新开始。', 429);
    requireValue(session.status === 'active', 'SESSION_ENDED', '本次练习已经结束。', 409);
    requireValue(Number.isInteger(input.revision) && input.revision === session.revision, 'STALE_TURN', '页面进度已改变，请刷新当前任务。', 409);
  }

  async function mutate(owner, id, input, operationName, operation) {
    const session = own(owner, id);
    requireValue(!courseFor(session).archived, 'COURSE_ARCHIVED', '这份课程已归档，只能查看历史，请重新开始当前课程。', 409);
    requireValue(typeof input.requestId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(input.requestId), 'INVALID_REQUEST_ID', '请提供有效请求编号。');
    const fingerprint = hash(JSON.stringify({ operationName, input }));
    const prior = session.requests[input.requestId];
    if (prior) {
      requireValue(prior.fingerprint === fingerprint, 'IDEMPOTENCY_CONFLICT', '同一请求编号不能用于不同内容。', 409);
      requireValue(prior.result.revision === session.revision && prior.result.status === session.status, 'STALE_TURN', '这次请求的回应已过期，请读取当前练习。', 409);
      return clone(prior.result);
    }
    validateTurn(session, input);
    requireValue(!translating.has(id), 'TRANSLATION_BUSY', '中文参考正在准备，请稍等一下再开口。', 409);
    const pending = running.get(id);
    if (pending) {
      requireValue(pending.requestId === input.requestId && pending.fingerprint === fingerprint, 'TURN_BUSY', '上一段内容仍在处理中。', 409);
      return pending.promise;
    }
    const controller = new AbortController();
    const turnTimeout=courseFor(session).sceneMode?Math.min(115000,config.timeoutMs*10):config.timeoutMs;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(turnTimeout), ...(enforceSessionLimits?[AbortSignal.timeout(Math.max(1, session.createdAt + sessionDurationMs - now()))]:[])]);
    const assertCurrent = () => {
      const current = store.get(id);
      if (current) expireIfNeeded(current);
      requireValue(current && current.owner === owner && current.status === 'active' && current.revision === session.revision, 'STALE_TURN', '这次回应已经过期，不会继续播放。', 409);
      signal.throwIfAborted();
    };
    const provider = getProvider(session);
    const usageOffset = provider.usage?.length || 0;
    const task = { requestId: input.requestId, fingerprint, controller };
    const started = performance.now();
    task.promise = Promise.resolve().then(async () => {
      const working = clone(session);
      if(operationName!=='help')delete working.practiceResponse;
      seedConversation(working);
      let audio;
      try {
        assertCurrent();
        audio = await operation(working, provider, signal, assertCurrent);
        assertCurrent();
        const current = store.get(id);
        requireValue(current && current.owner === owner && current.status === 'active' && current.revision === session.revision, 'STALE_TURN', '这次回应已经过期，不会继续播放。', 409);
        working.revision += 1;
        working.playbackEvents = current.playbackEvents || [];
        working.usage.push(...clone(provider.usage?.slice(usageOffset) || []));
        working.response.latencyMs = Math.round(performance.now() - started);
        attachMedia(working, audio);
        appendConversation(working, operationName, input, now());
        if (Object.keys(working.requests).length + 1 >= turnLimit(working)) markSessionLimit(working);
        const result = visible(working);
        working.requests[input.requestId] = { fingerprint, result };
        store.set(working);
        return result;
      } catch (error) {
        const current = store.get(id);
        if (current) {
          expireIfNeeded(current);
          current.usage.push(...clone(provider.usage?.slice(usageOffset) || []));
          store.set(current);
        }
        throw error;
      } finally { if (running.get(id) === task) running.delete(id); }
    });
    running.set(id, task);
    return task.promise;
  }

  return {
    isBusy: id => running.has(id) || translating.has(id) || languageReviews.busy(id),
    listCourses() { return courses.list(); },
    sweep() {
      languageReviews.sweep();
      purgeMedia();
      for (const session of store.all()) expireIfNeeded(session);
      for (const [id, task] of translating) if (!store.get(id)) task.controller.abort();
      for (const id of providers.keys()) if (!store.get(id) && !running.has(id)) { providers.delete(id); purgeMedia(id); }
    },
    async createSession(owner, { mode = 'fixed', provider = 'demo', courseId = course.id, roleId } = {}, { requireSpeech = false, classroom = false, speech } = {}) {
      requireValue(['fixed', 'dynamic'].includes(mode) && ['demo', 'live'].includes(provider), 'INVALID_MODE', '练习模式无效。');
      const selected=courses.get(courseId);
      const curriculum=selected?.forRole&&(!selected.selectedRoleId||selected.selectedRoleId!==roleId)?selected.forRole(roleId):selected;
      requireValue(curriculum && !curriculum.archived, 'INVALID_COURSE', '所选课程不可用或已归档，请返回场景页选择。');
      for (const id of providers.keys()) if (!store.get(id) && !running.has(id)) { providers.delete(id); purgeMedia(id); }
      const session = { ...curriculum.initialState(), id: newSessionId(), owner, mode, provider, courseId, resultVersion: 1, courseVersion: curriculum.course.version, revision: 0, status: 'active', createdAt: now(), requests: {}, usage: [], skipped: [], playbackEvents: [], response: { text: curriculum.start, source: 'fixed', fallbackReason: null, audioUrl: null } };
      if(speech??config.speechProfile)session.speech=clone(speech??config.speechProfile);
      if (curriculum.initialDialogue) session.response.dialogue = clone(curriculum.initialDialogue);
      if(curriculum.initialDialogueTurns)session.response.dialogueTurns=clone(curriculum.initialDialogueTurns);
      session.conversation = [];
      session.classroom = classroom;
      session.conversationIncomplete = false;
      appendConversation(session, 'start', {}, session.createdAt);
      const adapter = getProvider(session);
      if (!adapter.capabilities.text) { providers.delete(session.id); throw fault('PROVIDER_NOT_CONFIGURED', '真实模型尚未配置，请先在本机填写密钥。', 503); }
      if (requireSpeech && (provider !== 'live' || !adapter.capabilities.speech)) { providers.delete(session.id); throw fault('PROVIDER_NOT_CONFIGURED', '真实语音服务尚未配置，请大人帮忙准备一下。', 503); }
      const audio = await prepareAudio(adapter, session.response, AbortSignal.timeout(session.response.dialogueTurns?.length>1?Math.min(115000,config.timeoutMs*session.response.dialogueTurns.length):config.timeoutMs), curriculum.start, courseId,session);
      attachMedia(session, audio);
      session.usage.push(...clone(adapter.usage || []));
      store.set(session);
      return visible(session);
    },
    get(owner, id) { return visible(own(owner, id)); },
    async translate(owner, id, input) {
      const session = own(owner, id);
      requireValue(!languageReviews.busy(id), 'REVIEW_BUSY', '表达建议正在准备，请稍等再查看中文。', 409);
      requireValue(!courseFor(session).archived, 'COURSE_ARCHIVED', '这份课程已归档，只能查看历史。', 409);
      requireValue(input && Object.keys(input).length === 1 && typeof input.messageId === 'string' && /^[a-zA-Z0-9_-]{1,150}$/u.test(input.messageId), 'INVALID_TRANSLATION', '请选择一句伙伴说过的话。');
      const message = conversationOf(session).messages.find(item => item.id === input.messageId && item.role === 'assistant');
      requireValue(message && typeof message.text === 'string' && message.text.length <= 2000 && /[a-z]/iu.test(message.text) && !/[\u3400-\u9fff]/u.test(message.text), 'INVALID_TRANSLATION', '这句话暂时无法查看中文。');
      requireValue(!running.has(id), 'TURN_BUSY', '先完成当前操作，再看中文。', 409);
      const textHash = hash(message.text);
      const cache = session.chineseTranslations?.[message.id];
      const cached = cache && cache.textHash === textHash && cache.courseVersion === session.courseVersion && cache.ruleVersion === 'translation-v1' && validChinese(cache.textZh);
      const record = (current, value) => {
        current.chineseTranslations ??= {};
        current.chineseTranslations[message.id] = { textHash, courseVersion: current.courseVersion, ruleVersion: 'translation-v1', textZh: value.textZh, source: value.source };
        if (current.status === 'active') {
          const curriculum = courseFor(current);
          const targets = curriculum.course.engineType === 'oral' ? curriculum.view(current)?.pendingGoals?.map(goal => goal.id) ?? [] : current.step === 'done' ? [] : [current.step];
          for (const target of targets) if (!current.helpHistory.some(help => help.kind === 'translation' && help.target === target && help.messageId === message.id)) current.helpHistory.push({ id: randomUUID(), kind: 'translation', target, messageId: message.id, source: 'chinese-reference', occurredAt: now() });
        }
        store.set(current);
        return { messageId: message.id, textZh: value.textZh, source: value.source, costs: summarizeCosts(current.usage) };
      };
      if (cached) return record(session, cache);
      const textZh = fixedChinese(message.text);
      if (textZh) return record(session, { textZh, source: 'fixed' });
      const pending = translating.get(id);
      if (pending) {
        requireValue(pending.messageId === message.id && pending.textHash === textHash, 'TRANSLATION_BUSY', '先看完这句，再看下一句中文。', 409);
        return pending.promise;
      }
      requireValue((session.translationCallsCount ?? 0) < 20, 'TRANSLATION_LIMIT', '这次练习的中文参考请求已到上限，已准备好的中文仍可查看。', 429);
      const provider = getProvider(session);
      requireValue(typeof provider.translate === 'function', 'TRANSLATION_UNAVAILABLE', '这句话的中文参考还没准备好。', 503);
      session.translationCallsCount = (session.translationCallsCount ?? 0) + 1;
      store.set(session);
      const usageOffset = provider.usage?.length ?? 0;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs)]);
      const task = { messageId: message.id, textHash, controller };
      task.promise = Promise.resolve().then(async () => {
        try {
          signal.throwIfAborted();
          const translated = await provider.translate({ text: message.text }, signal);
          signal.throwIfAborted();
          requireValue(validChinese(translated.textZh), 'PROVIDER_INVALID', '中文参考暂时没准备好，请稍后重试。', 502);
          const current = own(owner, id);
          signal.throwIfAborted();
          requireValue(current.courseVersion === session.courseVersion && conversationOf(current).messages.some(item => item.id === message.id && item.text === message.text), 'STALE_TRANSLATION', '这句话的记录已改变，不会显示旧中文。', 409);
          const result = record(current, { textZh: translated.textZh, source: 'model' });
          result.costs = summarizeCosts([...current.usage, ...clone(provider.usage?.slice(usageOffset) ?? [])]);
          return result;
        } finally {
          if (translating.get(id) === task) translating.delete(id);
          const current = store.get(id);
          if (current && current.owner === owner) {
            current.usage.push(...clone(provider.usage?.slice(usageOffset) ?? []));
            store.set(current);
          }
        }
      });
      translating.set(id, task);
      return task.promise;
    },
    recordEvent(owner, id, input) {
      const session = own(owner, id);
      requireValue(input.revision === session.revision && session.status !== 'stopped', 'STALE_TURN', '播放记录已过期。', 409);
      if (input.type === 'material_opened') {
        const curriculum = courseFor(session);
        requireValue(input.elapsedMs === null && session.status === 'active' && curriculum.course.engineType === 'oral' && !running.has(id), 'INVALID_EVENT', '当前无法查看课本。', 409);
        const goals = curriculum.view(session)?.pendingGoals ?? [];
        requireValue(goals.length > 0, 'INVALID_EVENT', '当前没有练习任务。', 409);
        for (const goal of goals) if (!session.helpHistory.some(help => help.kind === 'material' && help.target === goal.id)) {
          session.helpHistory.push({ id: randomUUID(), kind: 'material', target: goal.id, source: 'textbook-view', occurredAt: now() });
        }
        store.set(session);
        return { recorded: true };
      }
      requireValue(['audio_started', 'audio_ended', 'audio_failed'].includes(input.type) && (input.elapsedMs === null || (Number.isFinite(input.elapsedMs) && input.elapsedMs >= 0 && input.elapsedMs <= 120000)), 'INVALID_EVENT', '播放记录无效。');
      session.playbackEvents ??= [];
      requireValue(session.playbackEvents.length < 200, 'EVENT_LIMIT', '播放记录达到上限。', 429);
      session.playbackEvents.push({ revision: input.revision, type: input.type, elapsedMs: input.elapsedMs, source: 'client-observed-unverified', occurredAt: now() });
      store.set(session);
      return { recorded: true };
    },
    async submit(owner, id, input) {
      requireValue((typeof input.text === 'string') !== Boolean(input.audio), 'INVALID_INPUT', '请提交文字或一段录音。');
      if (typeof input.text === 'string') requireValue(input.text.trim().length > 0 && input.text.length <= 2000, 'INVALID_INPUT', '文字需为 1—2000 字符。');
      if (input.audio) {
        const { mimeType, base64 } = input.audio;
        requireValue(['audio/webm', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/wav', 'audio/ogg', 'audio/ogg;codecs=opus'].includes(mimeType), 'INVALID_AUDIO', '不支持这种录音格式。');
        requireValue(typeof base64 === 'string' && base64.length > 0 && base64.length % 4 === 0 && base64.length <= Math.ceil(8 * 1024 * 1024 / 3) * 4, 'INVALID_AUDIO', '录音内容无效或过大。');
        const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
        requireValue(!/[^A-Za-z0-9+/]/.test(base64.slice(0, base64.length - padding)), 'INVALID_AUDIO', '录音内容编码无效。');
      }
      return mutate(owner, id, input, 'submit', async (session, provider, signal, assertCurrent) => {
        const curriculum=courseFor(session);
        const isFruit=curriculum.course.id === course.id;
        const isOral=curriculum.course.engineType === 'oral';
        requireValue(curriculum.course.steps.includes(session.step), 'NOT_SPEAKING_STEP', '当前步骤不能继续输入。', 409);
        const pending = curriculum.sceneMode && currentFollowUp(session);
        const context = isOral ? {...curriculum.context(session), ...(pending ? {followUp:pending} : {})} : null;
        let text = input.text?.trim();
        let understanding;
        let technicalError = null;
        let understandingStage = input.audio ? 'transcribe' : 'understand';
        let understandingFailure = null;
        try {
          if (input.audio) {
            understandingStage = 'audio_decode';
            // Only a server-owned clip can reuse a completed stream. The
            // browser cannot nominate a transcript or a replacement recording.
            const prepared=realtimeSpeech?.audio===input.audio;
            const audio = await measure('decode',()=>prepared?input.audio:normalizeAudio(input.audio, signal));
            assertCurrent();
            understandingStage = 'transcribe';
            const roles=curriculum.sceneDefinition?.roles??curriculum.definition?.rolePlan?.roles??[];
            const namedEntities=[...new Set(roles.flatMap(r=>String(r.nameZh??'').match(/[A-Za-z][A-Za-z'-]{0,39}/gu)??[]))].slice(0,12);
            text = (await measure('asr',()=>prepared?realtimeSpeech:provider.transcribe(audio, signal, { step: session.step,...(isOral?{practiceLanguage:'English',namedEntities}:{}) }))).text;
            requireValue(typeof text === 'string' && text.trim().length > 0 && text.length <= 2000, 'ASR_UNCERTAIN', '本次语音未形成可用识别结果。', 502);
            text = text.trim();
            assertCurrent();
            // UI progress is best-effort; no state/goal is committed here.
            if(!prepared)try{await onTranscript?.({sessionId:session.id,requestId:input.requestId,revision:session.revision,text});}catch{}
            assertCurrent();
          }
          assertCurrent();
          const choice = isFruit && session.step === 'choose' ? parseChoice(text) : null;
          understandingStage = isOral ? 'oral-understand' : 'understand';
          understanding = isOral ? await measure('understand',()=>provider.understandOralTask({text,context},signal)) : !isFruit ? await provider.understandTask({text,context:curriculum.context(session)},signal) : choice === null
            ? await provider.understand({ text, step: session.step }, signal)
            : { intent: 'choice', fruit: choice === 'none' ? null : choice, polarity: null, targetExpression: false };
          assertCurrent();
          if (isOral && ['answer', 'question', 'uncertain', 'out_of_scope'].includes(understanding.intent)) {
            understandingStage = 'oral-verify';
            const proposal = understanding;
            understanding = await measure('verify',async()=>{
              const request = {text,context,proposal};
              if (provider.mode==='live' && input.audio && context.sceneMode) {
                const local = await localSceneEvidence(request,measure);
                if (local) return local;
              }
              const checked = await provider.verifyOralUnderstanding(request,signal);
              return provider.mode==='live' ? verifyOralEvidence(checked,{text,context}) : checked;
            });
          }
        } catch (error) {
          technicalError = error.code || 'understanding_failed';
          if (isOral) understandingFailure = { stage: understandingStage, errorCode: technicalError, diagnostic: error.diagnostic ?? null };
          understanding = { intent: 'uncertain', fruit: null, polarity: null, targetExpression: false };
          if(isOral) session.pendingGoalId = null;
        }
        assertCurrent();
        const before = clone(session);
        const decision = curriculum.actionFor(understanding, session, text);
        decision.understanding = understanding;
        decision.recovery = recoveryFor({ technicalError, stage: understandingStage, understanding, action: decision.action,
          inputMode:input.audio?'audio':'text',transcript:text,practiceLanguage:isOral?'English':undefined,context });
        if (decision.recovery?.kind === 'scene_follow_up') decision.next.unknownCount = 0;
        // Keep the transcript and specific recovery message, but do not treat
        // an unverified language mismatch as an assessable English attempt.
        if (decision.recovery?.kind === 'recognition_language') technicalError = 'ASR_LANGUAGE_UNCONFIRMED';
        if (decision.recovery?.kind === 'conversation') decision.next.unknownCount = 0;
        if (decision.recovery?.kind === 'goal_unconfirmed' && curriculum.focusHint?.(text, session))
          decision.recovery.text = '还差一点。可以自己再试一次，也可以点「看看还差什么」。';
        const evidenceTarget = decision.evidenceTarget || session.step;
        const relevantHelp = session.helpHistory.filter(help => (help.target === evidenceTarget || !isFruit && understanding.goalIds?.includes(help.target)) && expressionHelpKinds.has(help.kind));
        const attempt = { id: randomUUID(), target: evidenceTarget, inputMode: input.audio ? 'audio' : 'text', transcript: text || null, transcriptSource: input.audio ? 'asr-unverified' : 'typed-debug', understanding, technicalError, informationComplete: !technicalError && decision.informationComplete, targetExpression: !technicalError && decision.targetExpression, oralEvidence: Boolean(input.audio) && !technicalError && decision.informationComplete, unprompted: relevantHelp.length === 0, helpIds: relevantHelp.map(help => help.id), courseVersion: session.courseVersion, ruleVersion: !isFruit ? 'party-policy-v1' : decision.action.type === 'decision' ? 'policy-v2-voice-choice' : 'policy-v1', occurredAt: now() };
        if (isOral) {
          // Only the second attempt can finish the goal. Neither transcript
          // nor the pronunciation reference is ever a splice of two recordings.
          const prior = pending && understanding.usesFollowUp && decision.informationComplete ? session.attempts.at(-1) : null;
          if (prior) attempt.oralEvidence = attempt.oralEvidence && prior.inputMode === 'audio';
          if (curriculum.learnerDialogue) attempt.dialogue = curriculum.learnerDialogue(before);
          attempt.ruleVersion = 'oral-policy-v2';
          attempt.languageFeedback = [];
          attempt.goalEvidence = (technicalError ? [] : decision.evidenceGoalIds ?? []).map(goalId => {
            const helps = session.helpHistory.filter(help => help.target === goalId && expressionHelpKinds.has(help.kind));
            const evidence = understanding.goalEvidence?.find(item => item.goalId === goalId);
            return { goalId, informationComplete: true, targetExpression: evidence?.targetExpression ?? decision.targetExpression,
              ...(evidence?.evidenceText ? { evidenceText: evidence.evidenceText, speechAct: evidence.speechAct } : {}),
              ...(prior ? {priorAttemptId:prior.id} : {}),
              oralEvidence: Boolean(input.audio) && (!prior || prior.inputMode === 'audio'),
              unprompted: !prior && helps.length === 0, helpIds: helps.map(help => help.id) };
          });
          attempt.unprompted = attempt.goalEvidence.length > 0 && attempt.goalEvidence.every(item => item.unprompted);
          attempt.helpIds = [...new Set(attempt.goalEvidence.flatMap(item => item.helpIds))];
        }
        if (provider.mode === 'live') attempt.communicationPolicyVersion = communicationPolicyVersion;
        session.attempts.push(attempt);
        if (input.audio) attempt.inputAudioHash = inputAudioHash(input.audio);
        if (understandingFailure) {
          session.privateAudits ??= [];
          session.privateAudits.push({ requestId: input.requestId, attemptId: attempt.id, revision: session.revision + 1, ...understandingFailure });
        }
        if (isOral && understanding.rejectedEvidence?.length) {
          session.privateAudits ??= [];
          session.privateAudits.push({ requestId: input.requestId, attemptId: attempt.id, revision: session.revision + 1, stage: 'oral-evidence', rejectedEvidence: understanding.rejectedEvidence });
        }
        if (!technicalError) {
          session.step = decision.next.step;
          if(isFruit) { session.preferences = decision.next.preferences; session.asked = decision.next.asked; }
          else {
            session.completedGoals=decision.next.completedGoals;
            if(isOral) session.pendingGoalId=decision.next.pendingGoalId;
            if(decision.next.status) session.status=decision.next.status;
            if(decision.next.endReason) session.endReason=decision.next.endReason;
          }
          session.unknownCount = decision.next.unknownCount;
          if (decision.action.type === 'decision') applyDecision(session, decision, input.audio ? 'audio' : 'text');
        }
        if (understanding.intent === 'stop' || understanding.intent === 'safety') {
          session.status = 'stopped';
          session.endReason = understanding.intent;
        }
        // A focused goal ends here. Do not synthesize or append the rest of the
        // full scene (which could include the answer to a subsequent challenge).
        const goalDone=session.rehearsal?.kind==='goal'&&!decision.recovery&&!technicalError&&
          attempt.goalEvidence?.some(e=>e.goalId===session.rehearsal.goalId&&e.informationComplete);
        const baseline = decision.recovery?.text ?? curriculum.fixedResponse(decision.action);
        session.response = technicalError
          ? { text: baseline, source: 'fallback', fallbackReason: technicalError, speaker: 'system', recovery: { kind: decision.recovery.kind } }
          : session.mode === 'dynamic'&&!decision.action.dialogueTurns ? await produceResponse(provider, text, decision, before, signal, curriculum, assertCurrent)
          : { text: baseline, source: 'fixed', fallbackReason: null, ...(decision.recovery ? { speaker: decision.recovery.speaker, recovery: { kind: decision.recovery.kind } } : {}) };
        if (curriculum.responseDialogue) session.response.dialogue = session.response.speaker === 'system' || ['stop','safety','help'].includes(understanding.intent)
          ? curriculum.platformDialogue() : curriculum.responseDialogue(before, decision);
        if(goalDone){
          session.status='completed';session.step='done';session.endReason='goal_complete';
          session.response={text:'这次目标练完啦！',source:'fixed',speaker:'system',dialogue:curriculum.platformDialogue()};
        }else if(!technicalError&&!decision.recovery&&decision.action.dialogueTurns)session.response.dialogueTurns=clone(decision.action.dialogueTurns);
        assertCurrent();
        const audio = session.status === 'stopped' || session.status === 'active' && Object.keys(session.requests).length + 1 >= turnLimit(session) ? null : await measure('voice',()=>prepareAudio(provider, session.response, signal, baseline, curriculum.course.id,session));
        const { audit, ...approved } = session.response;
        if (audit) {
          session.privateAudits ??= [];
          session.privateAudits.push({ requestId: input.requestId, attemptId: attempt.id, revision: session.revision + 1, ...audit });
        }
        session.response = approved;
        if(isOral && !technicalError) for(const target of decision.autoHelpTargets ?? []) session.helpHistory.push({id:randomUUID(),kind:'keyword',target,source:'automatic-clarification',occurredAt:now()});
        attempt.response = { ...clone(approved), revision: session.revision + 1, textHash: hash(approved.text), audioHash: audio ? hash(audio.bytes) : null };
        return audio;
      });
    },
    async help(owner, id, input) {
      return mutate(owner, id, input, 'help', async (session, provider, signal, assertCurrent) => {
        const curriculum=courseFor(session);
        let question=null,text;
        if(input.kind==='voice'){
          requireValue(input.audio&&typeof input.audio.base64==='string'&&input.audio.base64.length>0&&input.audio.base64.length%4===0&&input.audio.base64.length<=Math.ceil(8*1024*1024/3)*4&&!/[^A-Za-z0-9+/]/.test(input.audio.base64.replace(/={1,2}$/,''))
            &&['audio/webm','audio/webm;codecs=opus','audio/mp4','audio/mp4;codecs=mp4a.40.2','audio/wav','audio/ogg','audio/ogg;codecs=opus'].includes(input.audio.mimeType),'INVALID_AUDIO','请提交一段有效的求助录音。');
          const audio=await normalizeAudio(input.audio,signal);assertCurrent();
          question=(await provider.transcribe(audio,signal,{purpose:'tutor',practiceLanguage:'Chinese or English'})).text;
          requireValue(typeof question==='string'&&question.trim().length>0&&question.length<=2000,'ASR_UNCERTAIN','没听清这次问题，请重新录音或选择下方提示。',502);question=question.trim();assertCurrent();
          const hints=Object.fromEntries(['instruction','keyword','starter','example'].map(kind=>[kind,curriculum.helpText(kind,session)]).filter(([,value])=>value));
          const context=curriculum.view?.(session);
          const answer=await provider.answerTutor({question,goal:curriculum.course.instructions[session.step],role:context?.learnerRoleZh??session.learnerRoleId??'学生',hints,
            history:session.helpHistory.filter(h=>h.target===session.step&&h.question).slice(-3).map(h=>({question:h.question,answer:h.answer}))},signal);
          requireValue(typeof answer?.text==='string'&&answer.text.trim().length>0&&answer.text.length<=600,'TUTOR_INVALID','老师的回答暂时未准备好，请重新提问。',502);text=answer.text.trim();
        }else if(input.kind==='focus')text=currentFocusHint(curriculum,session,input.target);
        else text=curriculum.helpText(input.kind, session, input.target);
        requireValue(text, 'INVALID_HELP', '提示类型无效。');
        assertCurrent();
        session.practiceResponse??=clone(session.response);
        session.practiceResponse.audioUrl=null;delete session.practiceResponse.audioSegments;
        session.helpHistory.push({ id: randomUUID(), kind: input.kind, target: curriculum.course.engineType === 'oral'&&input.kind!=='voice' ? input.target ?? session.step : session.step, ...(question?{question,answer:text}:{}),occurredAt: now() });
        session.response = { text, source: input.kind==='voice'?'dynamic':'fixed', fallbackReason: null, tutoring:true };
        if(input.kind!=='voice'&&session.learnerRoleId)session.response.speechRoleId=session.learnerRoleId;
        if (curriculum.platformDialogue) session.response.dialogue = curriculum.platformDialogue();
        return prepareAudio(provider, session.response, signal, text, curriculum.course.id,session);
      });
    },
    async skip(owner, id, input) {
      return mutate(owner, id, input, 'skip', async (session, provider, signal) => {
        const curriculum=courseFor(session);
        if(curriculum.course.id !== course.id) {
          const decision=curriculum.skip(session);
          session.skipped=decision.next.skipped;
          session.step=decision.next.step;
          session.unknownCount=decision.next.unknownCount;
          if(curriculum.course.engineType === 'oral') session.pendingGoalId=decision.next.pendingGoalId;
          if(decision.next.status) session.status=decision.next.status;
          if(decision.next.endReason) session.endReason=decision.next.endReason;
          if(session.rehearsal?.kind==='goal'){
            session.step='done';session.status='stopped';session.endReason='skipped';
            session.response={text:'这次先练到这里。',source:'fixed',speaker:'system',dialogue:curriculum.platformDialogue()};
            return null;
          }
          const text=curriculum.fixedResponse(decision.action);
          session.response={text,source:'fixed',fallbackReason:null};
          if(decision.action.dialogueTurns)session.response.dialogueTurns=clone(decision.action.dialogueTurns);
          if (curriculum.responseDialogue) session.response.dialogue=curriculum.responseDialogue(session,decision);
          return prepareAudio(provider,session.response,signal,text,curriculum.course.id,session);
        }
        session.skipped.push(session.step);
        session.step = ({ apples: 'bananas', bananas: 'ask', ask: 'choose', choose: 'done' })[session.step];
        session.unknownCount = 0;
        if (session.step === 'done') { session.status = 'completed'; session.endReason = 'skipped'; }
        const text = ({ bananas: fixed.bananas, ask: fixed.invite, choose: fixed.choose, done: fixed.skipped })[session.step];
        session.response = { text, source: 'fixed', fallbackReason: null };
        return prepareAudio(provider, session.response, signal, text,session.courseId,session);
      });
    },
    async decide(owner, id, input) {
      return mutate(owner, id, input, 'decide', async (session, provider, signal) => {
        requireValue(courseFor(session).course.id === course.id && session.step === 'choose' && ['apples', 'bananas', 'none'].includes(input.choice), 'INVALID_DECISION', '当前不能进行这个选择。', 409);
        const decision = actionFor({ intent: 'choice', fruit: input.choice === 'none' ? null : input.choice, polarity: null, targetExpression: false }, session);
        applyDecision(session, decision, 'click');
        session.response = { text: fixedResponse(decision.action), source: 'fixed', fallbackReason: null };
        return prepareAudio(provider, session.response, signal, session.response.text,session.courseId,session);
      });
    },
    stop(owner, id) {
      const session = own(owner, id);
      running.get(id)?.controller.abort();
      translating.get(id)?.controller.abort(fault('TRANSLATION_CANCELLED', '中文查看已取消，不会更改练习。', 409));
      if (session.status !== 'active') return visible(session);
      seedConversation(session);
      if (session.status === 'active') { session.status = 'stopped'; session.endReason = 'user_exit'; session.revision += 1; }
      session.response = { text: fixed.stopped, source: 'fixed', fallbackReason: null, audioUrl: null };
      if (courseFor(session).platformDialogue) session.response.dialogue = courseFor(session).platformDialogue();
      appendConversation(session, 'stop', {}, now());
      purgeMedia(id);
      store.set(session);
      return visible(session);
    },
    remove(owner, id) {
      own(owner, id);
      languageReviews.clear(id);
      running.get(id)?.controller.abort();
      translating.get(id)?.controller.abort(fault('TRANSLATION_CANCELLED', '中文查看已取消，不会更改练习。', 409));
      purgeMedia(id);
      providers.delete(id);
      store.delete(id);
      return { deleted: true };
    },
    getMedia(owner, id, mediaId) {
      const session = own(owner, id);
      const item = media.get(mediaId);
      const reviewText = item?.kind === 'language-review' && session.languageReview?.status === 'ready'
        ? session.languageReview.items.find(review => review.id === item.itemId)?.better : null;
      const validText = item?.kind === 'language-review' ? session.status !== 'active' && session.endReason !== 'safety' && reviewText : session.status !== 'stopped' && session.response.text;
      requireValue(item && validText && item.owner === owner && item.sessionId === id && item.revision === session.revision && item.courseVersion === session.courseVersion && item.expiresAt > now() && item.textHash === hash(validText) && item.bytesHash === hash(item.bytes), 'MEDIA_EXPIRED', '该音频已过期或当前不可播放。', 410);
      return { bytes: item.bytes, mimeType: item.mimeType };
    },
    languageReview: (owner, id, input, authorize) => languageReviews.review(owner, id, input, authorize),
    languageReviewAudio: (owner, id, input, authorize) => languageReviews.audio(owner, id, input, authorize),
  };
}
