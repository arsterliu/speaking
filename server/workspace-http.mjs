import {createCoursePackages} from './course-packages.mjs';
import {createPlatformOperations} from './platform-operations.mjs';
import {createAccountProfiles} from './account-profiles.mjs';
import {createStudentFamily} from './student-family.mjs';
import {accountProfilesHttp} from './account-profiles-http.mjs';
import {workspaceRoute,canonicalWorkspaceHref} from '../public/workspace-routes.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import { createTenantService } from './tenant-service.mjs';
import { createInvitationService } from './invitations.mjs';
import { createTeachingService, recordingNoticeVersion } from './teaching-service.mjs';
import { appOrigin, passwordIdentityIssuer } from './account-auth.mjs';
import { requireValue, fault } from './errors.mjs';
import {createLearningCatalog} from './learning-catalog.mjs';
import { createInstitutionLearning } from './institution-learning.mjs';
import { createStudentRecordings } from './student-recordings.mjs';
import { createServiceUsage } from './service-usage.mjs';
import { summarizeLearningReport } from './learning-feedback.mjs';
import { createLearningRetention } from './learning-retention.mjs';
import { databaseReadiness, requestIp } from './runtime-operations.mjs';
import { createGuardianLinks } from './guardian-links.mjs';
import { createFamilyLearning } from './family-learning.mjs';
import { createContentMaterials } from './content-materials.mjs';
import { materialsHttp } from './materials-http.mjs';
import { createAuthoringModels } from './authoring-models.mjs';
import { createCourseAuthoring } from './course-authoring.mjs';
import {createSpeechSettings} from './speech-settings.mjs';
import {createSpeechPreview} from './speech-preview.mjs';
import {speechHttp} from './speech-http.mjs';
import { authoringHttp } from './authoring-http.mjs';
import {createCourseArt} from './course-art.mjs';
import { createCoursePublication } from './course-publication.mjs';
import { publicationHttp } from './course-publication-http.mjs';
import { createCourseIssues } from './course-issues.mjs';
import { courseIssuesHttp } from './course-issues-http.mjs';
import { createAuthoringBatches } from './authoring-batches.mjs';
import { authoringBatchesHttp } from './authoring-batches-http.mjs';
import { createWorkspaceHome } from './workspace-home.mjs';

const pages = ['/login', '/join', '/workspaces', '/account', '/admin', '/org', '/teach', '/learn'];
const pageRoles = { '/org': ['org_owner', 'org_admin'], '/teach': ['teacher'], '/learn': ['student'] };
const publicFiles = { '/workspace.js': ['workspace.js', 'text/javascript; charset=utf-8'], '/workspace.css': ['workspace.css', 'text/css; charset=utf-8'] };
publicFiles['/workspace-teaching.js'] = ['workspace-teaching.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-organization.js'] = ['workspace-organization.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-platform.js'] = ['workspace-platform.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-operations.js'] = ['workspace-operations.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-operations.css'] = ['workspace-operations.css', 'text/css; charset=utf-8'];
publicFiles['/workspace-family.js'] = ['workspace-family.js', 'text/javascript; charset=utf-8'];
publicFiles['/student-recording.js'] = ['student-recording.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-learning.js'] = ['workspace-learning.js', 'text/javascript; charset=utf-8'];
publicFiles['/goal-progress-report.js'] = ['goal-progress-report.js', 'text/javascript; charset=utf-8'];
publicFiles['/practice-entry.js'] = ['practice-entry.js', 'text/javascript; charset=utf-8'];
publicFiles['/practice-entry.css'] = ['practice-entry.css', 'text/css; charset=utf-8'];
for(const name of ['lesson-review-view','learning-review','workspace-learning-history','workspace-help','practice-results','practice-errors','authoring-navigation','workspace-routes'])publicFiles[`/${name}.js`]=[`${name}.js`,'text/javascript; charset=utf-8'];
publicFiles['/workspace-preview-report.js'] = ['workspace-preview-report.js', 'text/javascript; charset=utf-8'];
publicFiles['/practice-conversation.js'] = ['practice-conversation.js', 'text/javascript; charset=utf-8'];
publicFiles['/transcript-preview.js'] = ['transcript-preview.js', 'text/javascript; charset=utf-8'];
for(const name of ['realtime-capture','realtime-worklet'])publicFiles[`/${name}.js`]=[`${name}.js`,'text/javascript; charset=utf-8'];
publicFiles['/practice-timing.js'] = ['practice-timing.js', 'text/javascript; charset=utf-8'];
publicFiles['/preview-notes.js'] = ['preview-notes.js', 'text/javascript; charset=utf-8'];
publicFiles['/dialogue-label.js'] = ['dialogue-label.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-design.js'] = ['workspace-design.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-guidance.js'] = ['workspace-guidance.js', 'text/javascript; charset=utf-8'];
publicFiles['/theme.css'] = ['theme.css', 'text/css; charset=utf-8'];
publicFiles['/learning-ui.css'] = ['learning-ui.css', 'text/css; charset=utf-8'];
publicFiles['/workspace-course-state.js'] = ['workspace-course-state.js', 'text/javascript; charset=utf-8'];
publicFiles['/course-workflow.js'] = ['course-workflow.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-course-packages.js'] = ['workspace-course-packages.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-curricula.js'] = ['workspace-curricula.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-review-actions.js'] = ['workspace-review-actions.js', 'text/javascript; charset=utf-8'];
for (const name of ['microphone','lightbulb','play']) publicFiles[`/assets/icons/${name}.svg`] = [`assets/icons/${name}.svg`, 'image/svg+xml'];
publicFiles['/assets/learning/default-partner.png'] = ['assets/learning/default-partner.png', 'image/png'];
publicFiles['/workspace-usage.js'] = ['workspace-usage.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-materials.js'] = ['workspace-materials.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-authoring-studio.js'] = ['workspace-authoring-studio.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-speech.js']=['workspace-speech.js','text/javascript; charset=utf-8'];
publicFiles['/workspace-authoring.js'] = ['workspace-authoring.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-authoring-progress.js'] = ['workspace-authoring-progress.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-course-art.js'] = ['workspace-course-art.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-art-confirmation.js'] = ['workspace-art-confirmation.js', 'text/javascript; charset=utf-8'];
publicFiles['/course-art-images.js'] = ['course-art-images.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-profiles.js']=['workspace-profiles.js','text/javascript; charset=utf-8'];
publicFiles['/workspace-token-budget.js'] = ['workspace-token-budget.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-publication.js'] = ['workspace-publication.js', 'text/javascript; charset=utf-8'];
publicFiles['/course-review-content.js'] = ['course-review-content.js', 'text/javascript; charset=utf-8'];
publicFiles['/course-structure.js'] = ['course-structure.js', 'text/javascript; charset=utf-8'];
publicFiles['/course-revision.js'] = ['course-revision.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-revision.js'] = ['workspace-revision.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-issues.js'] = ['workspace-issues.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-batches.js'] = ['workspace-batches.js', 'text/javascript; charset=utf-8'];
publicFiles['/curriculum-art-settings.js'] = ['curriculum-art-settings.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-plan-status.js'] = ['workspace-plan-status.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-plan-progress.js'] = ['workspace-plan-progress.js', 'text/javascript; charset=utf-8'];
publicFiles['/workspace-home.js'] = ['workspace-home.js', 'text/javascript; charset=utf-8'];
publicFiles['/audio-capture.js'] = ['audio-capture.js', 'text/javascript; charset=utf-8'];
publicFiles['/device-check.js'] = ['device-check.js', 'text/javascript; charset=utf-8'];
publicFiles['/device-check.css'] = ['device-check.css', 'text/css; charset=utf-8'];
publicFiles['/device-check'] = ['device-check.html', 'text/html; charset=utf-8'];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
function validId(value) { requireValue(typeof value === 'string' && uuid.test(value), 'INVALID_ID', '标识无效。'); return value; }
async function bodyOf(req, limit = 16384) {
  requireValue((req.headers['content-type'] || '').startsWith('application/json'), 'INVALID_CONTENT_TYPE', '需要 JSON 请求。', 415);
  const chunks = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; requireValue(length <= limit, 'BODY_TOO_LARGE', '请求内容过大。', 413); chunks.push(chunk); }
  try { const data = JSON.parse(Buffer.concat(chunks).toString()); requireValue(data && typeof data === 'object' && !Array.isArray(data)); return data; }
  catch { throw fault('INVALID_JSON', '请求内容无效。'); }
}
export function createWorkspaceApp({ database, auth, baseURL, secret, legacy, catalog, learning, retention, recordings, operations, materials, authoring, authoringModels, publication, art, packages, issues, batches, speechSettings, speechPreview:providedSpeechPreview, trustedProxyIps = [] } = {}) {
  appOrigin(baseURL);
  const tenants = database && createTenantService(database);
  const invites = database && createInvitationService(database);
  const teaching = database && createTeachingService(database);
  const usage = database && createServiceUsage(database);
  const workspaceHome=database&&createWorkspaceHome(database);
  catalog ??= database && createLearningCatalog(database);
  recordings ??= database && createStudentRecordings(database);
  operations ??= database && createPlatformOperations(database,{recordings});
  learning ??= database && createInstitutionLearning(database,{recordings});
  retention ??= database && createLearningRetention(database);
  materials ??= database && createContentMaterials(database);
  authoringModels ??= database && createAuthoringModels(database, { secret });
  publication ??= database && createCoursePublication(database);
  art ??= database && createCourseArt(database,{publication,models:authoringModels});
  packages ??= database&&createCoursePackages(database,{materials});
  authoring ??= database && createCourseAuthoring(database, { materials, models: authoringModels, publication });
  issues ??= database && createCourseIssues(database,{publication,materials,models:authoringModels});
  batches ??= database&&createAuthoringBatches(database,{materials,models:authoringModels,authoring});
  const speech=speechSettings??(database&&createSpeechSettings(database,{publication}));
  const speechPreview=providedSpeechPreview??(database&&createSpeechPreview(database,{settings:speech}));
  const guardians=database&&createGuardianLinks(database);
  const profiles=database&&createAccountProfiles(database),studentFamily=database&&createStudentFamily(database);
  const family=database&&createFamilyLearning(database,{days:retention.days});
  const stationCookieName = baseURL.startsWith('https:') ? '__Host-speaking_station' : 'speaking_station';
  const stationToken = req => (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${stationCookieName}=`))?.slice(stationCookieName.length + 1);
  function cookies(res, values) { res.setHeader('Set-Cookie', [...(res.getHeader('Set-Cookie') || []), ...values]); }
  function stationCookie(res, token = '', expiresAt) {
    cookies(res, [`${stationCookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? Math.max(0, Math.floor((Date.parse(expiresAt)-Date.now())/1000)) : 0}${baseURL.startsWith('https:') ? '; Secure' : ''}`]);
  }
  const configured = Boolean(database && auth);
  function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); }
  function redirect(res, location) { res.writeHead(303, { Location: location }); res.end(); }
  function sendRecording(req,res,{bytes,mimeType}) {
    const headers={'Content-Type':mimeType,'Accept-Ranges':'bytes'};
    const size=bytes.length, range=req.headers.range;
    if (!range) {
      res.writeHead(200,{...headers,'Content-Length':size});return res.end(bytes);
    }
    const match=/^bytes=(\d*)-(\d*)$/u.exec(range);
    const start=match?.[1]?Number(match[1]):match?.[2]?Math.max(0,size-Number(match[2])):NaN;
    const end=match?.[1]&&match?.[2]?Math.min(size-1,Number(match[2])):size-1;
    if (!Number.isInteger(start)||start>=size||end<start) {
      res.writeHead(416,{'Content-Range':`bytes */${size}`});return res.end();
    }
    res.writeHead(206,{...headers,'Content-Length':end-start+1,'Content-Range':`bytes ${start}-${end}/${size}`});
    return res.end(bytes.subarray(start,end+1));
  }
  function authHeaders(req) {
    const headers = new Headers();
    if (req.headers.cookie) headers.set('cookie', req.headers.cookie);
    headers.set('user-agent', (req.headers['user-agent'] || '').slice(0, 512));
    headers.set('x-real-ip', requestIp(req, trustedProxyIps));
    return headers;
  }
  const csrf = session => createHmac('sha256', secret).update(`workspace:${session.id}`).digest('hex');
  const stationCsrf = station => createHmac('sha256', secret).update(`station:${station.id}`).digest('hex');
  async function authenticated(req) {
    requireValue(configured, 'SERVICE_NOT_CONFIGURED', '账号服务尚未启用，请由部署维护人员核对配置。', 503);
    const login = await auth.session(authHeaders(req));
    requireValue(login, 'LOGIN_REQUIRED', '请先登录。', 401);
    const actor = await tenants.resolveVerifiedAccount({ issuer: passwordIdentityIssuer, subject: login.user.id });
    return { ...login, actorId: actor.id };
  }
  async function platform(login) { requireValue(await tenants.isPlatformAdmin(login.actorId), 'PLATFORM_FORBIDDEN', '需要平台管理权限。', 403); }
  async function selected(login) {
    return (await database.query('SELECT selected_tenant_id FROM speaking.workspace_sessions WHERE auth_session_id = $1', [login.session.id])).rows[0]?.selected_tenant_id ?? null;
  }
  async function switchTo(login, tenantId) {
    await tenants.getAccess(login.actorId, validId(tenantId));
    await database.query(`INSERT INTO speaking.workspace_sessions (auth_session_id, selected_tenant_id) VALUES ($1,$2)
      ON CONFLICT (auth_session_id) DO UPDATE SET selected_tenant_id = EXCLUDED.selected_tenant_id`, [login.session.id, tenantId]);
  }
  async function context(login) {
    const memberships = await tenants.listMyMemberships(login.actorId);
    let tenantId = await selected(login);
    if (!memberships.some(item => item.tenant.id === tenantId)) tenantId = null;
    return { mustChangePassword:await profiles.passwordRequired(login.actorId), username: login.user.username, isPlatformAdmin: await tenants.isPlatformAdmin(login.actorId), memberships, guardianLinks:await guardians.manageMine(login.actorId),
      selectedTenantId: tenantId, csrf: csrf(login.session) };
  }
  async function rate(req, purpose, max = 90, identity = requestIp(req, trustedProxyIps)) {
    // Atomic counters; forwarded IP is used only from an explicitly trusted proxy.
    const key = createHmac('sha256', secret).update(`${purpose}:${identity}`).digest('hex');
    const result = await database.query(`INSERT INTO speaking.portal_rate_limits (key, window_start, count) VALUES ($1,now(),1)
      ON CONFLICT (key) DO UPDATE SET count = CASE WHEN speaking.portal_rate_limits.window_start < now() - interval '1 minute' THEN 1 ELSE speaking.portal_rate_limits.count + 1 END,
      window_start = CASE WHEN speaking.portal_rate_limits.window_start < now() - interval '1 minute' THEN now() ELSE speaking.portal_rate_limits.window_start END RETURNING count`, [key]);
    requireValue(result.rows[0].count <= max, 'TOO_MANY_REQUESTS', '操作较频繁，请稍后再试。', 429);
  }
  async function authResult(res, result, message) {
    if (!result.ok) {
      await result.arrayBuffer();
      throw fault(result.status === 429 ? 'TOO_MANY_REQUESTS' : 'AUTH_FAILED', result.status === 429 ? '操作较频繁，请稍后再试。' : message, result.status === 429 ? 429 : 400);
    }
    cookies(res, result.headers.getSetCookie());
    await result.arrayBuffer(); // Never return the provider's session token or internal email.
    return json(res, { ok: true });
  }
  async function learningRoute(req,res,principal,suffix) {
    const route=/^(tasks|sessions)(?:\/([^/]+))?(?:\/(submit|realtime|help|skip|decide|stop|access|media|images)(?:\/([^/]+))?)?$/u.exec(suffix);
    requireValue(route,'NOT_FOUND','页面不存在。',404);
    const [,resource,id,operation,mediaId]=route;if(id)validId(id);if(mediaId)validId(mediaId);
    const controller=new AbortController();res.once('close',()=>{if(!res.writableEnded)controller.abort();});
    if(operation==='images'&&id&&mediaId&&req.method==='GET'){
      await learning.authorizeArt(principal,resource,id,mediaId);const value=await art.readStoredAsset(mediaId);
      res.writeHead(200,{'Content-Type':value.mimeType,'Content-Length':value.bytes.length,'Cache-Control':'no-store'});return res.end(value.bytes);
    }
    if(resource==='tasks'&&!id&&req.method==='GET')return json(res,await learning.list(principal));
    if(resource==='sessions'&&!id&&req.method==='POST')return json(res,await learning.start(principal,await bodyOf(req),controller.signal),201);
    if(resource==='sessions'&&id) {
      if(!operation&&req.method==='GET'){
        const feedbackAttempt=req.headers['x-feedback-attempt'];
        if(req.headers.prefer!=='wait=2'||!uuid.test(feedbackAttempt))return json(res,await learning.get(principal,id));
        let applied=false;
        try{
          const result=await learning.get(principal,id,{feedbackAttempt,signal:controller.signal,onWait:()=>{applied=true;}});
          if(controller.signal.aborted)return;
          if(applied)res.setHeader('Preference-Applied','wait=2');
          return json(res,result);
        }catch(error){if(!controller.signal.aborted)throw error;}
        return;
      }
      if(operation==='access'&&req.method==='GET'){
        const wait=req.headers.prefer==='wait=1';
        try{
          const result=await learning.access(principal,id,{wait,signal:controller.signal});
          if(!controller.signal.aborted)return json(res,result);
        } catch(error){if(!controller.signal.aborted)throw error;}
        return;
      }
      if(operation==='media'&&mediaId&&req.method==='GET') {const audio=await learning.media(principal,id,mediaId);res.writeHead(200,{'Content-Type':audio.mimeType});return res.end(audio.bytes);}
      if(operation==='stop'&&req.method==='POST')return json(res,await learning.stop(principal,id));
      if(operation==='realtime'&&!mediaId&&req.method==='POST'){
        const input=await bodyOf(req,48*1024);
        const value=await learning.realtime(principal,id,input,controller.signal);
        if(!controller.signal.aborted)return json(res,value);
        return;
      }
      if(operation==='submit'&&req.method==='POST'){
        // DevTools / PerformanceResourceTiming only. No user or course identifiers.
        const metrics=[];
        const measure=async(name,work)=>{
          const start=performance.now();
          try{return await work();}
          finally{metrics.push(`${name};dur=${(performance.now()-start).toFixed(1)}`);}
        };
        const result=await measure('submit',async()=>{
          const input=await measure('receive',()=>bodyOf(req,12*1024*1024));
          return learning.action(principal,id,operation,input,controller.signal,measure);
        });
        res.setHeader('Server-Timing',metrics.join(', '));
        return json(res,result);
      }
      if(['help','skip','decide'].includes(operation)&&req.method==='POST')return json(res,await learning.action(principal,id,operation,await bodyOf(req,operation==='help'?12*1024*1024:16384),controller.signal));
    }
    throw fault('NOT_FOUND','操作不存在。',404);
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (baseURL.startsWith('https:')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Permissions-Policy', 'microphone=(), camera=(), geolocation=()');
    const requestURL = new URL(req.url, baseURL),path=requestURL.pathname;
    const pageRoute=workspaceRoute(requestURL),pagePath=pageRoute?.deep?pageRoute.area:path;
    const authoringPage=['/admin','/org','/teach'].includes(pagePath)&&
      ((pageRoute?.query??requestURL.searchParams).get('view')==='authoring'||pagePath==='/admin'&&(pageRoute?.query??requestURL.searchParams).get('view')==='courses');
    // Student-experience simulation records in the authoring document. Keep
    // microphone access same-origin and keep other management pages denied.
    if(['/learn','/device-check'].includes(path)||authoringPage)res.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=()');
    if(path==='/device-check')res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src blob:; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      requireValue(req.headers.host === new URL(baseURL).host, 'INVALID_HOST', '请求地址无效。', 403);
      if (req.method === 'GET' && path === '/health/live') return json(res, { live: true });
      if (req.method === 'GET' && path === '/health/ready') {
        const ready = configured && await databaseReadiness(database);
        return json(res, { ready }, ready ? 200 : 503);
      }
      if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && publicFiles[path]) {
        const [file, type] = publicFiles[path]; res.writeHead(200, { 'Content-Type': type }); return res.end(await readFile(new URL(`../public/${file}`, import.meta.url)));
      }
      if (req.method === 'GET' && ['/login', '/join', '/family-join'].includes(path)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(await readFile(new URL('../public/workspace.html', import.meta.url)));
      }
      if (path === '/api/account/status' && req.method === 'GET') return json(res, { configured });
      const write = !['GET', 'HEAD'].includes(req.method);
      if (write) requireValue(req.headers.origin === baseURL, 'CSRF_REJECTED', '请求来源无效，请重新打开页面。', 403);
      requireValue(configured, 'SERVICE_NOT_CONFIGURED', '账号服务尚未启用，请由部署维护人员核对配置。', 503);
      if(path==='/station'||path.startsWith('/api/station/')||/^\/api\/teach\/[^/]+\/classes\/[^/]+\/station$/u.test(path))throw fault('NOT_FOUND','共享设备入口已移除，请使用学生账号登录。',404);
      if (req.method === 'POST' && path === '/api/account/login') {
        await rate(req, 'login'); const input = await bodyOf(req);
        const username = await profiles.resolveLogin(input.username);
        await rate(req, 'login-account', 8, username);
        const result = await auth.dispatch('/sign-in/username', { username, password: input.password, rememberMe: false }, authHeaders(req));
        if (result.ok) { await teaching.endStation(stationToken(req)); stationCookie(res); }
        return await authResult(res, result, '账号或密码不正确。');
      }
      if (req.method === 'POST' && ['/api/invitations/preview', '/api/invitations/register'].includes(path)) {
        await rate(req, 'invitation'); const input = await bodyOf(req); const preview = await invites.preview(input.token);
        if (path.endsWith('/preview')) return json(res, preview);
        requireValue(!preview.existingAccount, 'ACCOUNT_EXISTS', '此账号已存在，请使用原账号密码登录。', 409);
        return await authResult(res, await auth.register({ username: preview.username, password: input.password, name: preview.displayName }, authHeaders(req)), '账号创建失败，请检查密码长度（12—128 位）或使用已有账号登录。');
      }
      if(req.method==='POST'&&['/api/guardian-invitations/target','/api/guardian-invitations/register'].includes(path)) {
        await rate(req,'guardian-invitation',30);const input=await bodyOf(req),target=await guardians.registrationTarget(input.token);
        const existingAccount=(await database.query('SELECT id FROM speaking.auth_users WHERE username=$1',[target.username])).rows.length>0;
        if(path.endsWith('/target'))return json(res,{...target,existingAccount});
        requireValue(!existingAccount,'ACCOUNT_EXISTS','此账号已存在，请使用原账号密码登录。',409);
        return await authResult(res,await auth.register({username:target.username,password:input.password,name:target.username},authHeaders(req)),'账号创建失败，请检查密码长度（12—128 位）或使用已有账号登录。');
      }
      if(req.method==='POST'&&['/api/family-requests/check','/api/family-requests/register'].includes(path)){
        await rate(req,'family-registration',12);const input=await bodyOf(req);
        if(path.endsWith('/check')){
          const session=await auth.session(authHeaders(req));
          return json(res,await studentFamily.validate(input.token,session?.user.id));
        }
        await studentFamily.validate(input.token);
        return await authResult(res,await auth.register({username:input.username,password:input.password,name:input.name},authHeaders(req)),'账号创建失败，请检查账号、密码或使用已有账号登录。');
      }
      // A disabled business account must still be able to revoke its login.
      if (path === '/api/account/logout' && req.method === 'POST') {
        const login = await auth.session(authHeaders(req));
        requireValue(login, 'LOGIN_REQUIRED', '请先登录。', 401);
        requireValue(req.headers['x-csrf-token'] === csrf(login.session), 'CSRF_REJECTED', '页面已过期，请刷新后重试。', 403);
        return await authResult(res, await auth.dispatch('/sign-out', {}, authHeaders(req)), '退出失败，请重试。');
      }
      const login = await authenticated(req);
      if(await profiles.passwordRequired(login.actorId)&&!['/api/account/password','/api/workspace/context','/account'].includes(path)){
        if(!path.startsWith('/api/'))return redirect(res,'/account');
        throw fault('PASSWORD_CHANGE_REQUIRED','请先修改初始密码。',403);
      }
      if (path === '/' || path === '/index.html') return redirect(res, '/workspaces');
      if (path === '/manage') { await platform(login); return redirect(res, '/admin/lab'); }
      if (req.method === 'GET' && pages.includes(pagePath)) {
        if (pagePath === '/admin') await platform(login);
        const familyPage=path==='/learn'&&new URL(req.url,baseURL).searchParams.get('view')==='children';
        if (pageRoles[pagePath]&&!familyPage) {
          const tenantId = await selected(login); if (!tenantId) return redirect(res, '/workspaces');
          const access = await tenants.getAccess(login.actorId, tenantId);
          requireValue(pageRoles[pagePath].some(role => access.membership.roles.includes(role)), 'WORKSPACE_FORBIDDEN', '当前身份不能访问此工作台。', 403);
        }
        const canonical=canonicalWorkspaceHref(path+requestURL.search);
        requireValue(pageRoute?.deep||canonical===path+requestURL.search,'NOT_FOUND','页面不存在，请从工作台进入。',404);
        if(canonical!==path+requestURL.search)return redirect(res,canonical);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(await readFile(new URL('../public/workspace.html', import.meta.url)));
      }
      // Old endpoints and assets are delegated only after a fresh platform-role check.
      if (legacy && (path === '/admin/lab' || !path.startsWith('/api/') && !pages.includes(path)
        || /^\/api\/(?:config|practice-settings|practice\/|sessions(?:\/|$))/u.test(path))) {
        await platform(login);
        requireValue(!path.startsWith('/api/practice/'), 'LAB_ONLY', '实验入口不开放课堂练习。', 403);
        return legacy(req, res, login);
      }
      if (write) requireValue(req.headers['x-csrf-token'] === csrf(login.session), 'CSRF_REJECTED', '页面已过期，请刷新后重试。', 403);
      if(/^\/api\/learn\/[^/]+\/voice-notice$/u.test(path)&&req.method==='GET'){
        const tenant=validId(path.split('/')[3]);requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新。',409);await teaching.myLearning(login.actorId,tenant);return json(res,family.notice());
      }
      if(await accountProfilesHttp({req,res,path,login,profiles,family:studentFamily,selected,json,bodyOf,rate}))return;
      if (await materialsHttp({ req,res,path,baseURL,login,service:materials,tenants,selected,json,bodyOf,rate })) return;
      if(await speechHttp({req,res,path,baseURL,login,settings:speech,preview:speechPreview,tenants,selected,json,bodyOf,rate}))return;
      if (await publicationHttp({ req,res,path,login,service:publication,art,tenants,selected,json,bodyOf,rate })) return;
      if (await courseIssuesHttp({req,res,path,login,service:issues,tenants,selected,json,bodyOf,rate})) return;
      if (await authoringBatchesHttp({req,res,path,login,service:batches,tenants,selected,json,bodyOf,rate}))return;
      if (await authoringHttp({ req,res,path,login,service:authoring,art,packages,models:authoringModels,tenants,selected,json,bodyOf,rate })) return;
      if(req.method==='POST'&&['/api/guardian-invitations/preview','/api/guardian-invitations/accept'].includes(path)) {
        await rate(req,'guardian-accept',30);const input=await bodyOf(req);
        return json(res,path.endsWith('/preview')?await guardians.preview(login.actorId,input.token):await guardians.accept(login.actorId,input.token,{confirmed:input.confirmed}));
      }
      const guardianManage=/^\/api\/org\/([^/]+)\/students\/([^/]+)\/guardians(?:\/([^/]+))?$/u.exec(path);
      if(guardianManage) {
        const [,tenant,student,link]=guardianManage;validId(tenant);validId(student);if(link)validId(link);
        requireValue(await selected(login)===tenant&&req.headers['x-tenant-id']===tenant,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新页面。',409);
        if(!link&&req.method==='GET')return json(res,await guardians.listStudent(login.actorId,tenant,student));
        if(!link&&req.method==='POST') {await rate(req,'guardian-create',30,login.actorId);const input=await bodyOf(req);return json(res,await guardians.createInvitation(login.actorId,tenant,{...input,studentId:student}),201);}
        if(link&&req.method==='DELETE') {
          const rows=await guardians.listStudent(login.actorId,tenant,student);
          requireValue(rows.some(row=>row.id===link),'GUARDIAN_LINK_UNAVAILABLE','关联不存在或无权操作。',404);
          return json(res,await guardians.revoke(login.actorId,tenant,link));
        }
      }
      if(path==='/api/family/links'&&req.method==='GET')return json(res,await guardians.manageMine(login.actorId));
      if(path==='/api/recordings/policy'&&req.method==='GET')return json(res,{...await recordings.policy(),voiceNotice:family.notice()});
      const recordingRoute=/^\/api\/recordings\/([^/]+)\/(self|teach|family)(?:\/([^/]+))?(?:\/([^/]+))?$/u.exec(path);
      if(recordingRoute&&req.method==='GET') {
        const [,tenant,area,first,second]=recordingRoute;
        validId(tenant);validId(first);
        if(area==='family'&&!second)return json(res,await recordings.familyList(login.actorId,tenant,first));
        requireValue(area==='family'||!second,'NOT_FOUND','页面不存在。',404);
        const audio=await recordings.read(tenant,login.actorId,area==='family'?validId(second):first,
          {teacher:area==='teach',guardianLink:area==='family'?first:undefined});
        return sendRecording(req,res,audio);
      }
      const familyRoute=/^\/api\/family\/([^/]+)\/links\/([^/]+)(?:\/(summary|authorization|handoff))?$/u.exec(path);
      if(familyRoute) {
        const [,tenant,link,operation]=familyRoute;validId(tenant);validId(link);
        if(write)await rate(req,'family-write',30,login.actorId);
        if(!operation&&req.method==='DELETE')return json(res,await guardians.revokeMine(login.actorId,tenant,link));
        if(operation==='summary'&&req.method==='GET')return json(res,await family.summary(login.actorId,tenant,link));
        if(operation==='authorization') {
          if(req.method==='GET')return json(res,await family.authorization(login.actorId,tenant,link));
          if(req.method==='POST')return json(res,await family.grant(login.actorId,tenant,link,await bodyOf(req)),201);
          if(req.method==='DELETE')return json(res,await family.revoke(login.actorId,tenant,link));
        }
        if(operation==='handoff'&&req.method==='POST') {
          const input=await bodyOf(req);requireValue(input.confirmed===true&&Object.keys(input).length===1,'HANDOFF_CONFIRMATION_REQUIRED','请确认退出当前账号并交给学生本人登录。');
          await family.handoff(login.actorId,tenant,link);
          const result=await auth.dispatch('/sign-out',{},authHeaders(req));
          if(result.ok){await teaching.endStation(stationToken(req));stationCookie(res);}
          return await authResult(res,result,'退出未完成，请重试，暂时不要交接设备。');
        }
      }
      const institutionRoute=/^\/api\/learning\/([^/]+)\/(.+)$/u.exec(path);
      if(institutionRoute) {
        const tenantId=validId(institutionRoute[1]);
        requireValue(await selected(login)===tenantId && req.headers['x-tenant-id']===tenantId,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新页面。',409);
        return await learningRoute(req,res,{actorId:login.actorId,sessionId:login.session.id,tenantId},institutionRoute[2]);
      }
      if (path === '/api/workspace/context' && req.method === 'GET') return json(res, await context(login));
      if(path==='/api/workspace/home'&&req.method==='GET'){
        const area=new URL(req.url,baseURL).searchParams.get('area')??'platform',tenantId=area==='platform'?null:await selected(login);
        if(area!=='platform')requireValue(tenantId&&req.headers['x-tenant-id']===tenantId,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新页面。',409);
        return json(res,await workspaceHome.read(login.actorId,{area,tenantId}));
      }
      if (path === '/api/account/password' && req.method === 'POST') {
        await rate(req, 'password', 5); const input = await bodyOf(req);
        const result=await auth.dispatch('/change-password', { currentPassword: input.currentPassword, newPassword: input.newPassword, revokeOtherSessions: true }, authHeaders(req));if(result.ok)await profiles.passwordChanged(login.actorId);return await authResult(res,result,'原密码不正确或新密码不符合要求。');
      }
      if (path === '/api/workspace/switch' && req.method === 'POST') { const input = await bodyOf(req); await switchTo(login, input.tenantId); return json(res, await context(login)); }
      if (path === '/api/invitations/accept' && req.method === 'POST') {
        const input = await bodyOf(req); const result = await invites.accept(login.actorId, login.user.id, input.token); await switchTo(login, result.tenantId); return json(res, result);
      }
      const retentionRoute = /^\/api\/org\/([^/]+)\/students\/([^/]+)\/learning-records$/u.exec(path);
      if (retentionRoute) {
        const [, tenantId, studentId] = retentionRoute; validId(tenantId); validId(studentId);
        requireValue(await selected(login) === tenantId && req.headers['x-tenant-id'] === tenantId,
          'TENANT_SELECTION_CHANGED', '当前机构已切换，请刷新页面。', 409);
        if (req.method === 'GET') return json(res, await retention.preview(login.actorId, tenantId, studentId));
        if (req.method === 'DELETE') return json(res, await retention.deleteStudent(login.actorId, tenantId, studentId, await bodyOf(req)));
      }
      if (path.startsWith('/api/platform/')) {
        await platform(login);
        if(path==='/api/platform/operations'&&req.method==='GET')return json(res,await operations.read());
        if(path==='/api/platform/recordings'&&req.method==='GET')return json(res,await recordings.policy());
        if(path==='/api/platform/recordings'&&req.method==='PUT')return json(res,await recordings.setPolicy(await bodyOf(req,2048)));
        const usageRoute=/^\/api\/platform\/tenants\/([^/]+)\/(usage|periods)(?:\/([^/]+))?$/u.exec(path);
        if(usageRoute) {
          const [,tenant,kind,id]=usageRoute;validId(tenant);if(id)validId(id);
          if(kind==='usage'&&!id&&req.method==='GET'){
            const query=new URL(req.url,baseURL).searchParams;
            return json(res,await usage.read(login.actorId,tenant,{scope:query.get('scope')??'all',before:query.get('before')}));
          }
          if(kind==='periods'&&!id&&req.method==='PUT')return json(res,await usage.savePeriod(login.actorId,tenant,await bodyOf(req)));
          if(kind==='usage'&&id&&req.method==='PATCH')return json(res,await usage.reconcile(login.actorId,tenant,id,await bodyOf(req)));
        }
        if(path==='/api/platform/courses/versions'&&req.method==='GET')return json(res,await catalog.versions(login.actorId));
        const courseGrant=/^\/api\/platform\/tenants\/([^/]+)\/courses$/u.exec(path);
        if(courseGrant&&req.method==='GET')return json(res,await catalog.grants(login.actorId,validId(courseGrant[1])));
        if(courseGrant&&req.method==='PUT')return json(res,await catalog.grant(login.actorId,validId(courseGrant[1]),await bodyOf(req)));
        if (path === '/api/platform/tenants' && req.method === 'GET') return json(res, await tenants.listTenants(login.actorId));
        if (path === '/api/platform/invitations' && req.method === 'GET') return json(res, await invites.list(login.actorId));
        if (path === '/api/platform/invitations' && req.method === 'POST') throw fault('DIRECT_PROVISIONING_REQUIRED','请直接添加机构与负责人账号。',410);
        const stateRoute = /^\/api\/platform\/tenants\/([^/]+)$/u.exec(path);
        if (stateRoute && req.method === 'PATCH') return json(res, await tenants.setTenantState(login.actorId, validId(stateRoute[1]), await bodyOf(req)));
        const revokeRoute = /^\/api\/platform\/invitations\/([^/]+)$/u.exec(path);
        if (revokeRoute && req.method === 'DELETE') return json(res, await invites.revoke(login.actorId, validId(revokeRoute[1])));
      }
      const curriculumRoute=/^\/api\/(org|teach)\/([^/]+)\/(courses|assignments)(?:\/([^/]+))?(?:\/(results|report|goals))?$/u.exec(path);
      if(curriculumRoute) {
        const [,area,tenantId,resource,itemId,operation]=curriculumRoute;validId(tenantId);if(itemId)validId(itemId);
        requireValue(await selected(login)===tenantId && req.headers['x-tenant-id']===tenantId,'TENANT_SELECTION_CHANGED','当前机构已切换，请刷新页面。',409);
        const access=await tenants.getAccess(login.actorId,tenantId);
        const scope=area==='org'?'manage':'teach';
        requireValue((area==='org'?['org_owner','org_admin']:['teacher']).some(r=>access.membership.roles.includes(r)),'WORKSPACE_FORBIDDEN','当前身份不能访问此工作台。',403);
        if(resource==='courses'&&!itemId&&req.method==='GET')return json(res,await catalog.available(login.actorId,tenantId));
        if(resource==='assignments') {
          if(!itemId&&req.method==='GET')return json(res,await catalog.tasks(login.actorId,tenantId,validId(new URL(req.url,baseURL).searchParams.get('classId')),scope));
          if(!itemId&&req.method==='POST') {
            const input=await bodyOf(req);
            requireValue(!input.retainRecordings||recordings.enabled,'RECORDING_STORAGE_UNAVAILABLE','作业录音留存尚未配置。',503);
            return json(res,await catalog.assign(login.actorId,tenantId,input,scope),201);
          }
          if(itemId&&operation==='goals'&&req.method==='POST')return json(res,await catalog.assignGoals(login.actorId,tenantId,itemId,await bodyOf(req),scope),201);
          if(itemId&&operation==='results'&&req.method==='GET')return json(res,await catalog.results(login.actorId,tenantId,itemId,scope));
          if(itemId&&operation==='report'&&req.method==='GET')return json(res,summarizeLearningReport(await catalog.results(login.actorId,tenantId,itemId,scope)));
          if(itemId&&!operation&&req.method==='DELETE')return json(res,await catalog.withdraw(login.actorId,tenantId,itemId,scope));
          if(itemId&&!operation&&req.method==='PATCH')return json(res,await catalog.extend(login.actorId,tenantId,itemId,await bodyOf(req),scope));
        }
      }
      const teachingRoute = /^\/api\/(org|teach|learn)\/([^/]+)\/(classes|students|learning)(?:\/([^/]+))?(?:\/(teachers|students|authorization|station))?$/u.exec(path);
      if (teachingRoute) {
        const [, area, tenantId, resource, itemId, operation] = teachingRoute; validId(tenantId); if (itemId) validId(itemId);
        requireValue(await selected(login) === tenantId && req.headers['x-tenant-id'] === tenantId, 'TENANT_SELECTION_CHANGED', '当前机构已切换，请刷新页面后再操作。', 409);
        const actor = login.actorId;
        if (area === 'learn' && resource === 'learning' && !itemId && req.method === 'GET') return json(res, await teaching.myLearning(actor, tenantId));
        if (area === 'learn' && resource === 'students' && operation === 'authorization' && req.method === 'DELETE') {
          const self = await teaching.myLearning(actor, tenantId);
          requireValue(itemId === self.student.id, 'STUDENT_NOT_FOUND', '只能管理本人的录音授权。', 404);
          return json(res, await teaching.revokeAuthorization(actor, tenantId, itemId, 'learner_request'));
        }
        if (area === 'org' || area === 'teach') {
          const scope = area === 'org' ? 'manage' : 'teach';
          if (resource === 'classes' && !operation && req.method === 'GET') return json(res, itemId ? await teaching.getClass(actor, tenantId, itemId, scope) : await teaching.listClasses(actor, tenantId, scope));
          if (area === 'org' && resource === 'classes') {
            if (!itemId && req.method === 'POST') return json(res, await teaching.createClass(actor, tenantId, await bodyOf(req)), 201);
            if (itemId && !operation && req.method === 'PATCH') return json(res, await teaching.updateClass(actor, tenantId, itemId, await bodyOf(req)));
            if (itemId && ['teachers','students'].includes(operation) && req.method === 'PUT') return json(res, await teaching.setRelationship(actor, tenantId, itemId, operation, await bodyOf(req)));
          }
          if (area === 'org' && resource === 'students') {
            if (!itemId && req.method === 'GET') return json(res, { students: await teaching.listStudents(actor, tenantId), noticeVersion: recordingNoticeVersion });
            if (itemId && !operation && req.method === 'PATCH') return json(res, await teaching.saveProfile(actor, tenantId, itemId, await bodyOf(req)));
            if (itemId && operation === 'authorization' && req.method === 'POST') throw fault('STUDENT_CONFIRMATION_REQUIRED','语音用途确认请在学生端完成。',410);
          }
          if (resource === 'students' && itemId && operation === 'authorization' && req.method === 'DELETE') return json(res, await teaching.revokeAuthorization(actor, tenantId, itemId, (await bodyOf(req)).reason));

        }
      }
      const orgRoute = /^\/api\/org\/([^/]+)\/(members|invitations|ownership|audit|classroom-balance)(?:\/([^/]+))?$/u.exec(path);
      if (orgRoute) {
        const [, tenantId, resource, itemId] = orgRoute; validId(tenantId); if (itemId) validId(itemId);
        requireValue(await selected(login) === tenantId && req.headers['x-tenant-id'] === tenantId, 'TENANT_SELECTION_CHANGED', '当前机构已切换，请刷新页面后再操作。', 409);
        if (resource === 'classroom-balance' && req.method === 'GET' && !itemId) return json(res, await usage.classroomBalance(login.actorId, tenantId));
        if (resource === 'members' && req.method === 'GET' && !itemId) return json(res, await tenants.listMembers(login.actorId, tenantId));
        if (resource === 'audit' && req.method === 'GET' && !itemId) return json(res, await tenants.listAudit(login.actorId, tenantId));
        if (resource === 'invitations' && req.method === 'GET' && !itemId) return json(res, await invites.list(login.actorId, tenantId));
        if (resource === 'invitations' && req.method === 'POST' && !itemId) return json(res, await invites.createMember(login.actorId, tenantId, await bodyOf(req)), 201);
        if (resource === 'invitations' && req.method === 'DELETE' && itemId) return json(res, await invites.revoke(login.actorId, itemId, tenantId));
        if (resource === 'members' && req.method === 'PATCH' && itemId) {
          const input = await bodyOf(req);
          requireValue(Object.keys(input).length === 1, 'INVALID_INPUT', '每次只能调整一项成员设置。');
          if (Object.hasOwn(input, 'roles')) return json(res, await tenants.setMemberRoles(login.actorId, tenantId, itemId, input.roles));
          if (Object.hasOwn(input, 'status')) return json(res, await tenants.setMemberStatus(login.actorId, tenantId, itemId, input.status));
        }
        if (resource === 'ownership' && req.method === 'POST' && !itemId) return json(res, await tenants.transferOwnership(login.actorId, tenantId, validId((await bodyOf(req)).membershipId)));
      }
      throw fault('NOT_FOUND', '没有这个页面或接口。', 404);
    } catch (error) {
      if((error.status||500)>=500)operations?.record('request');
      if (res.headersSent) return res.end();
      if (req.method === 'GET' && !path.startsWith('/api/') && ['LOGIN_REQUIRED', 'SERVICE_NOT_CONFIGURED'].includes(error.code)) return redirect(res, '/login');
      if (req.method === 'GET' && !path.startsWith('/api/')) {
        const message = (error.status ? error.message : '服务暂时不可用，请稍后重试。').replace(/[&<>"]/gu, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[value]);
        const title=path==='/station'?'请把设备交还老师':error.status===403?'当前身份无法打开这里':error.status===404?'没有找到这项内容':'页面暂时没有打开';
        res.writeHead(error.status || 500, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · 开口小伙伴</title><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/theme.css"></head><body><main id="main" class="main"><section class="state-panel"><p class="eyebrow">开口小伙伴</p><h1>${title}</h1><p class="hint">${message}</p><div class="actions"><a class="button-link" href="${path==='/station'?'/login':'/workspaces'}">${path==='/station'?'老师重新登录':'选择可用工作台'}</a><a href="/login">返回登录</a></div></section></main></body></html>`);
      }
      json(res, { error: { code: error.status ? error.code : 'INTERNAL_ERROR', message: error.status ? error.message : '服务暂时不可用，请稍后重试。' } }, error.status || 500);
    }
  });
  server.requestTimeout = 20000; server.headersTimeout = 10000;
  server.on('close', () => { server.batchesClosed=batches?.close();server.materialsClosed = materials?.close(); server.authoringClosed = Promise.allSettled([authoring?.close(),authoringModels?.close(),art?.close()]); });
  server.on('close',()=>{server.speechClosed=speechPreview?.close();});
  return server;
}
