import { randomUUID } from 'node:crypto';
import { accountFixture } from './accounts.mjs';
import { publicationFixture } from './publication-fixture.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';

// Isolated synthetic course. Version 1 is online; version 2 awaits publication.
const cleanups=[],f=await accountFixture({after:work=>cleanups.push(work)}),h=await publicationFixture(f);
const course=await h.make({actor:f.platform,tenant:null,shared:true});
await h.preview(course);const firstReview=await h.approve(course);
const first=await h.publication.publish(f.platform.id,null,course.draft.id,h.publishInput(1,firstReview.reviewId,null));
await h.publication.createRevision(f.platform.id,null,course.draft.id,{requestId:randomUUID(),revision:1});
await h.preview(course);await h.approve(course);
const server=createWorkspaceApp({...f,database:f.database,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(JSON.stringify({baseURL:f.baseURL,draftId:course.draft.id,oldPublicationId:first.publicationId})+'\n'));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;await h.close();for(const work of cleanups.reverse())await work();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
