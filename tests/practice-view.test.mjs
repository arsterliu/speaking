import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

async function view() {
  const url = new URL('../public/practice-view.js', import.meta.url);
  const exists = await access(url).then(() => true, () => false);
  assert.ok(exists, '必须实现可测试的播放与历史视图工具');
  return import(url.href);
}

test('默认稍慢播放且保持音高', async () => {
  const { applyPlaybackRate } = await view();
  const player = { playbackRate: 1, preservesPitch: false };
  assert.equal(applyPlaybackRate(player), 0.75);
  assert.equal(player.playbackRate, 0.75);
  assert.equal(player.preservesPitch, true);
});

test('只允许三种速率，切换直接作用于同一播放器', async () => {
  const { applyPlaybackRate } = await view();
  const player = {};
  for (const rate of [0.5, 0.75, 1]) assert.equal(applyPlaybackRate(player, String(rate)), rate);
  for (const rate of [0, 0.85, 2, NaN, 'fast', null, '']) assert.equal(applyPlaybackRate(player, rate), 0.75);
});

test('新增消息只在原来接近底部或新会话时跟随', async () => {
  const { conversationScrollTop } = await view();
  const dimensions = { scrollHeight: 900, clientHeight: 300 };
  assert.equal(conversationScrollTop({ scrollTop: 200, scrollHeight: 500, clientHeight: 300 }, dimensions, true), 600);
  assert.equal(conversationScrollTop({ scrollTop: 35, scrollHeight: 500, clientHeight: 300 }, dimensions, true), 35);
  assert.equal(conversationScrollTop({ scrollTop: 35, scrollHeight: 500, clientHeight: 300 }, dimensions, false), 600);
});

test('历史输入提示区分自动识别、文字调试和按钮操作', async () => {
  const { messageLabel } = await view();
  assert.match(messageLabel({ role: 'user', inputMode: 'audio' }), /自动识别.*可能有误/u);
  assert.match(messageLabel({ role: 'user', inputMode: 'text' }), /文字调试/u);
  assert.equal(messageLabel({ role: 'system' }), '操作记录');
  assert.equal(messageLabel({ role: 'assistant' }), '练习伙伴');
});

const courses = [
  { id: 'fruit-picnic', sceneId: 'fruit-picnic', available: true },
  { id: 'surprise-party-oral-v1', sceneId: 'surprise-party', available: true, versionLabel: '口语任务新版', notice: '仅限成人开发验证' },
  { id: 'surprise-party-draft', sceneId: 'surprise-party', available: true, versionLabel: '六回合旧版' }
];

test('只提供当前派对入口，归档旧课不影响场景数', async () => {
  const { courseEntryState } = await view();
  const state = courseEntryState({ courses });
  assert.equal(state.sceneCount, 2);
  assert.equal(state.oralDisabled, false);
  assert.equal(Object.hasOwn(state, 'legacyDisabled'), false);
  assert.match(state.oralNotice, /口语任务新版.*成人开发/u);
  assert.equal(Object.hasOwn(state, 'legacyNotice'), false);
});

test('当前课包缺失或不可用时不回退到归档旧课', async () => {
  const { courseEntryState } = await view();
  for (const registered of [courses.filter(course => course.id !== 'surprise-party-oral-v1'), courses.map(course => course.id === 'surprise-party-oral-v1' ? { ...course, available: false, reason: '课包未就绪' } : course)]) {
    const state = courseEntryState({ courses: registered });
    assert.equal(state.oralDisabled, true);
    assert.equal(Object.hasOwn(state, 'legacyDisabled'), false);
    assert.match(state.oralNotice, /通话.*(未就绪|不可用)/u);
    assert.equal(state.sceneCount, 1);
  }
});

test('忙碌、离线或已有会话禁用入口，解除忙碌后重新启用', async () => {
  const { courseEntryState } = await view();
  for (const options of [{ busy: true }, { networkBlocked: true }, { hasSession: true }]) {
    const state = courseEntryState({ courses }, options);
    assert.equal(state.oralDisabled, true);
    assert.equal(Object.hasOwn(state, 'legacyDisabled'), false);
  }
  const restored = courseEntryState({ courses }, { busy: false });
  assert.equal(restored.oralDisabled, false);
  assert.equal(Object.hasOwn(restored, 'legacyDisabled'), false);
  assert.equal(courseEntryState(null).sceneCount, 0);
  assert.equal(courseEntryState({ course: courses[0] }).sceneCount, 1);
});

function taskSession(overrides = {}) {
  return {
    id: 'session-1', step: 'ask-place', instruction: '问问妈妈在哪里，再问朋友在做什么；顺序可以换。',
    taskView: {
      titleZh: '学生发起电话询问', contextZh: '妈妈接起了电话。', learnerRoleZh: '家里的孩子', partnerRoleZh: '故事妈妈',
      pendingGoals: [{ id: 'place', label: '问妈妈在哪里' }, { id: 'action', label: '问朋友在做什么' }],
      helpGoals: [{ id: 'place', label: '询问位置' }, { id: 'action', label: '询问动作' }],
      prerequisiteNoteZh: '提问先备未确认，教学内容和音频尚未审核，仅限成人开发验证。'
    }, ...overrides
  };
}

function taskElements() {
  const document = { createElement: tag => new Element(tag) };
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag;
      this.ownerDocument = document;
      this.children = [];
      this.textContent = '';
      this.value = '';
      this.hidden = false;
    }
    set innerHTML(value) { assert.fail(`不可用 innerHTML 渲染：${value}`); }
    replaceChildren(...children) { this.children = children; }
  }
  return Object.fromEntries(['card', 'context', 'learnerRole', 'partnerRole', 'pendingGoals', 'prerequisiteNote', 'helpTargetField', 'helpTarget'].map(name => [name, new Element(name === 'helpTarget' ? 'select' : 'div')]));
}

test('任务标题取 taskView 而非代表目标或课程名', async () => {
  const { taskTitle } = await view();
  assert.equal(taskTitle(taskSession(), '询问位置'), '学生发起电话询问');
  assert.equal(taskTitle({ step: 'done', taskView: { titleZh: '练习结束' } }, '旧任务'), '练习结束');
  assert.equal(taskTitle({ taskView: null }, '旧任务'), '旧任务');
});

test('任务卡安全展示文字情境、双方角色、剩余目标和先备说明', async () => {
  const { renderTaskView } = await view();
  const elements = taskElements();
  const session = taskSession();
  session.taskView.contextZh = '<img src=x onerror=alert(1)>文字情境';
  renderTaskView(elements, session);
  assert.equal(elements.card.hidden, false);
  assert.equal(elements.context.textContent, session.taskView.contextZh);
  assert.equal(elements.learnerRole.textContent, '家里的孩子');
  assert.equal(elements.partnerRole.textContent, '故事妈妈');
  assert.deepEqual(elements.pendingGoals.children.map(item => item.textContent), ['问妈妈在哪里', '问朋友在做什么']);
  assert.match(elements.prerequisiteNote.textContent, /先备未确认.*尚未审核/u);
  assert.equal(elements.helpTargetField.hidden, false);
  assert.deepEqual(elements.helpTarget.children.map(item => [item.value, item.textContent]), [['place', '询问位置'], ['action', '询问动作']]);
  assert.equal(elements.helpTarget.value, 'place');
});

test('代表 step 和待办目标变化不丢失同任务帮助选择', async () => {
  const { renderTaskView } = await view();
  const elements = taskElements();
  const session = taskSession();
  renderTaskView(elements, session);
  elements.helpTarget.value = 'action';
  renderTaskView(elements, { ...session, step: 'ask-action', taskView: { ...session.taskView, pendingGoals: [session.taskView.pendingGoals[1]], helpGoals: [...session.taskView.helpGoals].reverse() } });
  assert.equal(elements.helpTarget.value, 'action');
  assert.deepEqual(elements.pendingGoals.children.map(item => item.textContent), ['问朋友在做什么']);
});

test('切换任务、会话或已移除选项目标时重置帮助选择', async () => {
  const { renderTaskView } = await view();
  for (const update of [
    session => ({ ...session, id: 'session-2' }),
    session => ({ ...session, taskView: { ...session.taskView, titleZh: '下一项任务' } }),
    session => ({ ...session, taskView: { ...session.taskView, helpGoals: [session.taskView.helpGoals[0]] } })
  ]) {
    const elements = taskElements();
    const session = taskSession();
    renderTaskView(elements, session);
    elements.helpTarget.value = 'action';
    renderTaskView(elements, update(session));
    assert.equal(elements.helpTarget.value, 'place');
  }
});

test('清空或恢复旧会话不会遗留任务卡、角色、目标和帮助选择', async () => {
  const { renderTaskView } = await view();
  for (const nextSession of [null, { id: 'legacy', courseId: 'surprise-party-draft' }]) {
    const elements = taskElements();
    renderTaskView(elements, taskSession());
    renderTaskView(elements, nextSession);
    assert.equal(elements.card.hidden, true);
    for (const name of ['context', 'learnerRole', 'partnerRole', 'prerequisiteNote']) assert.equal(elements[name].textContent, '');
    assert.deepEqual(elements.pendingGoals.children, []);
    assert.deepEqual(elements.helpTarget.children, []);
    assert.equal(elements.helpTarget.value, '');
    assert.equal(elements.helpTargetField.hidden, true);
  }
});

test('没有待办目标时说明已经完成，不泄漏伙伴事实或预先示范', async () => {
  const { renderTaskView } = await view();
  const elements = taskElements();
  renderTaskView(elements, taskSession({ taskView: { titleZh: '结束', pendingGoals: [], helpGoals: [], hiddenFacts: "I'm at work", example: 'Where are you?' } }));
  assert.equal(elements.pendingGoals.children[0].textContent, '本任务没有待办目标。');
  assert.equal(elements.context.textContent, '');
  assert.equal(elements.helpTarget.value, '');
  assert.equal(elements.helpTargetField.hidden, true);
});

test('新版帮助只提交本任务有效目标，旧版不传 target', async () => {
  const { helpRequest } = await view();
  assert.deepEqual(helpRequest(taskSession(), 'example', 'action'), { kind: 'example', target: 'action' });
  assert.deepEqual(helpRequest(taskSession(), 'keyword', 'cross-task'), { kind: 'keyword', target: 'place' });
  assert.deepEqual(helpRequest({ id: 'legacy' }, 'example', 'action'), { kind: 'example' });
  assert.deepEqual(helpRequest(null, 'instruction', 'action'), { kind: 'instruction' });
});

test('页面不再提供旧版入口，仍保留明确非教材图的文字卡和帮助选择', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['choose-party-scene', 'task-context-card', 'task-context', 'task-learner-role', 'task-partner-role', 'task-pending-goals', 'task-prerequisite-note', 'help-target-field', 'help-target']) {
    assert.ok(html.includes(`id="${id}"`), `必须提供 ${id}`);
  }
  assert.match(html, /文字情境卡（不是教材图）/u);
  assert.match(html, /教学内容与先备条件尚未审核/u);
  assert.match(html, /value="0\.75" selected/u);
});

async function appHarness(registered = courses, { surface = 'manage', settings = { provider: 'live', mode: 'dynamic', consent: true, classroomReviewed: true, classroomConsent: true, partyCourseId: 'surprise-party-oral-v1' }, capabilities = { live: true, speech: true }, initialStorage = [], failConfig = false } = {}) {
  const elements = new Map();
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.listeners = new Map();
      this.textContent = '';
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.clientHeight = 0;
      this.classList = { add() {}, toggle() {} };
    }
    get ownerDocument() { return document; }
    set innerHTML(value) { assert.fail(`不可用 innerHTML 渲染：${value}`); }
    replaceChildren(...children) { this.children = children; }
    append(...children) { this.children.push(...children); }
    prepend(...children) { this.children.unshift(...children); }
    after(...children) { this.following = children; }
    getAttribute(name) { return this[name] ?? null; }
    setAttribute() {}
    removeAttribute() {}
    addEventListener(name, listener) { this.listeners.set(name, listener); }
    focus() { this.focused = true; }
    scrollIntoView() { this.scrolled = true; }
    close() {}
    showModal() {}
    dispatch(name = 'click') { this.listeners.get(name)?.({ target: this, preventDefault() {} }); }
    click() { if (!this.disabled) this.dispatch(); }
  }
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const mode = new Element('input');
  mode.value = 'fixed';
  mode.checked = true;
  const dynamic = new Element('input');
  dynamic.value = 'dynamic';
  const modes = [mode, dynamic];
  const provider = new Element('input');
  provider.value = 'demo';
  provider.checked = true;
  const live = new Element('input');
  live.value = 'live';
  const providers = [provider, live];
  const helps = ['instruction', 'keyword', 'starter', 'example'].map(kind => {
    const button = new Element('button');
    button.dataset.help = kind;
    return button;
  });
  const document = {
    body: new Element('body'),
    hidden: false,
    getElementById: element,
    createElement: tag => new Element(tag),
    addEventListener(name, listener) { documentEvents.set(name, listener); },
    querySelector: selector => selector.includes('name="mode"') ? modes.find(input => input.checked) : selector.includes('name="provider"') ? providers.find(input => input.checked) : element(selector),
    querySelectorAll: selector => selector.includes('name="mode"') ? modes : selector.includes('name="provider"') ? providers : selector === '[data-help]' ? helps : selector === '[data-step]' ? element('course-steps').children : []
  };
  const requests = [];
  const documentEvents = new Map();
  const windowEvents = new Map();
  const timers = [];
  const state = {
    failStart: false,
    failConfig, settings: structuredClone(settings), capabilities: structuredClone(capabilities),
    session: { ...taskSession(), classroom: surface === 'practice', revision: 1, status: 'active', mode: 'fixed', provider: 'demo', courseId: 'surprise-party-oral-v1', courseKind: 'textbook', steps: ['ask-place', 'ask-action'], stepNames: { 'ask-place': '询问位置', 'ask-action': '询问动作' }, progress: { current: 0, total: 9 }, response: { text: 'Hello!' }, conversation: [] }
  };
  const storage = new Map(initialStorage);
  const fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, method: options.method, body });
    let result;
    let status = 200;
    if (url === '/api/config') {
      if (state.configGate) await state.configGate;
      result = state.failConfig ? { error: { message: '测试服务不可用' } } : structuredClone({ csrf: 'test-token', courses: registered, practiceSettings: state.settings, capabilities: state.capabilities });
      if (state.failConfig) status = 503;
    }
    else if (url === '/api/practice-settings') { state.settings = structuredClone(body); result = body; }
    else if (url === '/api/sessions' || url === '/api/practice/sessions') {
      if (state.failStart) { result = { error: { message: '开发用开始失败' } }; status = 503; }
      else {
        state.session = { ...state.session, courseId: body.courseId };
        if (body.courseId !== 'surprise-party-oral-v1') delete state.session.taskView;
        result = state.session;
      }
    } else {
      if (options.method === 'GET' && state.failRead) return { ok: false, status: 503, json: async () => ({ error: { message: '测试读取失败' } }) };
      if (url.endsWith('/stop')) state.session = { ...state.session, status: 'stopped' };
      if (options.method !== 'GET') state.session = { ...state.session, revision: state.session.revision + 1 };
      result = options.method === 'DELETE' ? null : state.session;
    }
    return { ok: status === 200, status, json: async () => result };
  };
  class Audio {
    pause() {}
    load() {}
    removeAttribute() {}
  }
  const helpers = await view();
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import .*?;\r?\n/u, ''), {
    ...helpers, document, Audio, fetch, navigator: { onLine: true },
    window: { location: { pathname: surface === 'manage' ? '/manage' : '/' }, isSecureContext: true, crypto: { randomUUID: () => 'request-test' }, addEventListener(name, listener) { windowEvents.set(name, listener); } },
    crypto: { randomUUID: () => 'request-test' },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    AbortController, URL, performance, queueMicrotask, setTimeout(callback, delay) { const id = setTimeout(callback, delay); timers.push({ callback, delay, id }); return id; }, clearTimeout, FileReader: { LOADING: 1 }
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  return { element, helps, requests, state, settle, storage, document, documentEvents, windowEvents, runExpiry() { const timer = timers.find(item => item.delay !== 45000); assert.ok(timer); clearTimeout(timer.id); timer.callback(); } };
}

test('管理页有独立标题，未确认就地提示并聚焦，不发送保存请求', async () => {
  const app = await appHarness(courses, { settings: { provider: 'live', mode: 'dynamic', consent: false }, capabilities: { live: true, speech: true } });
  assert.equal(app.element('page-title').textContent, '把练习准备好');
  app.element('save-settings').click();
  await app.settle();
  assert.equal(app.requests.some(request => request.url === '/api/practice-settings'), false);
  assert.equal(app.element('consent-error').hidden, false);
  assert.equal(app.element('live-consent').focused, true);
  app.element('live-consent').checked = true;
  app.element('live-consent').dispatch('change');
  assert.equal(app.element('consent-error').hidden, true);
  assert.equal(app.element('management-readiness').dataset.state, 'unsaved');
  app.element('save-settings').click();
  await app.settle();
  assert.equal(app.element('management-readiness').dataset.state, 'classroom');
  assert.equal(app.requests.filter(request => request.url === '/api/practice-settings').length, 1);
  app.windowEvents.get('offline')();
  assert.equal(app.element('management-readiness').dataset.state, 'offline');
  assert.equal(app.element('save-settings').disabled, true);
});

test('管理连接失败不一直显示正在确认，保留重试并禁用保存', async () => {
  const app = await appHarness(courses, { failConfig: true });
  assert.equal(app.element('management-readiness').dataset.state, 'disconnected');
  assert.equal(app.element('error-retry').hidden, false);
  assert.equal(app.element('save-settings').disabled, true);
});

test('学生入口不渲染成人发音评测，教师读取课堂记录也不能评测', async () => {
  const student = await appHarness(courses, { surface: 'practice' });
  student.element('choose-scene').click();
  await student.settle();
  assert.equal(student.element('pronunciation-panel').hidden, true);
  assert.equal(student.element('pronunciation-request').disabled, true);
  const teacher = await appHarness(courses, { initialStorage: [['speaking-management-session', 'session-1']] });
  teacher.state.session.classroom = true;
  teacher.element('restore-button').click();
  await teacher.settle();
  assert.equal(teacher.element('pronunciation-panel').hidden, true);
});

test('旧成人记录不能被学生入口当作已确认的课堂续练', async () => {
  const app = await appHarness(courses, { surface: 'practice', initialStorage: [['fruit-practice-session', 'session-1']] });
  delete app.state.session.classroom;
  app.element('restore-button').click();
  await app.settle();
  assert.equal(app.element('workspace').hidden, true);
  assert.equal(app.storage.has('fruit-practice-session'), false);
  assert.equal(app.requests.some(item => item.url.endsWith('/turns')), false);
});

test('管理恢复持久化的只读练习记录，离页不停止孩子会话', async () => {
  const app = await appHarness(courses, { initialStorage: [['speaking-management-session', 'session-1'], ['speaking-management-view-only', 'session-1']] });
  app.element('restore-button').click();
  await app.settle();
  assert.equal(app.element('debug-submit').disabled, true);
  app.windowEvents.get('pagehide')();
  await app.settle();
  assert.equal(app.requests.some(item => item.url.endsWith('/stop')), false);
});

test('儿童待确认状态始终提供继续入口，只读确认不会重复提交', async () => {
  const app = await appHarness(courses, { surface: 'practice', settings: { provider: 'live', mode: 'fixed', consent: true, classroomReviewed: true, classroomConsent: true }, capabilities: { live: true, speech: true } });
  app.element('choose-scene').click();
  await app.settle();
  app.state.failRead = true;
  app.element('sync-button').click();
  await app.settle();
  assert.equal(app.element('recover-button').hidden, false);
  const writes = app.requests.filter(item => item.method === 'POST').length;
  app.state.failRead = false;
  app.element('recover-button').click();
  await app.settle();
  assert.equal(app.element('recover-button').hidden, true);
  assert.equal(app.requests.filter(item => item.method === 'POST').length, writes);
});

test('系统恢复显示在独立区域，恢复伙伴回应后撤掉提示并重新显示对话卡', async () => {
  const app = await appHarness(courses, { surface: 'practice' });
  app.state.session.response = { text: '刚才没有识别出你说的话。请再录一次，不算答错。', speaker: 'system', recovery: { kind: 'recognition_failed' }, audioUrl: null };
  app.state.session.conversation = [{ id: '1-recovery', role: 'system', kind: 'recovery', text: app.state.session.response.text, revision: 1 }];
  app.element('choose-party-scene').click();
  await app.settle();
  assert.equal(app.element('recovery-notice').hidden, false);
  assert.match(app.element('recovery-notice').textContent, /^练习提示：/u);
  assert.equal(app.element('.response-card').hidden, true);
  assert.equal(app.element('response-chinese').children.length, 0);
  app.state.session.response = { text: "I'm at work.", recovery: undefined };
  app.element('sync-button').click();
  await app.settle();
  assert.equal(app.element('recovery-notice').hidden, true);
  assert.equal(app.element('.response-card').hidden, false);
});

test('儿童本地到期且服务器读取失败仍收尾，不保留进行中的灰色麦克风', async () => {
  const app = await appHarness(courses, { surface: 'practice', settings: { provider: 'live', mode: 'fixed', consent: true, classroomReviewed: true, classroomConsent: true }, capabilities: { live: true, speech: true } });
  app.state.session.expiresAt = Date.now() + 60000;
  app.element('choose-scene').click();
  await app.settle();
  app.state.failRead = true;
  app.runExpiry();
  await app.settle();
  assert.equal(app.element('result-panel').hidden, false);
  assert.equal(app.element('result-title').textContent, '先休息一下吧');
  assert.equal(app.element('speaking-controls').hidden, true);
  assert.equal(app.element('recover-button').hidden, false);
});

test('练习入口不经过设置页，仅提交当前课包，旧选择不再开放', async () => {
  const app = await appHarness(courses, { surface: 'practice', settings: { provider: 'live', mode: 'fixed', consent: true, classroomReviewed: true, classroomConsent: true, partyCourseId: 'surprise-party-draft' }, capabilities: { live: true, speech: true } });
  app.element('choose-party-scene').click();
  await app.settle();
  const request = app.requests.find(item => item.url === '/api/practice/sessions');
  assert.deepEqual(Object.keys(request.body), ['courseId']);
  assert.equal(request.body.courseId, 'surprise-party-oral-v1');
  assert.equal(app.element('setup').hidden, true);
});

test('儿童入口缺成年人准备或授权时有可理解提示且不创建付费会话', async () => {
  for (const settings of [{ provider: 'demo', mode: 'fixed', consent: false }, { provider: 'live', mode: 'fixed', consent: false }]) {
    const app = await appHarness(courses, { surface: 'practice', settings, capabilities: { live: true, speech: true } });
    app.element('choose-scene').click();
    await app.settle();
    assert.equal(app.requests.some(item => item.url === '/api/practice/sessions'), false);
    assert.match(app.element('error-text').textContent, /请老师/u);
  }
});

test('管理页另行保存确认后，已打开的练习页开始前重新读取设置', async () => {
  for (const [button, courseId] of [['choose-scene', 'fruit-picnic'], ['choose-party-scene', 'surprise-party-oral-v1']]) {
    const app = await appHarness(courses, { surface: 'practice', settings: { provider: 'live', mode: 'dynamic', consent: false } });
    app.state.settings.consent = true;
    app.state.settings.classroomReviewed = true;
    app.state.settings.classroomConsent = true;
    app.element(button).click();
    await app.settle();
    assert.equal(app.requests.filter(request => request.url === '/api/config').length, 2);
    assert.equal(app.requests.find(request => request.url === '/api/practice/sessions')?.body.courseId, courseId);
    assert.equal(app.element('error-box').hidden, true);
  }
});

test('准备确认在其他页面撤回后，不使用旧确认创建练习', async () => {
  const app = await appHarness(courses, { surface: 'practice' });
  app.state.settings.consent = false;
  app.element('choose-scene').click();
  await app.settle();
  assert.equal(app.requests.some(request => request.url === '/api/practice/sessions'), false);
  assert.match(app.element('error-text').textContent, /数据发送确认/u);
  assert.equal(app.element('error-retry').hidden, false);
});

test('准备状态重新读取失败时不使用旧配置发送，恢复后可以重新检查', async () => {
  const app = await appHarness(courses, { surface: 'practice' });
  app.state.failConfig = true;
  app.element('choose-party-scene').click();
  await app.settle();
  assert.equal(app.requests.some(request => request.url === '/api/practice/sessions'), false);
  assert.match(app.element('error-text').textContent, /请老师/u);
  app.state.failConfig = false;
  app.element('error-retry').click();
  await app.settle();
  app.element('choose-party-scene').click();
  await app.settle();
  assert.equal(app.requests.filter(request => request.url === '/api/practice/sessions').length, 1);
});

test('浏览器返回旧练习入口时刷新设置，但不自动创建练习或覆盖管理草稿', async () => {
  const app = await appHarness(courses, { surface: 'practice', settings: { provider: 'live', mode: 'dynamic', consent: false } });
  app.state.settings.consent = true;
  app.windowEvents.get('pageshow')({ persisted: true });
  await app.settle();
  assert.equal(app.element('live-consent').checked, true);
  assert.equal(app.requests.some(request => request.method === 'POST'), false);
  const management = await appHarness();
  management.element('live-consent').checked = false;
  management.windowEvents.get('pageshow')({ persisted: true });
  await management.settle();
  assert.equal(management.element('live-consent').checked, false);
  assert.equal(management.requests.filter(request => request.url === '/api/config').length, 1);
});

test('准备检查期间连续点击只创建一次练习', async () => {
  const app = await appHarness(courses, { surface: 'practice' });
  app.element('choose-scene').click();
  app.element('choose-scene').click();
  app.element('choose-party-scene').click();
  await app.settle();
  assert.equal(app.requests.filter(request => request.url === '/api/practice/sessions').length, 1);
  assert.equal(app.requests.find(request => request.url === '/api/practice/sessions').body.courseId, 'fruit-picnic');
});

test('准备检查尚未完成时离开页面，不在后台创建练习', async () => {
  const app = await appHarness(courses, { surface: 'practice' });
  let release;
  app.state.configGate = new Promise(resolve => { release = resolve; });
  app.element('choose-scene').click();
  app.windowEvents.get('pagehide')();
  release();
  await app.settle();
  assert.equal(app.requests.some(request => request.method === 'POST'), false);
});

test('重新开始和返回前台也重新读取设置，不自动恢复付费练习', async () => {
  const app = await appHarness(courses, { surface: 'practice' });
  app.element('choose-scene').click();
  await app.settle();
  app.element('stop-button').click();
  await app.settle();
  app.state.settings.consent = false;
  app.element('new-button').click();
  await app.settle();
  assert.equal(app.requests.filter(request => request.url === '/api/practice/sessions').length, 1);
  app.state.settings.consent = true;
  app.document.hidden = false;
  app.documentEvents.get('visibilitychange')();
  await app.settle();
  assert.equal(app.element('live-consent').checked, true);
  assert.equal(app.requests.filter(request => request.url === '/api/practice/sessions').length, 1);
});

test('页面主入口选择当前课程，失败后恢复入口但不注册旧版事件', async () => {
  const app = await appHarness();
  assert.equal(app.element('scene-count').textContent, '可用 2 个场景');
  assert.equal(app.element('choose-party-scene').disabled, false);
  assert.equal(app.element('choose-party-legacy').listeners.has('click'), false);
  app.element('choose-party-scene').click();
  app.state.failStart = true;
  app.element('start-button').click();
  assert.equal(app.element('choose-party-scene').disabled, true);
  await app.settle();
  assert.equal(app.requests.find(request => request.url === '/api/sessions').body.courseId, 'surprise-party-oral-v1');
  assert.equal(app.element('choose-party-scene').disabled, false);
  assert.equal(app.element('choose-party-legacy').listeners.has('click'), false);
});

test('页面缺当前课包时保留说明，不回退旧版；水果仍可调试', async () => {
  const app = await appHarness(courses.filter(course => course.id !== 'surprise-party-oral-v1'));
  assert.equal(app.element('choose-party-scene').disabled, true);
  assert.match(app.element('party-availability').textContent, /通话.*不可用/u);
  assert.equal(app.element('choose-party-legacy').listeners.has('click'), false);
  app.element('choose-scene').click();
  app.element('start-button').click();
  await app.settle();
  assert.equal(app.requests.find(request => request.url === '/api/sessions').body.courseId, 'fruit-picnic');
  assert.equal(app.element('task-context-card').hidden, true);
  app.helps[3].click();
  await app.settle();
  const help = app.requests.find(request => request.url.endsWith('/help'));
  assert.equal(help.body.kind, 'example');
  assert.equal(Object.hasOwn(help.body, 'target'), false);
});

test('页面使用 taskView 标题、目标数和中文说明，帮助带目标并保留同任务选择', async () => {
  const app = await appHarness();
  app.element('choose-party-scene').click();
  app.element('start-button').click();
  await app.settle();
  assert.equal(app.element('task-title').textContent, '学生发起电话询问');
  assert.equal(app.element('task-context-card').hidden, false);
  assert.equal(app.element('party-stage').hidden, true);
  assert.equal(app.element('progress-label').textContent, '0 / 9');
  assert.equal(app.element('turn-hint').textContent, app.state.session.instruction);
  app.element('help-target').value = 'action';
  app.helps[3].click();
  assert.equal(app.element('help-target').disabled, true);
  await app.settle();
  const help = app.requests.find(request => request.url.endsWith('/help'));
  assert.equal(help.body.target, 'action');
  assert.equal(app.element('help-target').value, 'action');
  assert.equal(app.element('help-target').disabled, false);
  app.element('stop-button').click();
  await app.settle();
  app.element('new-button').click();
  assert.equal(app.element('task-context-card').hidden, true);
  assert.equal(app.element('task-context').textContent, '');
  assert.equal(app.element('help-target').value, '');
});
