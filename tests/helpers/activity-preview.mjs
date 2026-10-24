import { accountFixture } from './accounts.mjs';
import { activityFixture } from './activity-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)}),l=await activityFixture(f);
const server=createWorkspaceApp({...f,database:f.database,catalog:l.catalog,learning:l.learning,materials:l.h.materials,authoring:l.h.authoring,authoringModels:l.h.models,publication:l.h.publication});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(`I8a4 UI QA: ${f.baseURL}\nSynthetic teacher_alpha / student_alpha / owner_alpha\n`));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await l.close();for(const cleanup of cleanups.reverse())await cleanup();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
