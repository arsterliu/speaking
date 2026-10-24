import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createEngine } from './engine.mjs';
import { loadConfig } from './providers.mjs';
import { course } from './course.mjs';
import { requireValue, fault } from './errors.mjs';
import { createPracticeSettingsStore, validatePracticeSettings, requireLivePractice, requireClassroomPractice, partyCourseIds } from './practice-settings.mjs';
import { createTextbookMaterials } from './textbook-materials.mjs';
import { createPronunciationRuntime } from './pronunciation-runtime.mjs';

const publicRoot = new URL('../public/', import.meta.url);
const staticFiles = { '/': ['index.html', 'text/html; charset=utf-8'], '/manage': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/practice-view.js': ['practice-view.js', 'text/javascript; charset=utf-8'], '/child-view.js': ['child-view.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };
staticFiles['/theme.css'] = ['theme.css', 'text/css; charset=utf-8'];
staticFiles['/chinese-view.js'] = ['chinese-view.js', 'text/javascript; charset=utf-8'];
staticFiles['/dialogue-label.js'] = ['dialogue-label.js', 'text/javascript; charset=utf-8'];
staticFiles['/language-review-view.js'] = ['language-review-view.js', 'text/javascript; charset=utf-8'];
staticFiles['/pronunciation-view.js'] = ['pronunciation-view.js', 'text/javascript; charset=utf-8'];
staticFiles['/textbook-view.js'] = ['textbook-view.js', 'text/javascript; charset=utf-8'];
staticFiles['/picturebook-view.js'] = ['picturebook-view.js', 'text/javascript; charset=utf-8'];
staticFiles['/picturebook.css'] = ['picturebook.css', 'text/css; charset=utf-8'];
for (const name of ['party-call', 'party-scene', 'fruit-scene', 'companion']) {
  const path = `assets/picturebook/${name}.png`;
  staticFiles[`/${path}`] = [path, 'image/png'];
}
for (const name of ['microphone', 'play', 'book-open', 'lightbulb', 'chat-circle', 'caret-right', 'caret-down']) {
  const path = `assets/icons/${name}.svg`;
  staticFiles[`/${path}`] = [path, 'image/svg+xml'];
}

async function bodyOf(request) {
  const maximum = 12 * 1024 * 1024;
  requireValue(Number(request.headers['content-length'] || 0) <= maximum, 'BODY_TOO_LARGE', '请求超过大小限制。', 413);
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    requireValue(length <= maximum, 'BODY_TOO_LARGE', '请求超过大小限制。', 413);
    chunks.push(chunk);
  }
  if (length === 0) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requireValue(body && typeof body === 'object' && !Array.isArray(body), 'INVALID_JSON', '请求应为 JSON 对象。');
    return body;
  } catch { throw fault('INVALID_JSON', '无法读取请求内容。'); }
}

export function createApp({ store, config = loadConfig(), engine = createEngine({ store, config }), identitySecret = randomBytes(32), practiceSettingsStore = createPracticeSettingsStore({ file: resolve('data/practice-settings.json') }), textbookMaterials = createTextbookMaterials(), pronunciationOptions = {}, resolveOwner, expectedOrigin } = {}) {
  const pronunciation = createPronunciationRuntime({ store, engine, ...pronunciationOptions });
  const csrfFor = owner => createHmac('sha256', identitySecret).update(`csrf:${owner}`).digest('hex');
  const sign = owner => createHmac('sha256', identitySecret).update(owner).digest('hex');
  function identity(request, response) {
    const value = /(?:^|;\s*)speaking_owner=([a-f0-9]{64})\.([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '');
    if (value && timingSafeEqual(Buffer.from(sign(value[1])), Buffer.from(value[2]))) return value[1];
    const owner = randomBytes(32).toString('hex');
    response.setHeader('Set-Cookie', `speaking_owner=${owner}.${sign(owner)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`);
    return owner;
  }
  function json(response, value, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  }
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    try {
      const port = server.address()?.port;
      requireValue(expectedOrigin ? request.headers.host === new URL(expectedOrigin).host : [`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host), 'INVALID_HOST', '请求地址无效。', 403);
      const origin = expectedOrigin || `http://${request.headers.host}`;
      const url = new URL(request.url, origin);
      const owner = resolveOwner ? await resolveOwner(request) : identity(request, response);
      requireValue(owner, 'LOGIN_REQUIRED', '请先登录。', 401);
      if (request.method === 'GET' && url.pathname === '/favicon.ico') { response.writeHead(204); return response.end(); }
      const write = !['GET', 'HEAD'].includes(request.method);
      if (write) {
        requireValue(request.headers.origin === origin && request.headers['x-csrf-token'] === csrfFor(owner), 'CSRF_REJECTED', '请求来源无效，请重新打开页面。', 403);
        requireValue((request.headers['content-type'] || '').startsWith('application/json') || request.method === 'DELETE', 'INVALID_CONTENT_TYPE', '需要 JSON 请求。', 415);
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        return json(response, { csrf: csrfFor(owner), practiceSettings: practiceSettingsStore.get(owner, config), capabilities: { demo: true, live: Boolean(config.textKey), speech: Boolean(config.speechKey), pronunciation: pronunciation.capabilities() }, course, courses:engine.listCourses().map(item => ({ ...item, hasTextbookMaterials: textbookMaterials.has(item.id) })), notice: resolveOwner ? '平台成人实验室；课程与评测仍需审核和验证，不能代替机构课堂授权。' : '本机课堂试用准备版。学生练习需要教师确认课程适配及录音授权；成人技术验证位于教师预演。管理页仅按本机浏览器所有者隔离，不提供教师身份认证。', models: { text: config.textModel, check: config.checkModel, asr: config.asrModel, tts: config.ttsModel } });
      }
      if (request.method === 'POST' && url.pathname === '/api/practice-settings') {
        const settings = validatePracticeSettings(await bodyOf(request));
        if (!settings.consent) pronunciation.clearOwner(owner);
        if (settings.consent) requireLivePractice(settings, config);
        return json(response, practiceSettingsStore.set(owner, settings));
      }
      if (request.method === 'POST' && url.pathname === '/api/practice/sessions') {
        const input = await bodyOf(request);
        requireValue(Object.keys(input).length === 1 && typeof input.courseId === 'string', 'INVALID_PRACTICE_INPUT', '练习入口只能提交所选课程。');
        const settings = validatePracticeSettings(practiceSettingsStore.get(owner, config));
        requireValue(settings.provider === 'live', 'PRACTICE_NOT_READY', '请大人帮忙准备真实语音练习。', 409);
        requireClassroomPractice(settings, config);
        const selected = engine.listCourses().find(item => item.id === input.courseId && item.available === true);
        requireValue(selected && (!(partyCourseIds.includes(input.courseId) || selected.sceneId === 'surprise-party') || input.courseId === settings.partyCourseId), 'INVALID_COURSE', '请选择管理端指定且可用的课程版本。');
        return json(response, await engine.createSession(owner, { courseId: input.courseId, provider: settings.provider, mode: settings.mode }, { requireSpeech: true, classroom: true }), 201);
      }
      if (request.method === 'POST' && url.pathname === '/api/sessions') return json(response, await engine.createSession(owner, await bodyOf(request)), 201);
      const materialRoute = /^\/api\/sessions\/([a-f0-9-]{36})\/materials(?:\/([a-z0-9-]{1,60}))?$/u.exec(url.pathname);
      if (request.method === 'GET' && materialRoute) {
        const [, id, pageId] = materialRoute;
        const session = engine.get(owner, id);
        const material = textbookMaterials.list(session.courseId, session.taskView?.sourceIds ?? []);
        if (!pageId) return json(response, { ...material, pages: material.pages.map(page => ({ ...page, url: `/api/sessions/${id}/materials/${page.id}` })) });
        requireValue(material.pages.some(page => page.id === pageId), 'NOT_FOUND', '这页课本不属于当前情境。', 404);
        const item = textbookMaterials.image(session.courseId, pageId);
        response.writeHead(200, { 'Content-Type': item.mimeType, 'Content-Length': item.bytes.length });
        return response.end(item.bytes);
      }
      const route = /^\/api\/sessions\/([a-f0-9-]{36})(?:\/(turns|help|skip|decision|stop|media|events|translations|language-review|language-review-audio|pronunciation|pronunciation-audio)(?:\/([a-f0-9-]{36}))?)?$/.exec(url.pathname);
      if (route) {
        const [, id, action, mediaId] = route;
        if (request.method === 'GET' && !action) return json(response, engine.get(owner, id));
        if (request.method === 'DELETE' && !action) { engine.get(owner, id); pronunciation.clear(id); return json(response, engine.remove(owner, id)); }
        if (request.method === 'GET' && action === 'media' && mediaId) {
          const item = engine.getMedia(owner, id, mediaId);
          response.writeHead(200, { 'Content-Type': item.mimeType, 'Content-Length': item.bytes.length });
          return response.end(item.bytes);
        }
        if (request.method === 'POST' && action && !mediaId) {
          const body = await bodyOf(request);
          const current = engine.get(owner, id);
          if (current.classroom === true && !['stop', 'events'].includes(action)) {
            requireClassroomPractice(practiceSettingsStore.get(owner, config), config);
            requireValue(!['pronunciation', 'pronunciation-audio'].includes(action), 'ADULT_ASSESSMENT_ONLY', '课堂录音不进入成人发音评测验证。', 403);
          }
          if (action === 'pronunciation' || action === 'pronunciation-audio') {
            engine.get(owner, id);
            response.on('close', () => { if (!response.writableEnded) pronunciation.clear(id); });
            const authorize = () => requireLivePractice(practiceSettingsStore.get(owner, config), config);
            return json(response, await pronunciation[action === 'pronunciation' ? 'assess' : 'prepareAudio'](owner, id, body, authorize));
          }
          if (action === 'stop') { engine.get(owner, id); pronunciation.clear(id); }
          else if (['turns', 'help', 'skip', 'decision', 'translations', 'language-review', 'language-review-audio'].includes(action)) {
            engine.get(owner, id);
            requireValue(!pronunciation.busy(id), 'ASSESSMENT_BUSY', '这段发音评测正在处理，请稍等或结束练习。', 409);
          }
          if (['language-review', 'language-review-audio'].includes(action)) {
            const session = engine.get(owner, id);
            const authorize = () => {
              if (session.provider !== 'live') return;
              requireLivePractice(practiceSettingsStore.get(owner, config), config);
            };
            authorize();
            return json(response, await engine[action === 'language-review' ? 'languageReview' : 'languageReviewAudio'](owner, id, body, authorize));
          }
          const method = { turns: 'submit', help: 'help', skip: 'skip', decision: 'decide', stop: 'stop', events: 'recordEvent', translations: 'translate' }[action];
          if (method) return json(response, await engine[method](owner, id, body));
        }
      }
      if (request.method === 'GET' && (Object.hasOwn(staticFiles, url.pathname) || resolveOwner && url.pathname === '/admin/lab')) {
        const [name, type] = staticFiles[url.pathname] || staticFiles['/manage'];
        const content = await readFile(fileURLToPath(new URL(name, publicRoot)));
        response.writeHead(200, { 'Content-Type': type });
        return response.end(content);
      }
      throw fault('NOT_FOUND', '没有这个页面或接口。', 404);
    } catch (error) {
      if (response.headersSent) return response.end();
      json(response, { error: { code: typeof error.code === 'string' && error.status ? error.code : 'INTERNAL_ERROR', message: error.status ? error.message : '本地服务暂时无法完成请求。' } }, error.status || 500);
    }
  });
  server.requestTimeout = 20000;
  server.on('close', () => pronunciation.close());
  server.headersTimeout = 10000;
  return server;
}
