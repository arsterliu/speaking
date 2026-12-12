import { accountFixture } from './accounts.mjs';
import { createContentMaterials } from '../../server/content-materials.mjs';
import {createFixtureModels as createAuthoringModels} from './model-certification.mjs';
import { createCourseAuthoring } from '../../server/course-authoring.mjs';
import { createWorkspaceApp } from '../../server/workspace-http.mjs';
import { syntheticProposal,syntheticUnderstanding,syntheticReview } from './authoring-fixture.mjs';
import { randomUUID } from 'node:crypto';

// Disposable UI QA with self-authored material and an injected local model.
// Does not load .env or call an external service.
const cleanups=[],f=await accountFixture({after:work=>cleanups.push(work)}),materials=createContentMaterials(f.database,{autoRun:false});
const models=createAuthoringModels(f.database,{secret:f.secret,env:{},invoke:async args=>{
  let data=args.purpose==='understand'?structuredClone(syntheticUnderstanding):args.purpose==='review'?structuredClone(syntheticReview):syntheticProposal(args.input.sources);
  if(args.purpose==='generate'&&args.input.existing){data=structuredClone(args.input.existing);data.activities[0].title='更简短的教室对话';data.activities[0].minutes=5;}
  return{data,tokens:{input:100,output:200}};
}});
const c=await models.save(f.platform.id,{name:'本地合成模型（无外部调用）',protocol:'openai-compatible',baseURL:'https://example.com',model:'synthetic-qa',vision:false,apiKey:'fixture-not-a-real-key'});
for(const use of ['understand','generate','review']){await models.certifyFixture(f.platform.id,c.id,use,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await models.activate(f.platform.id,c.id,use);}
const policy=(await models.list(f.platform.id)).policy;await models.updatePolicy(f.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000});
await materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:true});
const source=await materials.create(f.platform.id,null,{requestId:randomUUID(),title:'教室伙伴 · 自编公共材料',kind:'text',text:'The robot is drawing. The phone conversation is a teaching simulation.',files:[],usageNote:'平台自编，仅作合成验收。',allowAdapt:true,allowDownload:false});
await materials.changeState(f.platform.id,null,source.id,{version:source.version,action:'share',confirmed:true});
for(const [actor,tenant]of [[f.owner,f.alpha.id],[f.teacher,f.alpha.id],[f.platform,null]])await materials.select(actor.id,tenant,source.id,{requestId:randomUUID(),revision:1,pages:[1]});
const authoring=createCourseAuthoring(f.database,{courseFormat:'task-package-v2',materials,models});
const server=createWorkspaceApp({...f,database:f.database,materials,authoring,authoringModels:models});
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>process.stdout.write(`I8a2 UI QA: ${f.baseURL}\nSynthetic accounts: teacher_alpha / owner_alpha / platform_admin\n`));
async function close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;for(const cleanup of cleanups.reverse())await cleanup();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
