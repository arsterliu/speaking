import { messageLabel, applyPlaybackRate, renderConversation, courseEntryState, taskTitle, renderTaskView, helpRequest, practiceReadiness, practicePartyCourse, progressiveHelp, managementReadiness, createChineseView, renderTextbookCards, picturebookPresentation, recoveryPresentation, renderLanguageReview, renderPronunciation, studentError } from './practice-view.js';

(() => {
  'use strict';

  const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
  const MAX_RECORD_MS = 60_000;
  const isPlatformLab = window.location?.pathname === '/admin/lab';
  const isManagement = isPlatformLab || window.location?.pathname === '/manage';
  document.body.dataset.surface = isManagement ? 'manage' : 'practice';
  const STORAGE_KEY = isManagement ? 'speaking-management-session' : 'fruit-practice-session';
  const STEP_NAMES = { apples: '说说你喜欢苹果吗', bananas: '说说你喜欢香蕉吗', ask: '问问小伙伴喜欢什么', choose: '选出共同喜欢的水果', done: '本次任务已结束' };
  const STATUS_NAMES = { active: '练习进行中', completed: '任务已完成', stopped: '练习已结束', technical: '技术原因中止' };
  const SOURCE_NAMES = { fixed: '固定回应', dynamic: '动态回应', fallback: '固定回退', help: '固定帮助', demo: '模拟回应', 'dynamic-demo': '模拟动态回应' };
  const byId = (id) => document.getElementById(id);
  const pronunciationElements = Object.fromEntries(['panel', 'mode', 'mode-group', 'mode-hint', 'note', 'consent', 'consent-label', 'consent-text', 'reference', 'reference-group', 'reference-hint', 'request', 'status', 'result', 'costs', 'play-original', 'play-converted', 'audio-status'].map(name => [name.replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase()), byId(`pronunciation-${name}`)]));
  let pronunciationAudio = null;
  let pronunciationController = null;
  let pronunciationMessage = '';
  let pronunciationAudioController = null;
  let pronunciationAudioMessage = '';
  let pronunciationPlaybackUrl = '';
  const pronunciationPlayer = new Audio();
  pronunciationPlayer.controls = true;
  pronunciationPlayer.preload = 'metadata';
  pronunciationPlayer.hidden = true;
  byId('pronunciation-audio-player').append(pronunciationPlayer);
  const helpButtons = [...document.querySelectorAll('[data-help]')];
  const choiceButtons = [...document.querySelectorAll('[data-choice]')];
  const speedButtons = [...document.querySelectorAll('[data-playback-rate]')];
  const taskElements = {
    card: byId('task-context-card'), context: byId('task-context'), learnerRole: byId('task-learner-role'),
    partnerRole: byId('task-partner-role'), pendingGoals: byId('task-pending-goals'), prerequisiteNote: byId('task-prerequisite-note'),
    helpTargetField: byId('help-target-field'), helpTarget: byId('help-target')
  };
  const player = new Audio();
  document.querySelector('.audio-row').append(byId('response-chinese'), byId('audio-status'));
  player.preload = 'none';
  let playbackRate = applyPlaybackRate(player);
  const reviewPlayer = new Audio();
  applyPlaybackRate(reviewPlayer, playbackRate);
  const reviewAudioUrls = new Map();
  let reviewController = null;
  let reviewBusy = false;
  let reviewAudioBusy = false;
  let reviewAudioItem = '';
  let reviewAudioMessage = '';
  const reviewElements = { panel: byId('language-review'), status: byId('language-review-status'), note: byId('language-review-note'),
    list: byId('language-review-list'), request: byId('language-review-request'), audioStatus: byId('language-review-audio-status') };
  const childHelp = progressiveHelp();
  let expiryTimer = null;
  byId('management-connection').append(byId('capability-note'), byId('refresh-config'));
  byId('management-privacy').append(byId('live-consent-label'), byId('consent-error'));
  if (isManagement) {
    for (const id of ['scene-page', 'setup', 'workspace', 'result-panel', 'cost-panel', 'evidence-panel']) byId('management-preview-content').append(byId(id));
    document.title = '练习准备 · 开口小伙伴';
    document.querySelector('.intro .eyebrow').textContent = '教师准备';
    byId('footer-note').textContent = '课堂试用准备版 · 课程尚未完成正式教学审核';
    document.querySelector('.skip-link').textContent = '跳到练习设置';
    byId('management-link').hidden = true;
    if (isPlatformLab) {
      document.title = '平台评测实验室 · 开口小伙伴';
      document.querySelector('.intro .eyebrow').textContent = '平台管理 · 成人实验室';
      byId('footer-note').textContent = '仅供平台管理员进行成人技术验证。';
      const back = document.createElement('a'); back.href = '/admin'; back.textContent = '返回平台管理';
      document.querySelector('.intro').prepend(back);
      byId('classroom-preparation').hidden = true;
      document.querySelector('.management-records').hidden = true;
      document.querySelector('.sample-badge').textContent = '平台实验室';
      document.querySelector('.prototype-notice p').textContent = '课程与评测仅供成人开发验证，尚未完成正式教学审核。此入口需要平台管理员账号。';
      byId('management-preview').querySelector('summary').textContent = '成人验证、费用与技术记录';
      byId('management-preview').querySelector('p').textContent = '使用自拟文本或自愿成人录音核对服务表现。';
      const labHelp = document.createElement('a');
      labHelp.href = '/account?view=help&returnTo=%2Fadmin%2Flab#help-lab';
      labHelp.target = '_blank';
      labHelp.rel = 'noopener';
      labHelp.textContent = '使用帮助 · 评测实验室的成人录音';
      for (const note of byId('management-privacy').querySelectorAll('.privacy-copy')) note.remove();
      byId('management-privacy').insertBefore(labHelp, byId('live-consent-label'));
      byId('live-consent-label').querySelector('span').textContent = '我已阅读使用帮助，同意将本次成人验证数据发送给已配置的云端服务。';
      byId('management-preview').open = true;
    }
  } else {
    for (const element of [byId('recovery-notice'), document.querySelector('.response-card'), document.querySelector('.playback-settings'), byId('speaking-controls'), document.querySelector('.child-help-tools'), byId('pronunciation-panel'), byId('decision-panel'), byId('session-actions'), byId('busy-status'), document.querySelector('.child-recovery')]) byId('practice-controls').append(element);
    document.querySelector('.response-card').prepend(byId('picturebook-companion'));
    byId('practice-controls').after(byId('textbook-reference'), byId('conversation-panel'), byId('picturebook-background'));
    byId('picturebook-background').append(byId('task-context-card'));
    byId('textbook-reference').append(byId('picturebook-background'));
    byId('conversation-panel').after(byId('session-actions'));
    byId('conversation-panel').open = false;
  }

  let config = null;
  let configController = null;
  let session = null;
  let picturebookSessionId = '';
  let controller = null;
  let epoch = 0;
  let busy = '';
  let online = navigator.onLine !== false;
  let reconnectRequired = false;
  let mustSync = false;
  let locallyStopped = false;
  let localLimitReached = false;
  let retryAction = null;
  let capture = null;
  let microphoneRequest = null;
  let audioReader = null;
  let playbackUrl = '';
  let playbackEpoch = 0;
  let hasPlayed = false;
  let responseTiming = null;
  let savedSessionId = readSavedSession();
  let showingSetup = false;
  let selectedCourseId = 'fruit-picnic';
  let reviewingChild = false;
  let chineseBusy = false;
  const chineseView = createChineseView({
    document,
    canRequest: () => Boolean(session) && !busy && !reviewController && !chineseBusy && !capture && !microphoneRequest && !mustSync && networkAvailable() && !reconnectRequired && !document.hidden,
    onBusyChange: value => { chineseBusy = value; renderControls(); },
    requestTranslation: async (id, messageId, signal) => {
      const result = await api(sessionPath(id, '/translations'), { method: 'POST', body: { messageId }, signal });
      if (session?.id === id && !signal.aborted && result.costs) {
        session.costs = result.costs;
        if (isManagement) renderEvidence();
      }
      return result;
    }
  });
  let textbookController = null;
  let textbookSignature = '';
  let textbookLoaded = false;
  const courseInfo = id => config?.courses?.find(item => item.id === id) ?? (id === 'fruit-picnic' ? config?.course : null);
  const stepName = state => state.step === 'done' ? '本次任务已结束' : state.stepNames?.[state.step] ?? STEP_NAMES[state.step] ?? '教材任务';

  function readSavedSession() {
    try { return localStorage.getItem(STORAGE_KEY) || ''; } catch { return ''; }
  }

  function saveSessionId(value) {
    savedSessionId = value;
    try {
      if (value) localStorage.setItem(STORAGE_KEY, value);
      else localStorage.removeItem(STORAGE_KEY);
      if (isManagement) {
        if (value && reviewingChild) localStorage.setItem('speaking-management-view-only', value);
        else localStorage.removeItem('speaking-management-view-only');
      }
    } catch {
      showNotice('浏览器未允许保存恢复标记；刷新后可能无法恢复。本页不会在浏览器中保存录音或对话文本。');
    }
  }

  function availability(value) {
    if (typeof value === 'boolean') return value;
    if (!value || typeof value !== 'object') return undefined;
    for (const key of ['available', 'enabled', 'configured', 'ready']) {
      if (typeof value[key] === 'boolean') return value[key];
    }
    return undefined;
  }

  function providerCapability(provider) {
    return config?.capabilities?.providers?.[provider] ?? config?.capabilities?.[provider] ?? config?.providers?.[provider];
  }

  function providerAvailable(provider) {
    const capability = availability(providerCapability(provider));
    return capability === undefined ? provider === 'demo' : capability;
  }

  function modeAvailable(mode, provider = 'live') {
    const providerData = providerCapability(provider);
    const modes = providerData?.modes ?? config?.capabilities?.modes ?? config?.modes;
    if (Array.isArray(modes)) return modes.includes(mode);
    return availability(modes?.[mode]) !== false;
  }

  function microphoneAvailable() {
    return Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  }

  function recordingAllowed() {
    return microphoneAvailable() && session?.provider === 'live' && config?.capabilities?.speech === true;
  }

  function activeSession() {
    return session?.status === 'active' && !locallyStopped && !localLimitReached;
  }

  function networkAvailable() {
    return online && navigator.onLine !== false;
  }

  function playableSession() {
    return Boolean(session && ['active', 'completed'].includes(session.status) && !locallyStopped && !localLimitReached);
  }

  function sessionPath(id, suffix = '') {
    return `/api/sessions/${encodeURIComponent(id)}${suffix}`;
  }

  function showNotice(message) {
    byId('notice').textContent = message;
    byId('notice').hidden = !message;
  }

  function clearError() {
    retryAction = null;
    byId('error-box').hidden = true;
    byId('error-retry').hidden = true;
  }

  function showError(message, retry = null, retryLabel = '重试') {
    byId('error-text').textContent = isManagement ? message : studentError(message);
    byId('error-box').hidden = false;
    retryAction = retry;
    byId('error-retry').hidden = !retry;
    byId('error-retry').textContent = retryLabel;
  }

  async function api(path, { method = 'GET', body, signal, keepalive = false } = {}) {
    if (!networkAvailable()) throw new Error('当前网络离线，请联网后再试。');
    const requestController = new AbortController();
    const onAbort = () => requestController.abort();
    let timedOut = false;
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) requestController.abort();
    const timeout = setTimeout(() => { timedOut = true; requestController.abort(); }, 45_000);
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') {
      if (!config?.csrf) {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        throw new Error('安全令牌尚未就绪，请刷新服务状态后重试。');
      }
      headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = config.csrf;
    }
    try {
      const response = await fetch(path, {
        method, headers, credentials: 'same-origin', cache: 'no-store',
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
        signal: requestController.signal, keepalive
      });
      let data;
      try { data = await response.json(); } catch {
        if (response.ok && response.status === 204) return null;
        const error = new Error('服务未返回有效的 JSON，请确认本地服务已启动。');
        error.status = response.status;
        throw error;
      }
      if (!response.ok || data?.error) {
        const error = new Error(typeof data?.error?.message === 'string' ? data.error.message : `服务请求失败（${response.status}）`);
        error.status = response.status;
        error.code = data?.error?.code;
        throw error;
      }
      return data;
    } catch (error) {
      if (timedOut) throw new Error('等待服务超时，结果尚未确认。');
      if (error.name === 'TypeError') throw new Error('网络连接中断，请检查本地服务是否仍在运行。');
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  function renderConfig() {
    const liveAvailable = providerAvailable('live');
    byId('live-consent-label').hidden = false;
    byId('capability-note').textContent = !config
      ? '服务配置未就绪，请启动本地服务后刷新。'
      : liveAvailable && config?.capabilities?.speech === true ? '文字和语音服务已配置，实际可用性仍需练习验证。' : '还需要准备文字和语音服务，请完成本机配置后重新检查。';
    const course = courseInfo(session?.courseId ?? selectedCourseId);
    byId('course-label').textContent = typeof course?.title === 'string' ? ['开发样例', course.title, course.versionLabel].filter(Boolean).join(' · ') : '英语口语 · 选水果';
    const entries = courseEntryState(config);
    byId('party-availability').textContent = entries.oralNotice;
    byId('scene-count').textContent = `可用 ${entries.sceneCount} 个场景`;
    const isParty = course?.sceneId === 'surprise-party' || ['surprise-party-oral-v1', 'surprise-party-draft'].includes(session?.courseId ?? selectedCourseId);
    byId('page-title').textContent = isPlatformLab ? '评测实验室' : isManagement ? '把练习准备好' : isParty ? '一起准备惊喜生日派对吧' : '今天，我们吃什么水果？';
    document.querySelector('.intro-copy').textContent = isPlatformLab ? '验证服务连接、录音和评测表现。课堂练习由教学工作台单独开放。' : isManagement ? '先预演课程，再确认录音授权，陪学生一起开口。' : isParty ? '描述动作、和妈妈通电话，再邀请朋友一起聚会。' : '说说你的喜好，问问小伙伴，再选出共同喜欢的水果。';
    byId('start-button').textContent = isParty ? '开始派对任务 →' : '开始水果任务 →';
    byId('save-settings').disabled = !config || Boolean(busy) || !networkAvailable();
    renderControls();
  }

  function applySettings() {
    const settings = config?.practiceSettings;
    if (!settings) return;
    byId('live-consent').checked = settings.consent === true;
    byId('classroom-reviewed').checked = settings.classroomReviewed === true;
    byId('classroom-consent').checked = settings.classroomConsent === true;
    byId('consent-error').hidden = true;
    byId('live-consent').removeAttribute('aria-invalid');
  }

  function draftSettings() {
    return { provider: 'live', mode: 'dynamic', partyCourseId: practicePartyCourse(), consent: byId('live-consent').checked,
      classroomReviewed: !isPlatformLab && byId('classroom-reviewed').checked, classroomConsent: !isPlatformLab && byId('classroom-consent').checked };
  }

  function renderManagementReadiness() {
    let state = managementReadiness(config, draftSettings());
    if (isPlatformLab && config) {
      const connected = config.capabilities?.live && config.capabilities?.speech;
      const consent = config.practiceSettings?.consent && byId('live-consent').checked;
      state = { state: connected && consent ? 'ready' : 'pending', title: connected ? consent ? '可以开始成人验证' : '确认数据发送范围' : '请先配置语音服务',
        message: connected ? '保存数据发送确认后，在下方选择场景进行成人验证。' : '检查平台服务配置，然后刷新连接状态。' };
    }
    if (!networkAvailable()) state = { state: 'offline', title: '连接断开了', message: '网络恢复后请刷新服务状态，再保存设置或开始练习。' };
    else if (!config && !configController) state = { state: 'disconnected', title: '还没有连上服务', message: '请确认本地服务已启动，再点“重新连接”或刷新服务状态。' };
    byId('management-readiness').dataset.state = state.state;
    byId('management-title').textContent = state.title;
    byId('management-readiness-note').textContent = state.message;
    byId('save-settings').textContent = busy === '正在保存设置…' ? '正在保存…' : isPlatformLab ? '保存验证设置' : state.state === 'ready' ? '打开学生练习页' : '保存准备情况';
  }

  function showConsentError(message) {
    byId('consent-error').textContent = message;
    byId('consent-error').hidden = false;
    byId('live-consent').setAttribute('aria-invalid', 'true');
    byId('management-privacy').scrollIntoView?.({ block: 'center', behavior: 'instant' });
    byId('live-consent').focus();
  }

  function settingsChanged() {
    byId('consent-error').hidden = true;
    byId('live-consent').removeAttribute('aria-invalid');
    byId('settings-status').textContent = isPlatformLab ? '修改后请保存。' : '修改后请保存。撤回课堂确认后，学生练习将暂停新的录音上传与云端请求。';
    renderConfig();
  }

  async function saveSettings() {
    if (!isManagement || !config || busy || !networkAvailable() || capture || microphoneRequest) return;
    if (!isPlatformLab && managementReadiness(config, draftSettings()).state === 'ready') {
      window.location.href = '/';
      return;
    }
    if (!byId('live-consent').checked && !config.practiceSettings?.consent) {
      clearError();
      showConsentError('请勾选上方确认框，再保存。录音和文字会发给已配置的服务，用于识别和生成回应。');
      return;
    }
    busy = '正在保存设置…';
    clearError();
    byId('consent-error').hidden = true;
    renderConfig();
    try {
      const settings = await api('/api/practice-settings', { method: 'POST', body: draftSettings() });
      config.practiceSettings = settings;
      byId('settings-status').textContent = isPlatformLab ? '验证设置已保存。' : practiceReadiness(config).ready ? '已保存，可以打开学生练习页。' : '已保存。课堂确认未完成时，仅开放教师本人预演。';
    } catch (error) {
      if (error.code === 'CONSENT_REQUIRED') showConsentError(error.message);
      else showError(error.message);
      byId('settings-status').textContent = '没有保存成功，原设置不变。';
    } finally {
      busy = '';
      renderConfig();
    }
  }

  async function loadConfig() {
    if (!networkAvailable() || activeSession() || busy) return;
    configController?.abort();
    const currentController = new AbortController();
    configController = currentController;
    config = null;
    clearError();
    byId('refresh-config').disabled = true;
    renderConfig();
    byId('capability-note').textContent = '正在获取课程和服务能力…';
    try {
      const result = await api('/api/config', { signal: currentController.signal });
      if (configController !== currentController) return;
      const csrf = result?.csrf ?? result?.csrfToken;
      if (typeof csrf !== 'string' || !csrf) throw new Error('配置缺少 CSRF 令牌，暂时不能开始。');
      config = { ...result, csrf };
      applySettings();
      return true;
    } catch (error) {
      if (currentController.signal.aborted) return;
      showError(error.message, loadConfig, '重新连接');
    } finally {
      if (configController === currentController) {
        configController = null;
        byId('refresh-config').disabled = false;
        renderConfig();
      }
    }
  }

  function renderControls() {
    const active = activeSession();
    const recording = Boolean(capture || microphoneRequest);
    const disconnected = !networkAvailable();
    const networkBlocked = disconnected || reconnectRequired;
    const blocked = networkBlocked || !active || Boolean(busy) || chineseBusy || mustSync || recording || reviewingChild;
    const inChoice = !session?.taskView && session?.step === 'choose';
    const entries = courseEntryState(config, { busy, networkBlocked, hasSession: Boolean(session) });
    byId('choose-party-scene').disabled = entries.oralDisabled;
    byId('choose-party-warmup').disabled = !isManagement || Boolean(busy || session) || !networkAvailable() || !courseInfo('surprise-party-warmup-v1')?.available;
    byId('choose-scene').disabled = !config || Boolean(busy) || networkBlocked || Boolean(session);
    const provider = session?.provider ?? 'live';
    const badge = byId('service-badge');
    badge.className = 'badge';
    if (disconnected || reconnectRequired) {
      badge.textContent = `${provider === 'live' ? '真实服务' : '模拟服务'} · ${disconnected ? '离线' : '待同步'}`;
      badge.classList.add('offline');
    } else if (session) {
      badge.textContent = provider === 'live' ? '真实服务 · Live' : '模拟服务 · Demo';
      badge.classList.add(provider === 'live' ? 'live' : 'demo');
    } else if (config) {
      badge.textContent = '语音练习待开始';
      badge.classList.add('live');
    } else {
      badge.textContent = configController ? '正在连接服务' : '服务未连接';
      badge.classList.add('offline');
    }
    byId('scene-page').hidden = Boolean(session) || showingSetup;
    byId('setup').hidden = Boolean(session) || !showingSetup;
    byId('workspace').hidden = !session;
    byId('start-button').disabled = networkBlocked || !config || courseInfo(selectedCourseId)?.available === false || !courseInfo(selectedCourseId) || Boolean(busy) || !providerAvailable('live') || !modeAvailable('dynamic') || !byId('live-consent').checked;
    byId('refresh-config').disabled = disconnected || Boolean(configController) || Boolean(busy);
    byId('restore-button').hidden = !savedSessionId || Boolean(session);
    byId('restore-button').disabled = disconnected || !config || Boolean(busy);
    byId('error-retry').disabled = disconnected || Boolean(busy);
    byId('live-consent').disabled = Boolean(busy);
    byId('classroom-reviewed').disabled = Boolean(busy);
    byId('classroom-consent').disabled = Boolean(busy);
    const noHelpTarget = Boolean(session?.taskView) && !session.taskView.helpGoals?.length;
    byId('help-target').disabled = blocked || noHelpTarget;
    helpButtons.forEach(button => { button.disabled = blocked || noHelpTarget; });
    choiceButtons.forEach(button => { button.disabled = blocked || !inChoice; });
    byId('debug-text').disabled = blocked;
    byId('debug-submit').disabled = blocked;
    byId('skip-button').disabled = blocked;
    byId('stop-button').disabled = networkBlocked || session?.status !== 'active' || busy === '正在结束练习…' || busy === '正在删除数据…';
    byId('sync-button').disabled = disconnected || !session || Boolean(busy) || recording;
    byId('session-actions').hidden = !session || (session.status !== 'active' && !mustSync);
    byId('stop-button').hidden = session?.status !== 'active';
    byId('stop-button').textContent = locallyStopped ? '重试结束练习' : '结束本次练习';
    byId('skip-button').hidden = !active;
    byId('delete-button').disabled = networkBlocked || !session || busy === '正在删除数据…' || busy === '正在结束练习…';
    byId('confirm-delete').disabled = networkBlocked || Boolean(busy);
    byId('new-button').disabled = networkBlocked || Boolean(busy);
    byId('decision-panel').hidden = !active || !inChoice;
    byId('speaking-controls').hidden = Boolean(session) && !active;
    byId('record-button').disabled = microphoneRequest ? true : capture ? false : blocked || !recordingAllowed();
    byId('record-button').classList.toggle('recording', Boolean(capture));
    byId('record-button').setAttribute('aria-pressed', String(Boolean(capture)));
    byId('record-label').textContent = microphoneRequest ? '等待麦克风权限…' : capture ? '我说完了' : '开始录音';
    byId('record-note').textContent = session?.provider === 'demo' ? '模拟服务不提供语音识别，请使用文字调试' : !microphoneAvailable() ? '此浏览器无法录音，可使用文字调试' : session && !recordingAllowed() ? '真实语音未配置，可使用文字调试' : '最长 60 秒 · 最大 8 MB';
    byId('busy-status').textContent = disconnected ? '当前网络离线，联网并同步后才能继续。' : busy || (chineseBusy ? '正在准备中文，稍等一下就能继续说。' : reconnectRequired ? '网络已恢复，请先同步会话。' : mustSync ? '结果待确认，请重试原请求或刷新会话。' : '');
    byId('busy-status').setAttribute('aria-busy', String(Boolean(busy) || chineseBusy));
    const canPlay = !networkBlocked && playableSession() && !busy && !mustSync && !recording && Boolean(playbackUrl) && !document.hidden;
    byId('play-button').disabled = !canPlay;
    byId('replay-button').disabled = !canPlay;
    byId('session-status').textContent = locallyStopped && session?.status === 'active' ? '本地已停止 · 待同步'
      : session?.status === 'completed' && ['skipped','insufficient_evidence'].includes(session.endReason) ? '练习结束 · 有跳过或证据不足' : STATUS_NAMES[session?.status] ?? '准备开始';
    renderChildControls();
    renderReview();
    renderAssessment();
  }

  function renderAssessment() {
    if (!isManagement || reviewingChild || session?.classroom) {
      pronunciationElements.panel.hidden = true;
      pronunciationElements.consent.checked = false;
      pronunciationElements.request.disabled = true;
      pronunciationElements.playOriginal.disabled = true;
      pronunciationElements.playConverted.disabled = true;
      pronunciationPlayer.pause();
      return;
    }
    const attempt = session?.attempts?.at(-1);
    const audioAvailable = Boolean(pronunciationAudio && pronunciationAudio.sessionId === session?.id && pronunciationAudio.attemptId === attempt?.id);
    const disabled = Boolean(busy || capture || microphoneRequest || chineseBusy || reviewBusy || reviewAudioBusy || mustSync || reviewingChild || reconnectRequired || !networkAvailable() || document.hidden);
    renderPronunciation(pronunciationElements, session, {
      capability: config?.capabilities?.pronunciation,
      audioAvailable, disabled,
      pending: Boolean(pronunciationController), message: pronunciationMessage, assess: () => void assessRecording()
    });
    const blocked = !audioAvailable || disabled || pronunciationElements.panel.hidden;
    pronunciationElements.playOriginal.disabled = blocked;
    pronunciationElements.playConverted.disabled = blocked;
    pronunciationPlayer.controls = !blocked;
    if (blocked) pronunciationPlayer.pause();
    pronunciationElements.audioStatus.textContent = pronunciationAudioMessage || (audioAvailable
      ? '按原速回放，不受对话语速设置影响。试听转换仅在本机完成，不调用评测服务、不预留费用。录音仅暂存在当前页面。'
      : '新录音的对话处理完成后可回听；历史记录不保存录音，刷新后无法恢复回放。');
  }

  function clearPronunciationPlayback() {
    pronunciationPlayer.pause();
    pronunciationPlayer.hidden = true;
    pronunciationPlayer.removeAttribute('src');
    pronunciationPlayer.load();
    if (pronunciationPlaybackUrl) URL.revokeObjectURL(pronunciationPlaybackUrl);
    pronunciationPlaybackUrl = '';
  }

  async function playPronunciationAudio(kind) {
    if (pronunciationElements.playOriginal.disabled || !pronunciationAudio) return;
    const sample = pronunciationAudio;
    const token = epoch;
    const isCurrent = () => token === epoch && pronunciationAudio === sample && session?.id === sample.sessionId;
    stopPlayback();
    reviewPlayer.pause();
    pronunciationPlayer.pause();
    if (kind === 'converted' && !sample.converted) {
      const current = new AbortController();
      pronunciationAudioController = current;
      busy = '正在本机准备试听音频…';
      pronunciationAudioMessage = '正在本机转换，不发送给评测服务、不预留费用。';
      renderControls();
      try {
        const output = await api(sessionPath(sample.sessionId, '/pronunciation-audio'), { method: 'POST', signal: current.signal,
          body: { attemptId: sample.attemptId, audio: sample.audio } });
        if (!isCurrent() || current.signal.aborted) return;
        sample.converted = output.playbackAudio;
      } catch (error) {
        if (isCurrent()) pronunciationAudioMessage = `试听准备失败：${error.message} 未发起评测。`;
        return;
      } finally {
        if (pronunciationAudioController === current) { pronunciationAudioController = null; busy = ''; renderControls(); }
      }
    }
    if (!isCurrent() || pronunciationElements.playOriginal.disabled) return;
    const audio = kind === 'original' ? sample.audio : sample.converted;
    try {
      const bytes = Uint8Array.from(atob(audio.base64), character => character.charCodeAt(0));
      clearPronunciationPlayback();
      pronunciationPlaybackUrl = URL.createObjectURL(new Blob([bytes], { type: audio.mimeType }));
      pronunciationPlayer.src = pronunciationPlaybackUrl;
      pronunciationPlayer.hidden = false;
      pronunciationPlayer.playbackRate = 1;
      pronunciationPlayer.defaultPlaybackRate = 1;
      pronunciationAudioMessage = kind === 'original' ? '当前回放：本人原录音 · 原速。请留意开头是否完整、音量是否清楚。'
        : `当前回放：${sample.convertedAssessed ? '本次实际送评音频' : '转换后音频预览（尚未确认完成评测）'} · ${audio.durationSeconds.toFixed(2)} 秒 · 原速。试听不增加评测用量。`;
      renderAssessment();
      await pronunciationPlayer.play();
    } catch {
      if (isCurrent()) {
        pronunciationAudioMessage = '音频暂未播放成功，请再次点击回放。不会重新发起评测。';
        renderAssessment();
      }
    }
  }

  pronunciationPlayer.onplay = () => {
    if (pronunciationElements.playOriginal.disabled) { pronunciationPlayer.pause(); return; }
    stopPlayback(); reviewPlayer.pause();
  };
  pronunciationPlayer.onratechange = () => { if (pronunciationPlayer.playbackRate !== 1) pronunciationPlayer.playbackRate = 1; };
  pronunciationPlayer.onerror = () => {
    if (!pronunciationPlaybackUrl) return;
    pronunciationAudioMessage = '浏览器无法播放这份音频，可尝试另一项回放；不会重新发起评测。';
    renderAssessment();
  };
  pronunciationElements.playOriginal.addEventListener('click', () => void playPronunciationAudio('original'));
  pronunciationElements.playConverted.addEventListener('click', () => void playPronunciationAudio('converted'));

  async function assessRecording() {
    if (!isManagement || reviewingChild || session?.classroom) return;
    if (pronunciationElements.request.hidden || pronunciationElements.request.disabled || pronunciationController || !pronunciationAudio || !pronunciationElements.consent.checked) return;
    const current = new AbortController();
    pronunciationController = current;
    busy = '正在评测发音…';
    pronunciationPlayer.pause();
    pronunciationMessage = '';
    const sample = pronunciationAudio;
    const reference = config?.capabilities?.pronunciation?.provider === 'tencent' && pronunciationElements.mode.value === 'sentence'
      ? { referenceText: pronunciationElements.reference.value } : {};
    const token = epoch;
    const isCurrent = () => !current.signal.aborted && token === epoch && session?.id === sample.sessionId;
    renderControls();
    try {
      const result = await api(sessionPath(sample.sessionId, '/pronunciation'), { method: 'POST', signal: current.signal,
        body: { attemptId: sample.attemptId, audio: sample.audio, adultOnly: true, consent: true, ...reference } });
      if (!isCurrent()) return;
      session.pronunciationValidation = result.validation;
      if (result.playbackAudio) {
        sample.converted = result.playbackAudio;
        sample.convertedAssessed = result.entry.status === 'succeeded';
        clearPronunciationPlayback();
        pronunciationAudioMessage = '本次评测使用的音频已可回放；回放不增加评测用量。';
      }
      // Keep this exact recording in memory for an explicitly confirmed comparison.
      pronunciationElements.consent.checked = false;
    } catch (error) {
      if (isCurrent()) pronunciationMessage = `${error.message} 对话成果不受影响；重复查看会复用已保存结果，不会自动重试收费请求。`;
    } finally {
      if (pronunciationController === current) { pronunciationController = null; busy = ''; renderControls(); }
    }
  }
  pronunciationElements.consent.addEventListener('change', renderAssessment);
  pronunciationElements.mode.addEventListener('change', () => {
    pronunciationElements.consent.checked = false;
    pronunciationMessage = '';
    renderAssessment();
  });
  pronunciationElements.reference.addEventListener('input', () => { pronunciationElements.consent.checked = false; renderAssessment(); });

  function renderChildControls() {
    document.body.dataset.hasSession = String(Boolean(session));
    document.body.dataset.hasHistory = String(Boolean(session?.conversation?.length));
    byId('save-settings').disabled = !isManagement || !config || Boolean(busy) || !networkAvailable() || Boolean(capture || microphoneRequest);
    byId('manage-child-session').disabled = Boolean(session || busy) || !config || !networkAvailable();
    if (isManagement) { renderManagementReadiness(); return; }
    const active = activeSession();
    document.querySelector('.child-help-tools').hidden = !active;
    byId('session-status').textContent = active ? '聊天中' : '聊天结束';
    const history = byId('conversation-list');
    byId('conversation-latest').hidden = history.scrollHeight <= history.clientHeight + 1;
    const help = childHelp.request(session);
    const helpLevel = childHelp.level(session);
    const blocked = !active || Boolean(busy || capture || microphoneRequest) || chineseBusy || mustSync || reconnectRequired || !networkAvailable();
    byId('child-help').disabled = blocked || !help;
    byId('recover-button').hidden = !session || !(mustSync || reconnectRequired);
    byId('recover-button').disabled = Boolean(busy || capture || microphoneRequest) || !networkAvailable();
    byId('child-help').hidden = helpLevel > 0;
    byId('child-help-more').hidden = helpLevel === 0;
    byId('child-help-more').disabled = blocked || !help;
    byId('child-help-more').textContent = helpLevel >= 3 ? '听完整示范' : '再帮一点';
    byId('child-help-note').textContent = helpLevel > 0 ? '试着说说看，也可以再帮一点。' : '';
    byId('management-link').hidden = Boolean(session);
    const progress = session?.progress;
    byId('student-progress').textContent = active && progress
      ? session.taskView ? `已完成 ${progress.current} / ${progress.total} 个目标` : `第 ${progress.current} / ${progress.total} 步`
      : session ? '这次聊天结束啦' : '';
    document.body.dataset.practiceEnded = String(Boolean(session) && !active);
    byId('back-to-courses').disabled = Boolean(busy) || active;
    byId('setup').hidden = true;
    byId('scene-title').textContent = '选一课，开始聊天';
    if (!session) {
      byId('page-title').textContent = '今天，聊点什么？';
      document.querySelector('.intro-copy').textContent = '听一听，说一说。和小伙伴完成一件小事。';
    }
    byId('choose-scene').textContent = '和小橙聊聊 →';
    byId('choose-party-scene').textContent = '去生日派对 →';
    byId('party-availability').textContent = courseInfo(practicePartyCourse(config))?.available ? '' : '这一课还没准备好，请大人帮忙。';
    byId('choose-party-scene').disabled = Boolean(busy) || Boolean(session) || !networkAvailable() || !courseInfo(practicePartyCourse(config))?.available;
    byId('record-label').textContent = microphoneRequest ? '正在打开麦克风…' : capture ? '我说完了' : busy ? '等我一下…' : '轮到你啦';
    byId('record-button').setAttribute('aria-busy', String(Boolean(busy || microphoneRequest)));
    byId('record-note').textContent = capture ? '说完了，再点一下。' : blocked ? '' : '点一下，开始说英语。';
    byId('record-timer').textContent = capture ? byId('record-timer').textContent : '';
    byId('busy-status').textContent = !networkAvailable() ? '网络断开了，连好后再继续。' : busy ? '稍等一下，小伙伴正在准备。' : mustSync || reconnectRequired ? '正在确认刚才的对话，请点“继续”。' : '';
    if (active && !recordingAllowed() && !busy) byId('record-note').textContent = '麦克风还没准备好，请老师帮忙。';
    byId('transcript-note').hidden = true;
    if (localLimitReached || session?.status === 'stopped' && session.endReason === 'session_limit') {
      byId('result-title').textContent = '先休息一下吧';
      byId('result-description').textContent = localLimitReached && session?.status === 'active'
        ? '聊天时间到了，先休息一下。刚才的对话还在，连接恢复后会确认结束状态。'
        : '这次聊天先到这里，刚才的对话还在。想继续时，可以重新开始。';
    } else if (session && !active) {
      byId('result-title').textContent = session.status === 'completed' && session.endReason === 'task_complete' ? '你完成了这次聊天任务！' : session.status === 'completed' ? '这次聊天结束啦' : '下次再聊吧';
      byId('result-description').textContent = session.endReason === 'safety' ? '先停下来，请找身边信任的大人帮忙。'
        : session.endReason === 'skipped' || session.endReason === 'insufficient_evidence' ? '有些地方跳过了，下次还可以再试试。'
          : session.status === 'technical' ? '小伙伴暂时没准备好，可以请老师帮忙。' : '谢谢你分享自己的想法！和老师回顾一句，再试着说一说。';
    }
    if (active && !session.taskView && session.step === 'choose') byId('turn-hint').textContent = '说说你们一起选什么水果，也可以说没有共同喜欢的水果。';
  }

  function renderSession() {
    if (!isManagement) {
      const scene = picturebookPresentation(session, courseInfo(session?.courseId));
      byId('picturebook-scene').hidden = !scene.visible;
      document.body.dataset.picturebookOpening = String(scene.compactInstruction);
      document.body.dataset.phoneCall = String(scene.hideCompanion);
      byId('picturebook-title').textContent = scene.title;
      byId('picturebook-subtitle').textContent = scene.subtitle;
      byId('picturebook-caption').textContent = scene.caption;
      byId('picturebook-companion').hidden = scene.hideCompanion;
      const art = byId('picturebook-art');
      art.hidden = !scene.image;
      if (scene.image && art.getAttribute('src') !== scene.image) art.src = scene.image;
      art.alt = scene.alt;
      byId('picturebook-background').hidden = !session?.taskView;
      if (picturebookSessionId !== (session?.id ?? '')) {
        picturebookSessionId = session?.id ?? '';
        byId('conversation-panel').open = false;
        byId('picturebook-background').open = false;
      }
    }
    chineseView.setSession(session?.id ?? '', session?.revision);
    renderTaskView(taskElements, session);
    renderTextbookReference();
    renderReview();
    renderControls();
    byId('conversation-panel').hidden = !session;
    const messages = Array.isArray(session?.conversation) ? session.conversation : [];
    const speakers = picturebookPresentation(session, courseInfo(session?.courseId));
    renderConversation(byId('conversation-list'), messages, session?.id ?? '', { createTranslation: chineseView.createControls, renderKey: chineseView.renderKey,
      assistantLabel: session?.courseId === 'surprise-party-oral-v1' ? speakers.speaker : undefined, userLabel: speakers.learner });
    const currentMessage = messages.findLast(message => message.role === 'assistant' && message.revision === session?.revision && message.text === session?.response?.text);
    chineseView.renderCurrent(byId('response-chinese'), currentMessage, session?.id ?? '');
    byId('conversation-count').textContent = `${messages.length} 条记录`;
    byId('conversation-incomplete').hidden = session?.conversationIncomplete !== true;
    const active = activeSession();
    byId('result-panel').hidden = !session || active;
    byId('evidence-panel').hidden = !session;
    const lastAttempt = session?.attempts?.at(-1);
    const showTranscript = lastAttempt?.inputMode === 'audio';
    byId('transcript-note').hidden = !showTranscript;
    byId('transcript-note').textContent = showTranscript
      ? typeof lastAttempt.transcript === 'string' && lastAttempt.transcript
        ? `刚才自动识别为：${lastAttempt.transcript}（可能有误）`
        : '刚才没有得到可用转写，可以重新录音。'
      : '';
    if (!session) {
      document.querySelector('.fruit-stage').hidden = false;
      document.querySelector('.response-card').hidden = false;
      byId('recovery-notice').hidden = true;
      byId('recovery-notice').textContent = '';
      byId('party-stage').hidden = true;
      byId('cost-panel').hidden = true;
      byId('task-title').textContent = '先认识一下水果小伙伴';
      byId('step-label').textContent = '一起完成 4 个小步骤';
      byId('progress-label').textContent = '0 / 4';
      byId('task-progress').max = 4;
      byId('task-progress').value = 0;
      byId('response-text').textContent = "Let's pick some fruit!";
      byId('response-source').textContent = '等待开始';
      byId('fallback-note').hidden = true;
      byId('response-latency').hidden = true;
      byId('audio-detail').hidden = true;
      byId('audio-detail').textContent = '';
      byId('turn-hint').textContent = '准备好了，就点击上方「开始水果任务」。';
      byId('audio-status').textContent = '开始后查看可用语音';
      document.querySelectorAll('[data-step]').forEach(item => item.removeAttribute('aria-current'));
      byId('attempt-list').replaceChildren();
      byId('help-history').textContent = '';
      byId('raw-summary').textContent = '';
      byId('summary-message').textContent = '';
      byId('result-description').textContent = '';
      byId('help-recommendation').hidden = true;
      byId('review-status').textContent = '课程状态：开发样例，尚未审核';
      renderChildControls();
      return;
    }
    const isParty=session.courseKind === 'textbook';
    const recovery = recoveryPresentation(session);
    byId('recovery-notice').hidden = !recovery.notice;
    byId('recovery-notice').textContent = recovery.notice ? `练习提示：${recovery.notice}` : '';
    document.querySelector('.response-card').hidden = recovery.system;
    byId('response-speaker').textContent=session.response?.dialogue ? messageLabel({role:'assistant',dialogue:session.response.dialogue}) : speakers.speaker === '妈妈' && currentMessage?.kind === 'help' ? '小提示' : speakers.speaker;
    byId('encouragement-note').textContent=isParty ? '按故事里的角色慢慢说，也可以使用帮助或跳过。没听清或服务出错，都不算你答错。' : '可以喜欢，也可以不喜欢。没听清或服务出错，都不算你答错。';
    document.querySelector('.fruit-stage').hidden=isParty;
    byId('party-stage').hidden=!isParty || Boolean(session.taskView);
    document.querySelector('.task-heading .eyebrow').textContent=isParty ? 'PARTY TIME' : 'FRUIT TIME';
    const stepItems=(session.steps ?? Object.keys(STEP_NAMES).filter(key=>key !== 'done')).map(id=>{
      const item=document.createElement('li');
      item.dataset.step=id;
      item.textContent=session.stepNames?.[id] ?? STEP_NAMES[id];
      return item;
    });
    byId('course-steps').replaceChildren(...stepItems);
    byId('course-steps').classList.toggle('textbook-steps',isParty);
    const total = Number.isFinite(session.progress?.total) && session.progress.total > 0 ? session.progress.total : 4;
    const current = Number.isFinite(session.progress?.current) ? Math.max(0, Math.min(total, session.progress.current)) : 0;
    byId('task-progress').max = total;
    byId('task-progress').value = current;
    byId('progress-label').textContent = `${current} / ${total}`;
    byId('task-progress').textContent = `${current} / ${total}`;
    byId('step-label').textContent = taskTitle(session, stepName(session));
    byId('task-title').textContent = taskTitle(session, stepName(session));
    document.querySelectorAll('[data-step]').forEach(item => {
      if (active && item.dataset.step === session.step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    byId('turn-hint').textContent = typeof session.instruction === 'string' ? session.instruction : STEP_NAMES[session.step] ?? '先听一听小伙伴，再用英文说说你的想法。';
    if (active && !session.taskView && session.step === 'choose') byId('turn-hint').textContent = '最后一步：录音说 Apples、Bananas 或 No shared fruit（也可说 None），或者点击下方水果按钮。';
    byId('help-recommendation').hidden = session.needsHelp !== true || !active;
    byId('review-status').textContent = `课程状态：${session.reviewStatus === 'development-unreviewed' ? '开发样例，尚未审核' : session.reviewStatus ?? '未提供审核状态'}`;
    const responseText = typeof session.response?.text === 'string' ? session.response.text : '暂时没有可展示的回应。';
    byId('response-text').textContent = responseText;
    byId('response-text').lang = /[\u3400-\u9fff]/u.test(responseText) ? 'zh-CN' : 'en';
    const source = session.response?.source;
    const sourceLabel = SOURCE_NAMES[source] ?? (typeof source === 'string' ? source : '来源未提供');
    byId('response-source').textContent = `${session.provider === 'demo' ? '模拟 · ' : '真实服务 · '}${sourceLabel}`;
    const fallbackReason = session.response?.fallbackReason;
    byId('fallback-note').hidden = !fallbackReason;
    byId('fallback-note').textContent = fallbackReason ? `使用固定回退：${typeof fallbackReason === 'string' ? fallbackReason : JSON.stringify(fallbackReason)}` : '';
    const latencyMs = session.response?.latencyMs;
    byId('response-latency').hidden = !Number.isFinite(latencyMs) || latencyMs < 0;
    byId('response-latency').textContent = Number.isFinite(latencyMs) ? `服务端处理耗时 ${Math.round(latencyMs)} ms（不是提交到实际语音播放的总时延）` : '';
    const audioSource = session.response?.audioSource;
    const audioReviewStatus = session.response?.audioReviewStatus;
    const audioDetails = [];
    if (typeof audioSource === 'string') audioDetails.push(audioSource === 'demo-synthetic' ? '预制合成演示音频（非实时 TTS）' : `音频来源：${audioSource}`);
    if (typeof audioReviewStatus === 'string') audioDetails.push(['unreviewed', 'development-unreviewed'].includes(audioReviewStatus) ? '尚未试听审核' : `音频审核状态：${audioReviewStatus}`);
    byId('audio-detail').textContent = audioDetails.join(' · ');
    byId('audio-detail').hidden = !audioDetails.length;
    renderEvidence();
    if (!active) {
      byId('result-title').textContent = session.status === 'completed' ? isParty ? '派对练习，告一段落啦' : '一起选水果，告一段落啦' : session.status === 'technical' ? '服务遇到了一点问题' : '这次练习先到这里';
      byId('result-badge').textContent = session.status === 'completed' && ['skipped','insufficient_evidence'].includes(session.endReason) ? '练习结束 · 有跳过或证据不足' : STATUS_NAMES[session.status] ?? '本地已停止';
      byId('result-description').textContent = locallyStopped && session.status === 'active'
        ? '本地录音与播放已停止。服务端结束状态尚未确认，请重试结束请求或刷新会话。'
        : session.status === 'technical'
          ? '这是技术故障，不是语言错误。可以查看证据详情，稍后重新开始。'
          : '以下记录来自本次任务；文字调试和按钮选择不计入口语成果，也不代表已掌握相关技能。';
      if (session.readOnly) {
        byId('result-title').textContent = '已归档的练习记录';
        byId('result-description').textContent = '这份课程不再开放练习。历史内容保持原样，可以重新开始当前课程。';
      }
    }
    renderChildControls();
  }

  function renderEvidence() {
    const attempts = Array.isArray(session.attempts) ? session.attempts : [];
    const helps = Array.isArray(session.helpHistory) ? session.helpHistory : [];
    byId('attempt-count').textContent = `${attempts.length} 次尝试`;
    const items = attempts.map((attempt, index) => {
      const item = document.createElement('article');
      item.className = 'attempt-item';
      const heading = document.createElement('h3');
      const inputType = attempt.inputMode ?? attempt.inputType ?? attempt.input?.type ?? attempt.source;
      const isText = ['text', 'debug', 'text-debug'].includes(inputType);
      const isAudio = ['audio', 'voice', 'speech', 'asr'].includes(inputType);
      heading.textContent = `尝试 ${index + 1} · ${isText ? '文字调试，不计口语' : isAudio ? '语音 · 自动识别，可能有误' : '输入类型见详情，未推定为口语成果'}`;
      const content = document.createElement('p');
      const transcript = attempt.transcript ?? attempt.text ?? attempt.input?.text;
      content.textContent = typeof transcript === 'string' ? transcript : '本次尝试未提供可显示转写。';
      const evidence = document.createElement('p');
      evidence.className = 'muted';
      const booleanLabel = value => value === true ? '是' : value === false ? '否' : '未提供';
      evidence.textContent = attempt.technicalError
        ? `技术故障：${attempt.technicalError}。不记为语言错误。`
        : `信息完成：${booleanLabel(attempt.informationComplete)} · 目标句式证据：${booleanLabel(attempt.targetExpression)} · 无提示：${booleanLabel(attempt.unprompted)}`;
      const transcriptSource = document.createElement('p');
      transcriptSource.className = 'muted';
      transcriptSource.textContent = `转写来源：${attempt.transcriptSource === 'asr-unverified' ? '自动识别，未经人工确认' : attempt.transcriptSource === 'typed-debug' ? '键盘输入，仅作调试' : attempt.transcriptSource ?? '未提供'}`;
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '查看本次完整证据';
      const raw = document.createElement('pre');
      raw.textContent = JSON.stringify(attempt, null, 2);
      details.append(summary, raw);
      item.append(heading, content, evidence, transcriptSource, details);
      return item;
    });
    byId('attempt-list').replaceChildren(...items);
    if (!attempts.length) byId('attempt-list').textContent = '还没有尝试记录。';
    byId('help-history').textContent = helps.length ? JSON.stringify(helps, null, 2) : '还没有帮助记录。';
    byId('raw-summary').textContent = JSON.stringify({ courseId:session.courseId,status: session.status, mode: session.mode, provider: session.provider, revision: session.revision, reviewStatus: session.reviewStatus, preferences: session.preferences, asked: session.asked, completedGoals:session.completedGoals,needsHelp: session.needsHelp, summary: session.summary ?? '服务未提供摘要', usage: session.usage ?? '用量与费用未知',costs:session.costs }, null, 2);
    const summary = session.summary ?? {};
    byId('summary-message').textContent = typeof summary.message === 'string' ? summary.message : '服务未提供表现摘要，不推定口语成果。';
    byId('cost-panel').hidden=false;
    const amount=value=>Number.isFinite(value) ? `约 ${value.toFixed(5)} 元` : '未知／未制作';
    const oneTime=courseInfo(session.courseId)?.oneTimeCosts;
    byId('one-time-costs').textContent=session.courseKind === 'textbook'
      ? `一次性教材整理：${amount(oneTime?.imported?.estimatedCny)}；固定语音制作：${amount(oneTime?.fixedAudio?.estimatedCny)}。不重复算进练习费。`
      : '固定语音制作与本次练习分开计；本页不把历史制作费重复算进练习费。';
    const costs=session.costs;
    byId('practice-costs').textContent=session.provider === 'demo' ? '本次模拟练习不调用百炼，不代表真实练习费用。'
      : `本次练习：${amount(costs?.estimatedCny)}，${costs?.calls ?? 0} 次请求。${costs?.unknownCalls ? `另有 ${costs.unknownCalls} 次费用未知；已知部分${amount(costs.knownEstimatedCny)}。` : ''}`;
    byId('cost-details').textContent=JSON.stringify(costs ?? {status:'unknown'},null,2);
  }

  function stopPlayback() {
    playbackEpoch += 1;
    player.pause();
    player.removeAttribute('src');
    player.load();
    if (playbackUrl) byId('audio-status').textContent = '播放已停止，可点击重听';
  }

  function configurePlayback() {
    stopPlayback();
    playbackUrl = '';
    hasPlayed = false;
    const suppliedUrl = session?.response?.audioUrl;
    if (!playableSession()) {
      byId('audio-status').textContent = session ? '会话已停止播放' : '开始后查看可用语音';
      return;
    }
    if (!suppliedUrl) {
      const unavailableReason = session.response?.audioUnavailableReason;
      byId('audio-status').textContent = !isManagement ? '这句暂时没有声音，请老师帮忙读一读。' : typeof unavailableReason === 'string' && unavailableReason ? `本轮语音不可用：${unavailableReason}` : '本轮未提供语音，可阅读上方回应';
      return;
    }
    try {
      const parsed = new URL(suppliedUrl, location.href);
      if (parsed.origin !== location.origin || !parsed.pathname.startsWith(`${sessionPath(session.id)}/media/`) || parsed.username || parsed.password) throw new Error('invalid media');
      playbackUrl = parsed.href;
      byId('audio-status').textContent = '语音已就绪';
    } catch {
      byId('audio-status').textContent = isManagement ? '服务返回了无效媒体地址，已阻止播放' : '这句暂时播放不了，请老师帮忙看看。';
    }
    byId('play-button').textContent = '▶ 播放语音';
  }

  async function playAudio(replay = false) {
    if (!networkAvailable() || reconnectRequired || !playableSession() || busy || mustSync || capture || microphoneRequest || !playbackUrl || document.hidden) return;
    reviewPlayer.pause();
    pronunciationPlayer.pause();
    stopPlayback();
    const token = playbackEpoch;
    const sessionEpoch = epoch;
    const sessionId = session.id;
    const revision = session.revision;
    const isReplay = replay || hasPlayed;
    const startedAt = !isReplay && responseTiming?.sessionId === sessionId && responseTiming.revision === revision ? responseTiming.startedAt : null;
    let started = false;
    let ended = false;
    let failed = false;
    const currentPlayback = () => networkAvailable() && !reconnectRequired && token === playbackEpoch && sessionEpoch === epoch && session?.id === sessionId && session.revision === revision && playableSession() && !document.hidden;
    const observe = type => {
      const elapsedMs = Number.isFinite(startedAt) ? Math.max(0, Math.round(performance.now() - startedAt)) : null;
      void api(sessionPath(sessionId, '/events'), { method: 'POST', body: { revision, type, elapsedMs } }).catch(() => {});
    };
    player.src = playbackUrl;
    applyPlaybackRate(player, playbackRate);
    byId('audio-status').textContent = isReplay ? '正在准备重听…' : '正在准备播放…';
    player.onplaying = () => {
      if (!currentPlayback() || started || failed) return;
      started = true;
      hasPlayed = true;
      byId('audio-status').textContent = isReplay ? '正在重听…' : '正在播放…';
      byId('play-button').textContent = '▶ 播放语音';
      observe('audio_started');
    };
    player.onended = () => {
      if (!currentPlayback() || ended || failed) return;
      ended = true;
      byId('audio-status').textContent = session.status === 'completed' ? '结束语音播放完毕' : '播放完毕，可以开口啦';
      observe('audio_ended');
    };
    player.onerror = () => {
      if (!currentPlayback() || failed) return;
      failed = true;
      byId('audio-status').textContent = isManagement ? '语音加载失败或许可已失效，可点击重试或刷新会话' : '声音没有播放成功，可以点“再听一遍”。';
      byId('play-button').textContent = '↻ 点击重试播放';
      observe('audio_failed');
    };
    try {
      await player.play();
    } catch {
      if (!currentPlayback() || failed) return;
      byId('audio-status').textContent = isManagement ? '尚未播放成功，请点击播放按钮重试' : '点“再听一遍”，听听小伙伴说什么。';
      byId('play-button').textContent = '↻ 点击重试播放';
    }
  }

  function invalidate({ preservePronunciationAudio = false } = {}) {
    epoch += 1;
    pronunciationController?.abort();
    pronunciationController = null;
    pronunciationAudioController?.abort();
    pronunciationAudioController = null;
    clearPronunciationPlayback();
    pronunciationAudioMessage = '';
    if (!preservePronunciationAudio) pronunciationAudio = null;
    pronunciationMessage = '';
    pronunciationElements.consent.checked = false;
    clearReview();
    chineseView.cancelPending();
    resetTextbookReference();
    controller?.abort();
    controller = null;
    cancelRecording();
    stopPlayback();
    if (audioReader?.readyState === FileReader.LOADING) audioReader.abort();
    audioReader = null;
    responseTiming = null;
    busy = '';
  }

  function clearReview() {
    reviewController?.abort();
    reviewController = null;
    reviewBusy = false;
    reviewAudioBusy = false;
    reviewAudioItem = '';
    reviewAudioMessage = '';
    reviewAudioUrls.clear();
    reviewPlayer.onended = null;
    reviewPlayer.onerror = null;
    reviewPlayer.pause();
    reviewPlayer.removeAttribute('src');
    reviewPlayer.load();
  }

  function reviewAllowed() {
    return session && session.status !== 'active' && !session.readOnly && session.endReason !== 'safety'
      && !reviewingChild && !busy && !mustSync && !chineseBusy && !capture && !microphoneRequest
      && networkAvailable() && !reconnectRequired && !document.hidden;
  }

  function renderReview() {
    renderLanguageReview(reviewElements, session, { pending: reviewBusy, audioBusy: reviewAudioBusy,
      audioItem: reviewAudioItem, audioMessage: reviewAudioMessage, disabled: !reviewAllowed(),
      request: () => void loadReview(), listen: id => void listenReview(id) });
    renderAssessment();
  }

  async function loadReview() {
    if (!reviewAllowed() || reviewController || session.languageReview) return;
    const current = new AbortController();
    reviewController = current;
    reviewBusy = true;
    reviewAudioMessage = '';
    const { id, revision } = session;
    const token = epoch;
    const isCurrent = () => !current.signal.aborted && token === epoch && session?.id === id && session.revision === revision;
    renderReview();
    try {
      const result = await api(sessionPath(id, '/language-review'), { method: 'POST', body: { revision }, signal: current.signal });
      if (!isCurrent()) return;
      if (!['ready', 'unavailable'].includes(result.review?.status) || !Array.isArray(result.review.items) || result.review.items.length > 3) throw new Error('invalid review');
      session.languageReview = result.review;
      if (result.costs) session.costs = result.costs;
      renderEvidence();
    } catch {
      if (!isCurrent()) return;
      reviewAudioMessage = '表达建议暂时没准备好，不影响这次练习。刷新记录可查看已保存的结果。';
    } finally {
      if (reviewController === current) {
        reviewController = null;
        reviewBusy = false;
        renderReview();
      }
    }
  }

  async function listenReview(itemId) {
    if (!reviewAllowed() || reviewController || !session.languageReview?.items?.some(item => item.id === itemId)) return;
    const current = new AbortController();
    reviewController = current;
    reviewAudioBusy = true;
    reviewAudioItem = itemId;
    reviewAudioMessage = '正在准备这句的语音…';
    const { id, revision } = session;
    const token = epoch;
    const isCurrent = () => !current.signal.aborted && token === epoch && session?.id === id && session.revision === revision && !document.hidden;
    stopPlayback();
    reviewPlayer.pause();
    pronunciationPlayer.pause();
    renderReview();
    try {
      let audioUrl = reviewAudioUrls.get(itemId);
      if (!audioUrl) {
        const result = await api(sessionPath(id, '/language-review-audio'), { method: 'POST', body: { revision, itemId }, signal: current.signal });
        if (!isCurrent()) return;
        if (result.costs) { session.costs = result.costs; renderEvidence(); }
        if (!result.audioUrl) {
          reviewAudioMessage = '语音暂时没准备好，可以先看文字自己说说。';
          return;
        }
        const parsed = new URL(result.audioUrl, location.href);
        if (parsed.origin !== location.origin || !parsed.pathname.startsWith(`${sessionPath(id)}/media/`) || parsed.username || parsed.password) throw new Error('invalid media');
        audioUrl = parsed.href;
        reviewAudioUrls.set(itemId, audioUrl);
      }
      if (!isCurrent()) return;
      reviewPlayer.src = audioUrl;
      applyPlaybackRate(reviewPlayer, playbackRate);
      reviewPlayer.onended = () => {
        if (!isCurrent()) return;
        reviewAudioMessage = '听完啦，想试着自己说一句也可以。';
        renderReview();
      };
      reviewPlayer.onerror = () => {
        if (!isCurrent()) return;
        reviewAudioUrls.delete(itemId);
        reviewAudioMessage = '语音暂时没播放成功，可以先看文字。';
        renderReview();
      };
      await reviewPlayer.play();
      if (isCurrent()) reviewAudioMessage = '正在播放推荐表达…';
    } catch {
      if (isCurrent()) reviewAudioMessage = '语音暂时没播放成功，可以先看文字。';
    } finally {
      if (reviewController === current) {
        reviewController = null;
        reviewAudioBusy = false;
        renderReview();
      }
    }
  }

  function resetTextbookReference() {
    textbookController?.abort();
    textbookController = null;
    textbookSignature = '';
    textbookLoaded = false;
    byId('textbook-reference').open = false;
    byId('textbook-reference-pages').replaceChildren();
    byId('textbook-reference-retry').hidden = true;
  }

  function renderTextbookReference() {
    const available = activeSession() && !reviewingChild && session.taskView?.sourceIds?.length && courseInfo(session.courseId)?.hasTextbookMaterials === true;
    const signature = available ? JSON.stringify([session.id, session.step, session.revision, session.taskView.sourceIds]) : '';
    if (textbookSignature !== signature) {
      resetTextbookReference();
      textbookSignature = signature;
      byId('textbook-reference-status').textContent = '这段故事在这里。看过以后，再试着自己说。';
    }
    byId('textbook-reference').hidden = !available;
  }

  async function loadTextbookReference() {
    if (!byId('textbook-reference').open || !textbookSignature || textbookLoaded || textbookController) return;
    if (busy || capture || microphoneRequest || mustSync || !networkAvailable() || reconnectRequired || document.hidden) {
      byId('textbook-reference-status').textContent = '先完成当前操作，再打开课本。';
      byId('textbook-reference-retry').hidden = false;
      return;
    }
    const current = new AbortController();
    textbookController = current;
    const signature = textbookSignature;
    const id = session.id;
    const revision = session.revision;
    const isCurrent = () => !current.signal.aborted && signature === textbookSignature && session?.id === id && session.revision === revision && byId('textbook-reference').open;
    byId('textbook-reference-status').textContent = '正在打开课本…';
    byId('textbook-reference-retry').hidden = true;
    try {
      await api(sessionPath(id, '/events'), { method: 'POST', signal: current.signal, body: { revision, type: 'material_opened', elapsedMs: null } });
      if (!isCurrent()) return;
      const material = await api(sessionPath(id, '/materials'), { signal: current.signal });
      if (!isCurrent()) return;
      renderTextbookCards(byId('textbook-reference-pages'), material);
      textbookLoaded = true;
      byId('textbook-reference-status').textContent = '这是这一步的故事片段。看过以后，试着用自己的话说。';
    } catch (error) {
      if (!isCurrent()) return;
      byId('textbook-reference-status').textContent = '课本暂时没打开，再试一次吧。';
      byId('textbook-reference-retry').hidden = false;
    } finally {
      if (textbookController === current) textbookController = null;
    }
  }

  byId('textbook-reference').addEventListener('toggle', () => {
    if (byId('textbook-reference').open) void loadTextbookReference();
    else {
      textbookController?.abort();
      textbookController = null;
    }
  });
  byId('textbook-reference-retry').addEventListener('click', () => void loadTextbookReference());

  function validateSession(result, expectedId) {
    if (!isManagement && result?.classroom !== true) {
      const error = new Error('这份旧练习不能用于课堂，请老师准备后重新选课。');
      error.status = 404;
      throw error;
    }
    if (!result || typeof result.id !== 'string' || !result.id || !Number.isInteger(result.revision) || !STATUS_NAMES[result.status] || !(result.step === 'done' || result.steps?.includes(result.step) || STEP_NAMES[result.step]) || !['fixed', 'dynamic'].includes(result.mode) || !['demo', 'live'].includes(result.provider)) throw new Error('服务返回的会话格式不符合契约，请刷新会话。');
    if (expectedId && result.id !== expectedId) throw new Error('返回的会话与当前会话不一致，已忽略。');
    if (session?.id === result.id && result.revision < session.revision) throw new Error('收到较旧的会话版本，已阻止覆盖，请刷新会话。');
    return result;
  }

  async function perform(job) {
    if (!networkAvailable() || (reconnectRequired && !['sync', 'restore'].includes(job.kind))) return;
    const wasActive = session?.status === 'active';
    invalidate();
    const token = epoch;
    controller = new AbortController();
    const requestController = controller;
    busy = job.label;
    clearError();
    renderControls();
    let succeeded = false;
    try {
      const result = await api(job.path, { method: job.method, body: job.body, signal: requestController.signal });
      if (token !== epoch) return;
      if (job.kind === 'delete') {
        session = null;
        localLimitReached = false;
        showingSetup = false;
        locallyStopped = false;
        saveSessionId('');
        byId('debug-text').value = '';
        showNotice('本次会话数据已删除。');
      } else {
        if (!isManagement && job.kind === 'help') childHelp.accept(session);
        session = validateSession(result, job.sessionId);
        if (isManagement && !reviewingChild && !session.classroom && job.body?.audio && session.attempts?.at(-1)?.inputMode === 'audio') {
          pronunciationAudio = { sessionId: session.id, attemptId: session.attempts.at(-1).id, audio: job.body.audio };
        }
        if (session.status !== 'active' || job.kind === 'start') localLimitReached = false;
        selectedCourseId=session.courseId ?? 'fruit-picnic';
        renderConfig();
        if (Number.isFinite(job.startedAt)) responseTiming = { sessionId: session.id, revision: session.revision, startedAt: job.startedAt };
        saveSessionId(session.id);
        if (job.kind === 'text') byId('debug-text').value = '';
        if (job.kind === 'start' || job.kind === 'restore') {
          locallyStopped = false;
          if (session.provider === 'demo') byId('debug-panel').open = true;
        }
      }
      if (reconnectRequired && ['sync', 'restore'].includes(job.kind)) {
        reconnectRequired = false;
        showNotice('网络已恢复，已获取最新会话状态。');
      }
      mustSync = false;
      configurePlayback();
      scheduleExpiryCheck();
      succeeded = true;
    } catch (error) {
      if (token !== epoch || requestController.signal.aborted) return;
      mustSync = Boolean(session);
      if (job.sessionId && [404, 410].includes(error.status)) {
        session = null;
        locallyStopped = false;
        reconnectRequired = false;
        mustSync = false;
        playbackUrl = '';
        byId('debug-text').value = '';
        saveSessionId('');
        showError('会话已过期、不存在或无法访问，已清除本地恢复标记，可以开始新的练习。');
      } else if (!isManagement && error.code === 'CLASSROOM_NOT_READY') {
        showError(error.message, syncSession, '重新检查');
      } else if (!isManagement && session) {
        showError('刚才的对话还需要确认，请点“继续”。', syncSession, '继续');
        if (['SESSION_LIMIT', 'SESSION_ENDED'].includes(error.code) && job.kind !== 'sync') queueMicrotask(syncSession);
      } else if (reconnectRequired && session) {
        showError(`${error.message} 同步成功前不能继续本次会话。`, syncSession, '重试同步');
      } else if (error.status === 409 && session) {
        showError(`${error.message} 请先获取最新会话，避免重复推进。`, syncSession, '刷新会话');
      } else {
        const retry = job.kind === 'start' ? startSession : () => perform(job);
        showError(`${error.message}${session ? ' 当前结果待确认；重试会复用原请求编号。' : ''}`, retry, job.kind === 'stop' ? '重试结束' : '重试请求');
      }
    } finally {
      if (token === epoch) {
        busy = '';
        controller = null;
        renderSession();
        if (succeeded && !activeSession() && session) byId('result-title').focus({ preventScroll: true });
        if (succeeded && playableSession() && job.kind !== 'sync' && job.kind !== 'restore') void playAudio();
        if (succeeded && wasActive && session?.status !== 'active' && !['sync', 'restore', 'delete'].includes(job.kind)) void loadReview();
      }
    }
  }

  async function startSession() {
    if (!networkAvailable() || reconnectRequired || busy || session || !config) return;
    if (!isManagement) {
      const token = epoch;
      if (!await loadConfig() || token !== epoch || document.hidden || !networkAvailable() || reconnectRequired || busy || session) return;
      const readiness = practiceReadiness(config);
      if (!readiness.ready) {
        showError(readiness.message, startSession, '重新检查');
        return;
      }
    }
    if (!courseInfo(selectedCourseId) || courseInfo(selectedCourseId).available === false || !providerAvailable('live') || !modeAvailable('dynamic')) return;
    if (!byId('live-consent').checked) { showConsentError('请先在上方确认数据发送，再开始练习。'); return; }
    if (!window.crypto?.randomUUID) {
      showError('此环境不支持安全请求编号，请使用本机 localhost 或 127.0.0.1 地址打开。');
      return;
    }
    showNotice('');
    reviewingChild = false;
    locallyStopped = false;
    mustSync = false;
    void perform({ kind: 'start', method: 'POST', path: isManagement ? '/api/sessions' : '/api/practice/sessions', body: isManagement ? { mode: 'dynamic', provider: 'live',courseId:selectedCourseId } : { courseId: selectedCourseId }, label: '正在准备练习任务…' });
  }

  function scheduleExpiryCheck() {
    clearTimeout(expiryTimer);
    expiryTimer = null;
    if (!activeSession() || !Number.isFinite(session.expiresAt)) return;
    const sessionId = session.id;
    expiryTimer = setTimeout(() => {
      if (session?.id !== sessionId || !activeSession()) return;
      invalidate();
      localLimitReached = true;
      mustSync = true;
      renderSession();
      if (networkAvailable()) syncSession();
      else renderSession();
    }, Math.max(0, session.expiresAt - Date.now()) + 50);
  }

  function submitAction(kind, data = {}, startedAt = performance.now()) {
    if (!networkAvailable() || reconnectRequired || !activeSession() || busy || mustSync || capture || microphoneRequest) return;
    const labels = { turns: '正在理解并准备回应…', help: '正在获取固定帮助…', skip: '正在跳过这一步…', decision: '正在确认共同选择…' };
    const job = {
      kind: kind === 'turns' && typeof data.text === 'string' ? 'text' : kind,
      method: 'POST', path: sessionPath(session.id, `/${kind}`), sessionId: session.id,
      body: { requestId: crypto.randomUUID(), revision: session.revision, ...data }, label: labels[kind],
      startedAt: kind === 'turns' ? startedAt : null
    };
    void perform(job);
  }

  function syncSession() {
    if (!networkAvailable() || !session || busy) return;
    void perform({ kind: 'sync', method: 'GET', path: sessionPath(session.id), sessionId: session.id, label: '正在恢复最新会话…' });
  }

  function restoreSession() {
    if (!networkAvailable() || !savedSessionId || !config || busy || session) return;
    if (isManagement) {
      try {
        reviewingChild = localStorage.getItem('speaking-management-view-only') === savedSessionId || localStorage.getItem('fruit-practice-session') === savedSessionId;
      } catch { reviewingChild = true; }
    }
    void perform({ kind: 'restore', method: 'GET', path: sessionPath(savedSessionId), sessionId: savedSessionId, label: '正在恢复上次练习…' });
  }

  function stopSession() {
    if (!networkAvailable() || reconnectRequired || !session || session.status !== 'active' || busy === '正在结束练习…' || busy === '正在删除数据…') return;
    locallyStopped = true;
    void perform({ kind: 'stop', method: 'POST', path: sessionPath(session.id, '/stop'), body: {}, sessionId: session.id, label: '正在结束练习…' });
    renderSession();
  }

  function resetSession() {
    if (!networkAvailable() || reconnectRequired || busy || activeSession()) return;
    invalidate();
    session = null;
    reviewingChild = false;
    localLimitReached = false;
    showingSetup = false;
    locallyStopped = false;
    mustSync = false;
    playbackUrl = '';
    byId('debug-text').value = '';
    byId('record-status').textContent = '';
    clearError();
    showNotice('');
    renderSession();
    renderConfig();
    byId('choose-scene').focus();
  }

  function deleteSession() {
    if (!networkAvailable() || reconnectRequired || !session) return;
    byId('delete-dialog').close();
    locallyStopped = true;
    void perform({ kind: 'delete', method: 'DELETE', path: sessionPath(session.id), body: {}, sessionId: session.id, label: '正在删除数据…' });
    renderSession();
  }

  function stopTracks(stream) {
    stream?.getTracks().forEach(track => track.stop());
  }

  function clearCaptureTimers(recording) {
    clearTimeout(recording.deadline);
    clearInterval(recording.clock);
  }

  function cancelRecording() {
    microphoneRequest = null;
    const recording = capture;
    if (!recording) return;
    capture = null;
    recording.cancelled = true;
    clearCaptureTimers(recording);
    try {
      if (recording.recorder.state !== 'inactive') recording.recorder.stop();
    } catch {
      recording.cancelled = true;
    } finally {
      stopTracks(recording.stream);
      recording.chunks.length = 0;
    }
  }

  function supportedMime() {
    if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
    return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type)) ?? '';
  }

  async function startRecording() {
    if (!networkAvailable() || reconnectRequired || !activeSession() || busy || chineseBusy || mustSync || capture || microphoneRequest || !recordingAllowed() || document.hidden) return;
    stopPlayback();
    pronunciationPlayer.pause();
    clearError();
    const token = { epoch, sessionId: session.id, revision: session.revision };
    microphoneRequest = token;
    byId('record-status').textContent = '请允许使用麦克风，许可后才开始计时。';
    renderControls();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (!networkAvailable() || reconnectRequired || microphoneRequest !== token || token.epoch !== epoch || !activeSession() || document.hidden) {
        stopTracks(stream);
        return;
      }
      const mimeType = supportedMime();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const recording = { recorder, stream, chunks: [], bytes: 0, cancelled: false, sending: false, startedAt: performance.now(), token, mimeType: recorder.mimeType || mimeType };
      if (!recording.mimeType.startsWith('audio/')) throw new Error('浏览器未提供支持的音频格式，请换用支持录音的浏览器或使用文字调试。');
      capture = recording;
      microphoneRequest = null;
      recorder.ondataavailable = event => {
        if (recording.cancelled || !event.data.size) return;
        recording.bytes += event.data.size;
        if (recording.bytes > MAX_AUDIO_BYTES) {
          recording.cancelled = true;
          stopTracks(recording.stream);
          if (recorder.state !== 'inactive') recorder.stop();
          clearCaptureTimers(recording);
          recording.chunks.length = 0;
          if (capture === recording) capture = null;
          if (recording.token.epoch === epoch) {
            busy = '';
            byId('record-status').textContent = '录音超过 8 MB，已丢弃。请录制更短的一段。';
            renderControls();
          }
          return;
        }
        recording.chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (recording.token.epoch !== epoch || recording.cancelled) return;
        recording.cancelled = true;
        stopTracks(recording.stream);
        clearCaptureTimers(recording);
        recording.chunks.length = 0;
        if (capture === recording) capture = null;
        busy = '';
        byId('record-status').textContent = isManagement ? '录音设备中断，本段未提交。请重新录音或使用文字调试。' : '麦克风断开了，这段没有发送。请老师检查后再说一次。';
        renderControls();
      };
      recorder.onstop = () => { void finishRecording(recording); };
      recorder.start(250);
      recording.deadline = setTimeout(() => endRecording('已达 60 秒上限，正在提交本段录音。'), MAX_RECORD_MS);
      recording.clock = setInterval(() => {
        if (capture !== recording) return;
        const seconds = Math.min(60, Math.floor((performance.now() - recording.startedAt) / 1000));
        byId('record-timer').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')} / 01:00`;
      }, 250);
      byId('record-timer').textContent = '00:00 / 01:00';
      byId('record-status').textContent = '正在录音，说完请点击「我说完了」。';
      renderControls();
    } catch (error) {
      stopTracks(stream);
      if (microphoneRequest !== token && capture?.token !== token) return;
      cancelRecording();
      byId('record-status').textContent = !isManagement ? '麦克风没有打开，这段没有发送。请老师帮忙检查后再试。' : ['NotAllowedError', 'SecurityError'].includes(error.name)
        ? '麦克风未获许可。可在浏览器中允许麦克风，或使用文字调试；不会记为语言错误。'
        : error.name === 'NotFoundError' ? '未找到麦克风，可连接设备后重试或使用文字调试。' : error.message || '无法开始录音，请检查麦克风。';
    } finally {
      if (microphoneRequest === token) microphoneRequest = null;
      renderControls();
    }
  }

  function endRecording(message = '录音已结束，正在准备上传…') {
    const recording = capture;
    if (!recording || recording.sending) return;
    recording.sending = true;
    recording.submittedAt = performance.now();
    clearCaptureTimers(recording);
    capture = null;
    busy = '正在准备录音…';
    byId('record-status').textContent = message;
    try {
      if (recording.recorder.state !== 'inactive') recording.recorder.stop();
    } catch {
      recording.cancelled = true;
      recording.chunks.length = 0;
      busy = '';
      byId('record-status').textContent = '录音设备已中断，本段未提交。请重新录音。';
    } finally {
      stopTracks(recording.stream);
    }
    renderControls();
  }

  function blobBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      audioReader = reader;
      reader.onload = () => { if (audioReader === reader) audioReader = null; resolve(String(reader.result).split(',')[1]); };
      reader.onerror = () => { if (audioReader === reader) audioReader = null; reject(new Error('无法读取录音，请重试。')); };
      reader.onabort = () => reject(new DOMException('录音已取消', 'AbortError'));
      reader.readAsDataURL(blob);
    });
  }

  async function finishRecording(recording) {
    stopTracks(recording.stream);
    clearCaptureTimers(recording);
    if (capture === recording) capture = null;
    if (!networkAvailable() || reconnectRequired || recording.cancelled || recording.token.epoch !== epoch || !activeSession() || document.hidden) return;
    busy = '正在准备录音…';
    renderControls();
    recording.submittedAt ??= performance.now();
    try {
      const blob = new Blob(recording.chunks, { type: recording.mimeType });
      recording.chunks.length = 0;
      if (!blob.size || blob.size > MAX_AUDIO_BYTES) throw new Error(blob.size ? '录音超过 8 MB，请录制更短的一段。' : '没有录到声音，请重新录音。');
      const base64 = await blobBase64(blob);
      if (!networkAvailable() || reconnectRequired || recording.token.epoch !== epoch || !activeSession() || document.hidden || session.id !== recording.token.sessionId || session.revision !== recording.token.revision) return;
      busy = '';
      byId('record-status').textContent = isManagement ? '录音已提交。自动识别可能有误，可在证据详情中查看转写。' : '可以打开“我们的对话”，看看刚才听到了什么。';
      submitAction('turns', { audio: { base64, mimeType: recording.mimeType } }, recording.submittedAt);
    } catch (error) {
      if (recording.token.epoch !== epoch) return;
      busy = '';
      byId('record-status').textContent = error.message;
      renderControls();
    }
  }

  function backgroundCleanup(leaving = false) {
    const interrupted = Boolean(capture || microphoneRequest || busy);
    const pending = Boolean(busy);
    // A hidden tab is still the same page. Keep an idle, submitted recording
    // for manual comparison, but discard on navigation, interruption or offline.
    const preservePronunciationAudio = !leaving && !interrupted && networkAvailable() && !mustSync && !reconnectRequired;
    invalidate({ preservePronunciationAudio });
    if (pending && session) mustSync = true;
    if (interrupted) {
      byId('record-status').textContent = '页面已离开前台，录音已停止；未提交的本段录音已丢弃。';
      showNotice(pending ? '页面切换已取消本地等待，服务端结果待确认。返回后请刷新会话。' : '录音与播放已停止，返回后可重新录音。');
    }
    if (leaving && !reviewingChild && session?.status === 'active' && config?.csrf) {
      locallyStopped = true;
      mustSync = true;
      if (networkAvailable()) void api(sessionPath(session.id, '/stop'), { method: 'POST', body: {}, keepalive: true }).catch(() => {});
    }
    renderControls();
  }

  function handleOffline() {
    online = false;
    reconnectRequired = Boolean(session);
    if (session) mustSync = true;
    configController?.abort();
    configController = null;
    backgroundCleanup();
    clearError();
    byId('record-status').textContent = '网络离线，录音已停止；未提交的录音已丢弃。';
    showNotice('当前网络离线，采集、播放及网络操作已暂停。联网后将先同步已有会话。');
    renderControls();
  }

  function handleOnline() {
    if (navigator.onLine === false) return;
    const reconnecting = !online;
    online = true;
    if (reconnecting && session) {
      reconnectRequired = true;
      mustSync = true;
      showNotice('网络已恢复，正在同步已有会话；同步成功前仍暂停操作。');
      syncSession();
    } else if (!session) {
      reconnectRequired = false;
      showNotice('网络已恢复，可以开始新任务或恢复上次练习。');
      if (!config) void loadConfig();
    }
    renderControls();
  }

  byId('choose-scene').addEventListener('click', () => {
    selectedCourseId='fruit-picnic';
    if (!isManagement) { startSession(); return; }
    showingSetup = true;
    renderConfig();
    renderControls();
    byId('setup-title').focus();
  });
  for (const [buttonId, courseId] of [['choose-party-scene', 'surprise-party-oral-v1'], ['choose-party-warmup', 'surprise-party-warmup-v1']]) {
    byId(buttonId).addEventListener('click', () => {
      if (buttonId === 'choose-party-warmup' && !isManagement) return;
      if (!isManagement && buttonId === 'choose-party-scene') {
        selectedCourseId = practicePartyCourse(config);
        startSession();
        return;
      }
      if (!courseInfo(courseId)?.available || session || busy || !networkAvailable() || reconnectRequired) return;
      selectedCourseId = courseId;
      showingSetup = true;
      renderConfig();
      byId('setup-title').focus();
    });
  }
  byId('back-to-scenes').addEventListener('click', () => {
    showingSetup = false;
    renderControls();
    byId('choose-scene').focus();
  });
  byId('start-button').addEventListener('click', startSession);
  byId('save-settings').addEventListener('click', () => { void saveSettings(); });
  byId('manage-child-session').addEventListener('click', () => {
    if (!isManagement || session || busy) return;
    try { savedSessionId = localStorage.getItem('fruit-practice-session') || ''; }
    catch { showError('无法读取本浏览器的恢复标记。'); return; }
    if (savedSessionId) { byId('management-preview').open = true; reviewingChild = true; restoreSession(); }
    else showNotice('本浏览器还没有保存练习记录。');
  });
  byId('refresh-config').addEventListener('click', () => { void loadConfig(); });
  byId('restore-button').addEventListener('click', restoreSession);
  byId('new-button').addEventListener('click', () => {
    if (isManagement) { resetSession(); return; }
    const courseId = selectedCourseId;
    resetSession();
    selectedCourseId = courseId === 'fruit-picnic' ? courseId : practicePartyCourse(config);
    startSession();
  });
  byId('back-to-courses').addEventListener('click', resetSession);
  byId('sync-button').addEventListener('click', syncSession);
  byId('recover-button').addEventListener('click', syncSession);
  byId('stop-button').addEventListener('click', stopSession);
  byId('skip-button').addEventListener('click', () => submitAction('skip'));
  byId('error-retry').addEventListener('click', () => { if (networkAvailable() && !busy) retryAction?.(); });
  byId('play-button').addEventListener('click', () => { void playAudio(); });
  byId('replay-button').addEventListener('click', () => { void playAudio(true); });
  function changePlaybackRate(value) {
    playbackRate = applyPlaybackRate(player, value);
    applyPlaybackRate(reviewPlayer, playbackRate);
    byId('playback-rate').value = String(playbackRate);
    speedButtons.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.playbackRate) === playbackRate)));
  }
  byId('playback-rate').addEventListener('change', event => changePlaybackRate(event.target.value));
  speedButtons.forEach(button => button.addEventListener('click', () => changePlaybackRate(button.dataset.playbackRate)));
  byId('conversation-latest').addEventListener('click', () => {
    const list = byId('conversation-list');
    list.scrollTop = list.scrollHeight;
  });
  byId('record-button').addEventListener('click', () => capture ? endRecording() : void startRecording());
  helpButtons.forEach(button => button.addEventListener('click', () => submitAction('help', helpRequest(session, button.dataset.help, byId('help-target').value))));
  for (const id of ['child-help', 'child-help-more']) byId(id).addEventListener('click', () => {
    const request = childHelp.request(session);
    if (request) submitAction('help', request);
  });
  choiceButtons.forEach(button => button.addEventListener('click', () => submitAction('decision', { choice: button.dataset.choice })));
  byId('live-consent').addEventListener('change', settingsChanged);
  byId('classroom-reviewed').addEventListener('change', settingsChanged);
  byId('classroom-consent').addEventListener('change', settingsChanged);
  byId('debug-form').addEventListener('submit', event => {
    event.preventDefault();
    const text = byId('debug-text').value.trim();
    if (!text) return;
    submitAction('turns', { text });
  });
  byId('delete-button').addEventListener('click', () => {
    if (!networkAvailable() || reconnectRequired || !session) return;
    if (busy) {
      mustSync = true;
      showNotice('正在进行的请求已取消等待；若保留记录，请先刷新会话确认结果。');
    }
    invalidate();
    renderControls();
    byId('delete-dialog').showModal();
  });
  byId('cancel-delete').addEventListener('click', () => byId('delete-dialog').close());
  byId('confirm-delete').addEventListener('click', deleteSession);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) backgroundCleanup();
    else {
      renderControls();
      if (mustSync && session && networkAvailable()) syncSession();
      else if (!isManagement && !session && !busy && !configController && networkAvailable()) void loadConfig();
    }
  });
  window.addEventListener('pagehide', () => backgroundCleanup(true));
  window.addEventListener('beforeunload', () => { clearReview(); cancelRecording(); stopPlayback(); });
  window.addEventListener('pageshow', event => {
    if (event.persisted && session) {
      mustSync = true;
      showNotice('页面已恢复，请刷新会话确认最新状态。');
      renderSession();
    } else if (event.persisted && !isManagement && !session && !busy && networkAvailable()) {
      void loadConfig();
    }
  });
  window.addEventListener('offline', handleOffline);
  window.addEventListener('online', handleOnline);
  renderSession();
  if (networkAvailable()) void loadConfig();
  else handleOffline();
})();
