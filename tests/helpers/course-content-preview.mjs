import { accountFixture } from './accounts.mjs';
import { publicationFixture } from './publication-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';

// Disposable synthetic data only; no .env, real model, or student microphone.
const cleanups = [], f = await accountFixture({ after: work => cleanups.push(work) });
const h = await publicationFixture(f), course = await h.make({ actor: f.platform, tenant: null, shared: true });
await h.preview(course);
await h.publication.submit(f.platform.id, null, course.draft.id, h.submission(1));
const server = createWorkspaceApp({ ...f, database: f.database, materials: h.materials, authoring: h.authoring, authoringModels: h.models, publication: h.publication });
// Drain explicitly requested synthetic revisions during browser QA.
const worker = setInterval(() => h.authoring.runNext().catch(() => {}), 150); worker.unref();
server.listen(Number(new URL(f.baseURL).port), '127.0.0.1', () => process.stdout.write(JSON.stringify({ baseURL: f.baseURL, draftId: course.draft.id, review: `/admin?view=review&draft=${course.draft.id}` }) + '\n'));
async function close() {
  clearInterval(worker);
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await server.authoringClosed; await server.materialsClosed; await h.close();
  for (const work of cleanups.reverse()) await work(); process.exit(0);
}
process.once('SIGINT', close); process.once('SIGTERM', close);
