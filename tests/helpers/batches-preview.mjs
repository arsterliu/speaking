import { accountFixture } from './accounts.mjs';
import { batchFixture } from './batch-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
const cleanup=[],f=await accountFixture({after:fn=>cleanup.push(fn)}),h=await batchFixture(f,{pages:7,actor:f.teacher});
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication,batches:h.batches});
const tick=setInterval(async()=>{await h.materials.runNext().catch(()=>{});await h.batches.runNext().catch(()=>{});await h.authoring.runNext().catch(()=>{});},250);tick.unref();
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(`I8a6 synthetic preview: ${f.baseURL}\nMaterial: ${h.source.id}\nteacher_alpha / owner_alpha / platform_admin\n`));
async function close(){clearInterval(tick);server.closeAllConnections();await new Promise(r=>server.close(r));await server.batchesClosed;await server.authoringClosed;await server.materialsClosed;await h.close();for(const fn of cleanup.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
