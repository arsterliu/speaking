import { accountFixture } from './accounts.mjs';
import { publicationFixture } from './publication-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';

// Self-authored courses, local synthetic model, disposable database. No .env.
const cleanups=[],f=await accountFixture({after:work=>cleanups.push(work)}),h=await publicationFixture(f);
await h.preview(await h.make());
const server=createWorkspaceApp({...f,database:f.database,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(`I8a3 UI QA: ${f.baseURL}\nSynthetic teacher_alpha / owner_alpha / platform_admin\n`));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await h.close();for(const cleanup of cleanups.reverse())await cleanup();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
