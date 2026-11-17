import {accountFixture} from './accounts.mjs';
import {publicationFixture} from './publication-fixture.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';
const cleanup=[],f=await accountFixture({after:fn=>cleanup.push(fn)}),h=await publicationFixture(f,{scene:process.argv.includes('--scene')});
const course=await h.make({actor:f.platform,tenant:null,shared:true});
const server=createWorkspaceApp({...f,database:f.database,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>console.log(JSON.stringify({url:f.baseURL,draftId:course.draft.id})));
async function close(){server.closeAllConnections();await new Promise(r=>server.close(r));await h.close();for(const fn of cleanup.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
