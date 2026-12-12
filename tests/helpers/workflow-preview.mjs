import { createServer } from 'node:net';
import { once } from 'node:events';
import { accountFixture } from './accounts.mjs';
import {createFixtureModels as createAuthoringModels} from './model-certification.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { syntheticProposal, syntheticUnderstanding, syntheticReview } from './authoring-fixture.mjs';

// Isolated browser acceptance: no .env, real accounts or external calls.
const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
const baseURL=`http://localhost:${reservation.address().port}`;await new Promise(resolve=>reservation.close(resolve));
const cleanups=[],f=await accountFixture({after:work=>cleanups.push(work)},{baseURL});
let generation=0,reviews=0;
const models=createAuthoringModels(f.database,{secret:f.secret,env:{},invoke:async args=>{
  let data;
  if(args.purpose==='understand')data=syntheticUnderstanding;
  if(args.purpose==='generate'){data=syntheticProposal(args.input.sources);data.title=`教室对话 · 合成方案 ${++generation}`;}
  if(args.purpose==='review')data=++reviews===1?{ready:false,issues:['合成意见：补足帮助'],summary:'合成验证待修改'}:syntheticReview;
  return {data,tokens:{input:40,output:60}};
}});
await models.save(f.platform.id,{name:'本地合成模型',protocol:'openai-compatible',baseURL:'https://example.invalid',model:'synthetic-qa',vision:false,apiKey:'synthetic-not-a-real-key'});
const server=createWorkspaceApp({...f,authoringModels:models});
server.listen(new URL(baseURL).port,'127.0.0.1',()=>console.log(`流程 UI 合成验收：${baseURL}`));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;for(const cleanup of cleanups.reverse())await cleanup();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
