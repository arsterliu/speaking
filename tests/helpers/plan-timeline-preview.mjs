import {createServer} from 'node:net';
import {once} from 'node:events';
import {accountFixture} from './accounts.mjs';
import {batchFixture} from './batch-fixture.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';

// Isolated localhost UI fixture: synthetic material, fake model, no .env.
const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
const port=reservation.address().port,baseURL=`http://localhost:${port}`;await new Promise(r=>reservation.close(r));
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)},{baseURL});let count=0;
const h=await batchFixture(f,{actor:f.platform,tenant:null,pages:54,invoke:async args=>{
  if(args.input.workflow==='batch-scan'&&++count===8)return{data:{invalid:true},tokens:{input:40,output:30}};
}});
const plan=await h.batches.createPlan(f.platform.id,null,h.planInput());
for(let i=0;i<8;i++)await h.batches.runNext();
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication,batches:h.batches});
server.listen(port,'127.0.0.1',()=>console.log(`合成时间线验收 ${baseURL}/admin?view=authoring&batchPlan=${plan.id}`));
async function close(){server.closeAllConnections();await new Promise(r=>server.close(r));await server.batchesClosed;await server.authoringClosed;await server.materialsClosed;for(const fn of cleanups.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
