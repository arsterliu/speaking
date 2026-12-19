import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createApp } from './http.mjs';
import {courseBucket,createCourseResources} from './course-resources.mjs';
import {createFixedSpeechCache} from './fixed-speech-cache.mjs';
import { createStore } from './store.mjs';
import { createEngine } from './engine.mjs';
import { loadFixedMedia } from './fixed-media.mjs';
import { createCourses } from './courses.mjs';
import { summarizeCosts } from './costs.mjs';
import { createPostgresDatabase } from './database.mjs';
import { createAccountAuth } from './account-auth.mjs';
import { createWorkspaceApp } from './workspace-http.mjs';
import {createCoursePublication} from './course-publication.mjs';
import {createPublicationSpeech} from './publication-speech.mjs';
import { createHmac } from 'node:crypto';
import {createLearningCatalog} from './learning-catalog.mjs';
import { createInstitutionLearning } from './institution-learning.mjs';
import { createStudentRecordings } from './student-recordings.mjs';
import { createLearningRetention } from './learning-retention.mjs';
import { runtimeConfig, databaseReadiness } from './runtime-operations.mjs';
import { createPlatformOperations } from './platform-operations.mjs';

let runtime;
try { runtime = runtimeConfig(); }
catch (error) { process.stderr.write(`${error.status ? error.message : '运行配置无效。'}\n`); process.exit(1); }
const directory = resolve('data');
mkdirSync(directory, { recursive: true });
const secretPath = resolve(directory, 'identity.key');
if (!existsSync(secretPath)) writeFileSync(secretPath, randomBytes(32), { mode: 0o600 });
const store = createStore({ file: resolve(directory, 'sessions.json') });
const fixedMedia = loadFixedMedia(resolve(directory, 'fixed-audio'));
const courses=createCourses();
const courseMedia=new Map();
for(const curriculum of courses.all()) {
  if(curriculum.course.kind !== 'textbook') continue;
  let imported=null;
  let production=null;
  try {
    const usage=JSON.parse(readFileSync(resolve(directory,'imports/surprise-2026-10-03/usage.json'),'utf8'));
    imported={scope:'text-organize-only',estimatedCny:usage.estimatedCny ?? null,actualBilledCny:null};
  } catch {}
  try {
    const reports=JSON.parse(readFileSync(resolve(directory,`fixed-audio-${curriculum.course.id}`,'production.json'),'utf8')).reports;
    production=summarizeCosts(reports.flatMap(report=>report.usage),{scope:'fixed-audio-production'});
  } catch {}
  curriculum.course.oneTimeCosts={imported,fixedAudio:production};
  try {courseMedia.set(curriculum.course.id,loadFixedMedia(resolve(directory,`fixed-audio-${curriculum.course.id}`),{curriculum:curriculum.course}));}
  catch {process.stderr.write('教材固定语音缺失或版本不符，可以文字调试；不会使用水果音频替代。\n');}
}
const engine = createEngine({ store, fixedMedia, courses, courseMedia });
const { port, baseURL } = runtime;
const authSecret = process.env.SPEAKING_AUTH_SECRET;
let database, auth;
if (process.env.SPEAKING_DATABASE_URL && authSecret) {
  database = createPostgresDatabase({ connectionString: process.env.SPEAKING_DATABASE_URL });
  try {
    if (!await databaseReadiness(database)) throw new Error('migrations required');
    auth = createAccountAuth({ pool: database.pool, baseURL, secret: authSecret });
  } catch {
    await database.close(); database = undefined;
    process.stderr.write('账号服务未能启用：请核对数据库、迁移和认证配置。旧接口保持关闭。\n');
    if (runtime.production || runtime.classroomEnabled) process.exit(1);
  }
}
if(database){
  try {
    const bucket=await courseBucket();
    if(bucket){
      database.resources=createCourseResources(database,bucket);
      // A valid but empty replacement bucket must not silently shadow an existing course library.
      if(process.env.SPEAKING_STORAGE_PROVIDER==='cos'){
        const sample=(await database.query("SELECT * FROM speaking.course_resources WHERE state='ready' ORDER BY byte_length LIMIT 1")).rows[0];
        if(sample)await database.resources.fetch(sample);
      }
    }else if((await database.query("SELECT 1 FROM speaking.course_resources WHERE state='ready' LIMIT 1")).rows.length)
      throw Error('missing course storage');
  } catch {
    await database.close();
    process.stderr.write('课程资源存储不可用，请核对私有桶、凭据、内网解析及已有资源。\n');
    process.exit(1);
  }
}
const speechCache=createFixedSpeechCache({archive:database?.resources?.speech});
const owners = new WeakMap();
let recordings;
try {
  recordings=database && createStudentRecordings(database);
  await recordings?.verify();
} catch(error) {
  await database?.close();
  process.stderr.write(`录音存储未就绪：${error.status===503&&error.code?.startsWith('RECORDING_')?error.message:'请核对存储桶权限和运行配置。'}\n`);
  process.exit(1);
}
const learning=database && createInstitutionLearning(database,{enabled:runtime.classroomEnabled,fixedMedia,courseMedia,recordings,speechCache,
  realtime:process.env.SPEAKING_REALTIME_ASR==='true'||(!runtime.production && !process.env.SPEAKING_REALTIME_ASR)});
const publicationSpeech=database&&createPublicationSpeech(database,{cache:speechCache});
const publication=database&&createCoursePublication(database,{onPublished:publicationSpeech.enqueue,speechWorker:publicationSpeech});
const retention=database && createLearningRetention(database,{days:runtime.retentionDays ?? 30});
const lab = auth && createApp({ store, engine, identitySecret: readFileSync(secretPath), expectedOrigin: baseURL, resolveOwner: req => owners.get(req) });
const operations=database&&createPlatformOperations(database,{recordings});
const server = createWorkspaceApp({ database, auth, operations, baseURL, secret: authSecret,
  learning,retention,recordings,publication,trustedProxyIps:runtime.trustedProxyIps,catalog:database && createLearningCatalog(database,{courses}),
  legacy: lab ? (req, res, login) => {
    owners.set(req, createHmac('sha256', authSecret).update(`lab:${login.actorId}`).digest('hex'));
    lab.emit('request', req, res);
  } : undefined });
function cleanupIssue(code,message){
  operations?.record(code);
  process.stderr.write(message+'\n');
}
let cleaning = false;
const cleanup = setInterval(async () => {
  if (cleaning) return;
  cleaning = true;
  try {
  try { store.sweep(); engine.sweep(); }
  catch { cleanupIssue('local','本地记录清理失败，请检查文件权限。'); }
  await learning?.sweep().catch(()=>cleanupIssue('media','课堂播放缓存清理失败。'));
  if (runtime.retentionDays) await retention?.sweep().catch(()=>cleanupIssue('retention','学习内容到期清理失败，请检查运行状态。'));
  try {
    const result=await recordings?.sweep();
    if(result?.failed)cleanupIssue('recording',`学生录音有 ${result.failed} 项清理失败，将自动重试。`);
  } catch { cleanupIssue('recording','学生录音清理失败，将自动重试。'); }
  try {
    if((await database?.resources?.sweep())?.failed)cleanupIssue('course','部分课程资源未清理，将自动重试。');
  } catch { cleanupIssue('course','课程资源清理失败，将自动重试。'); }
  } finally { cleaning = false; }
}, 60000);
cleanup.unref();
server.on('close', async () => { clearInterval(cleanup); lab?.emit('close'); const pendingSpeech=publicationSpeech?.close(); await server.materialsClosed; await server.authoringClosed; await server.speechClosed; await pendingSpeech; await learning?.close(); await database?.close(); });
server.listen(port, '127.0.0.1', () => process.stdout.write(`开口小伙伴：${baseURL}\n${auth ? '机构账号入口已启用。' : '账号服务尚未配置；登录以外的入口保持关闭。'}\n`));
server.on('error', error => { process.stderr.write(`本地服务启动失败：${error.code || 'unknown'}\n`); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  server.close();
  const deadline = setTimeout(() => { server.closeAllConnections(); process.exit(0); }, 10000);
  deadline.unref();
});
