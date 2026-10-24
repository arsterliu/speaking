import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { createInstitutionLearning } from '../../server/institution-learning.mjs';
import { createProvider, loadConfig } from '../../server/providers.mjs';
import { createServiceUsage } from '../../server/service-usage.mjs';
import { syntheticAudio, syntheticConfig, syntheticResult } from './feedback.mjs';
import { testPassword } from './accounts.mjs';

function sentenceResult(text, weak = false) {
  const result = syntheticResult();
  result.segments[0].text = text;
  result.segments[0].words = text.match(/[A-Za-z]+(?:'[A-Za-z]+)*/gu).map(word => ({
    word, accuracy: weak && word.toLowerCase() === 'bananas' ? 16 : 85,
    offset: null, duration: null, errorType: null, phonemes: [],
  }));
  return result;
}

// Exercise the public HTTP contract, real auth/CSRF, FFmpeg and persistence.
// Only the vendor boundary is simulated. Never insert learning attempts/scores
// directly: submission must create the recording hash and assessment linkage.
export function simulatedSpeech() {
  const control = { transcript: 'Yes, I like apples.', result: syntheticResult(), fail: false, asrCalls: 0, assessmentCalls: 0, references: [] };
  return { control, options: {
    enabled: true, preview: true, config: loadConfig({}),
    providerFactory: ({ usageHooks }) => {
      const live = createProvider({ mode: 'live', config: loadConfig({ DASHSCOPE_API_KEY: 'synthetic-no-network' }), usageHooks,
        fetchImpl: async () => {
          control.asrCalls++;
          return Response.json({ choices: [{ message: { content: control.transcript } }] });
        } });
      return { ...createProvider({ mode: 'demo', config: loadConfig({}) }), transcribe: live.transcribe };
    },
    pronunciation: { config: syntheticConfig, assessorFactory: async () => ({ assess: async (pcm, options) => {
      assert.ok(pcm.length > 0);
      control.assessmentCalls++; control.references.push(options.referenceText);
      if (control.fail) throw new Error('synthetic-vendor-failure');
      return control.result;
    } }) },
  } };
}

export async function exerciseInstitutionHttp(f, l, { password = testPassword } = {}) {
  const simulation = simulatedSpeech(), { control } = simulation;
  const usage = createServiceUsage(f.database);
  const period = (await usage.read(f.platform.id, f.alpha.id)).periods[0];
  await usage.savePeriod(f.platform.id, f.alpha.id, { ...Object.fromEntries(
    ['id', 'startsAt', 'endsAt'].map(key => [key, period[key]])), enabled: true, practiceLimit: 100, assessmentLimit: 100, callLimit: 1000 });
  let server,service;
  async function serve() {
    service=createInstitutionLearning(f.database, simulation.options);
    server = createWorkspaceApp({ ...f, catalog: l.catalog, learning: service });
    server.listen(Number(new URL(f.baseURL).port), '127.0.0.1'); await once(server, 'listening');
  }
  async function close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await service.close(); }
  async function login(user, tenantId) {
    const response = await fetch(`${f.baseURL}/api/account/login`, { method: 'POST', headers: { origin: f.baseURL, 'content-type': 'application/json' }, body: JSON.stringify({ username: user.username, password }) });
    assert.equal(response.status, 200, 'HTTP login');
    const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    await response.arrayBuffer();
    const actor = { cookie, tenantId, csrf: '' };
    actor.csrf = (await request(actor, '/api/workspace/context')).csrf;
    if (tenantId) await request(actor, '/api/workspace/switch', { method: 'POST', body: { tenantId } });
    return actor;
  }
  async function request(actor, path, { method = 'GET', body, status = 200, headers = {} } = {}) {
    const response = await fetch(`${f.baseURL}${path}`, { method, headers: {
      cookie: actor.cookie, origin: f.baseURL, connection: 'close', 'content-type': 'application/json', 'x-csrf-token': actor.csrf,
      ...(actor.tenantId ? { 'x-tenant-id': actor.tenantId } : {}), ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${value.error?.code ?? value.code ?? response.status}`);
    return value;
  }
  await serve();
  try {
    const teacher = await login(f.teacher, f.alpha.id), student = await login(f.student, f.alpha.id);
    const other = await login(f.other, f.beta.id), platform = await login(f.platform);
    const teaching = `/api/teach/${f.alpha.id}/assignments`, learning = `/api/learning/${f.alpha.id}`;
    const task = await request(teacher, teaching, { method: 'POST', status: 201,
      body: { classId: l.group.id, versionId: l.version.id, title: 'I6 自动验收 · 合成语音', studentIds: [f.studentMember.id], dueAt: null } });
    assert.ok((await request(student, `${learning}/tasks`)).tasks.some(item => item.id === task.id));
    await request(student, teaching, { method: 'POST', status: 403, body: {} });
    const start = { taskId: task.id, requestId: randomUUID() };
    let view = await request(student, `${learning}/sessions`, { method: 'POST', status: 201, body: start });
    const sessionPath = `${learning}/sessions/${view.id}`;
    assert.equal((await request(student, `${learning}/sessions`, { method: 'POST', status: 201, body: start })).id, view.id);
    await request(student, `${sessionPath}/submit`, { method: 'POST', status: 403, headers: { 'x-csrf-token': '' }, body: {} });
    const beforeAssessment = (await usage.read(f.platform.id, f.alpha.id)).periods[0].assessmentsUsed;
    const feedback = [];
    for (const sample of [
      { text: 'Yes, I like apples.', reference: 'Yes, I like apples.', result: sentenceResult('Yes, I like apples.') },
      { text: "No, I don't like bananas.", reference: "No, I don't like bananas.", result: sentenceResult("No, I don't like bananas.", true) },
      { text: 'Do you look able?s', skipped: true },
      { text: 'Do you like bananas?', reference: 'Do you like bananas?', fail: true },
    ]) {
      control.transcript = sample.text; control.result = sample.result; control.fail = Boolean(sample.fail);
      const beforeCalls=control.assessmentCalls;
      const submission = { revision: view.revision, requestId: randomUUID(), audio: syntheticAudio };
      view = await request(student, `${sessionPath}/submit`, { method: 'POST', body: submission });
      assert.equal(view.latestRecording.text, sample.text);
      const asrCalls = control.asrCalls;
      await request(student, `${sessionPath}/submit`, { method: 'POST', body: submission });
      assert.equal(control.asrCalls, asrCalls, 'Duplicate submission must not call ASR again');
      await service.drainFeedback();view=await request(student,sessionPath);
      const result=view.feedback.find(item=>item.attemptId===view.latestRecording.attemptId);
      // The former manual endpoint must not bypass the normal-continuation gate.
      await request(student, `${sessionPath}/assess`, { method: 'POST', status: 404, body: {attemptId:view.latestRecording.attemptId,audio:syntheticAudio,referenceText:'Do you like apples?',confirmed:true} });
      if(sample.skipped){assert.equal(result,undefined);assert.equal(control.assessmentCalls,beforeCalls);continue;}
      assert.equal(result.originalText, sample.text); assert.equal(result.referenceText, sample.reference);
      assert.equal(result.status, sample.fail ? 'unknown' : 'succeeded');
      if (sample.fail) assert.equal('accuracy' in result, false);
      feedback.push(result);
      const calls = control.assessmentCalls;
      await request(student, `${sessionPath}/submit`, { method: 'POST', body: submission });
      await service.drainFeedback();
      assert.equal(control.assessmentCalls, calls, 'Duplicate/failed assessment must not retry');
    }
    assert.equal(control.asrCalls, 4); assert.equal(control.assessmentCalls, 3);
    assert.deepEqual(control.references, ['Yes, I like apples.', "No, I don't like bananas.", 'Do you like bananas?']);
    assert.equal(feedback[1].words.find(word => word.word === 'bananas').review, true);
    // An unclear turn remains in the conversation but has no assessment.
    view = await request(student, sessionPath);
    assert.ok(view.conversation.some(turn => turn.text === 'Do you look able?s'));
    view = await request(student, `${sessionPath}/submit`, { method: 'POST', body: { revision: view.revision, requestId: randomUUID(), text: 'Do you like apples?' } });
    view = await request(student, `${sessionPath}/decide`, { method: 'POST', body: { revision: view.revision, requestId: randomUUID(), choice: 'apples' } });
    assert.equal(view.status, 'completed'); assert.equal(view.outcome.spoken, 4);
    const reportPath = `${teaching}/${task.id}/report`;
    const report = await request(teacher, reportPath);
    assert.deepEqual(Object.fromEntries(['assigned','started','completed','spoken','assessed','unavailable'].map(key => [key, report[key]])),
      { assigned: 1, started: 1, completed: 1, spoken: 1, assessed: 2, unavailable: 1 });
    const results = await request(teacher, `${teaching}/${task.id}/results`);
    const terminalFeedback=(await request(student,sessionPath)).feedback;
    // Rehearsal availability is a learner action derived from session state,
    // rather than a stored score or a teacher-report field.
    const scores=items=>items.map(({canRehearse,...score})=>score);
    assert.deepEqual(results[0].feedback,scores(terminalFeedback));
    assert.deepEqual(scores(terminalFeedback),scores(feedback));
    assert.deepEqual(terminalFeedback.map(item=>item.canRehearse),[true,true,false]);
    assert.deepEqual(results[0].feedback.map(item => item.id), feedback.map(item => item.id));
    for (const forbidden of ['reservedCny', 'actualCny', 'tencent', 'aliyun', 'synthetic-no-network', 'priceBasis']) {
      assert.equal(JSON.stringify([results, report, view]).includes(forbidden), false, `Private field ${forbidden}`);
    }
    await request(teacher, `/api/platform/tenants/${f.alpha.id}/usage`, { status: 403 });
    await request(student, reportPath, { status: 403 });
    await request(platform, `${teaching}/${task.id}/results`, { status: 409 });
    await request(other, `/api/org/${f.beta.id}/assignments/${task.id}/report`, { status: 404 });
    await request(other, sessionPath, { status: 409 });
    const costs = await request(platform, `/api/platform/tenants/${f.alpha.id}/usage`);
    assert.equal(costs.periods[0].assessmentsUsed - beforeAssessment, 3);
    assert.equal(costs.rows.filter(row => row.sessionId === view.id && row.stage === 'pronunciation').length, 3);
    // Recreate the HTTP app and learning service against the same database.
    await close(); await serve();
    assert.deepEqual(await request(teacher, reportPath), report, 'Report persists across app restart');
    assert.deepEqual((await request(student, sessionPath)).feedback, terminalFeedback, 'Scores and available learner actions persist across app restart');
    await request(student, '/api/account/logout', { method: 'POST', body: {} });
    await request(student, sessionPath, { status: 401 });
    return { taskId: task.id, sessionId: view.id, simulatedAsrCalls: 4, simulatedAssessmentCalls: 3,
      realHttpLogin: true, teacherAssignment: true, audioSubmittedViaHttp: true, realFfmpeg: true,
      assessmentPersistence: true, teacherReportMatches: true, automaticFeedback: true, nonContinuingTurnSkipped: true, storedTranscriptUsed: true,
      duplicateCallsPrevented: true, failureHasNoScore: true, roleAndTenantIsolation: true, restartReadback: true,
      logoutRevokesAccess: true, realAudio: false, paidCalls: 0, classroomApproved: false };
  } finally { await close(); }
}
