import { accountFixture } from './accounts.mjs';
import { activityFixture } from './activity-fixture.mjs';
import { publicationFixture } from './publication-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)}),l=await activityFixture(f),shared=await publicationFixture(f);
const publicCourse=await shared.make({actor:f.platform,tenant:null,shared:true});await shared.preview(publicCourse);const review=await shared.approve(publicCourse);await shared.publication.publish(f.platform.id,null,publicCourse.draft.id,shared.publishInput(1,review.reviewId,null));
const server=createWorkspaceApp({...f,database:f.database,materials:l.h.materials,publication:l.h.publication,authoring:l.h.authoring,authoringModels:l.h.models,catalog:l.catalog,learning:l.learning});
// These workers use only injected synthetic model responses, without .env.
const worker=setInterval(()=>l.h.authoring.runNext().catch(()=>{}),300);worker.unref();
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(`I8a5 synthetic UI: ${f.baseURL}\nteacher_alpha / owner_alpha / platform_admin\n`));
async function close(){clearInterval(worker);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await l.close();await shared.close();for(const fn of cleanups.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
