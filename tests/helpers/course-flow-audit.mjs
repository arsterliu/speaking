import {randomUUID} from 'node:crypto';
import {accountFixture} from './accounts.mjs';
import {batchFixture} from './batch-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './preview-runtime.mjs';
import {syntheticUnderstanding} from './authoring-fixture.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';

// Disposable business data and synthetic providers only; never reads .env.
const cleanups=[],f=await accountFixture({after:fn=>cleanups.push(fn)});
const h=await batchFixture(f,{actor:f.platform,tenant:null,shared:true,pages:3,previewOptions:previewRuntimeOptions(),invoke:async args=>{
  if(args.input.existing&&args.purpose==='generate'){const data=structuredClone(args.input.existing);data.activities[0].title='调整后的教室对话';return{data,tokens:{input:40,output:30}};}
}});
const selection=await h.materials.select(f.platform.id,null,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
async function make(title){const job=await h.authoring.create(f.platform.id,null,{requestId:randomUUID(),selectionId:selection.id});await h.drain(h.authoring);const done=await h.authoring.get(f.platform.id,null,job.id);await f.database.query("UPDATE speaking.authoring_revisions SET proposal=jsonb_set(proposal,'{title}',$2::jsonb) WHERE draft_id=$1",[done.draftId,JSON.stringify(title)]);return{id:done.draftId,jobId:job.id};}
const ready=await make('完整审核发布验收课'),review=await make('人工核对验收课'),active=await make('连续预演验收课');
let verified=await h.authoring.preview(f.platform.id,null,ready.id,{revision:1,activityId:'first',confirmed:true,requestId:randomUUID()});
for(const [i,text]of ['The robot is drawing.','Where are you?','What are you doing?'].entries())verified=await h.authoring.preview(f.platform.id,null,ready.id,{revision:1,activityId:'first',previewId:verified.id,turnRevision:verified.turnRevision,requestId:randomUUID(),action:'submit',...(i?{text}:{audio:syntheticAudio})});
await h.authoring.previewDrain();
const doubtful={ready:false,issues:['请核对伙伴回答与学生提问是否对应'],summary:'需要人工核实的合成意见'};
await f.database.query('UPDATE speaking.authoring_revisions SET review=$2::jsonb WHERE draft_id=$1',[review.id,JSON.stringify(doubtful)]);
await f.database.query("UPDATE speaking.authoring_jobs SET status='needs_revision',outputs=jsonb_set(outputs,'{review}',$2::jsonb) WHERE id=$1",[review.jobId,JSON.stringify(doubtful)]);
const failed=await h.authoring.create(f.platform.id,null,{requestId:randomUUID(),selectionId:selection.id});
await f.database.query("UPDATE speaking.authoring_jobs SET status='failed',stage='generate',reason='合成服务中断，进度保留',outputs=$2::jsonb WHERE id=$1",[failed.id,JSON.stringify({understand:syntheticUnderstanding})]);
const server=createWorkspaceApp({...f,materials:h.materials,authoring:h.authoring,authoringModels:h.models,publication:h.publication,batches:h.batches});
let pumping=false;
const pump=setInterval(async()=>{if(pumping)return;pumping=true;try{await h.materials.runNext();await h.batches.runNext();await h.authoring.runNext();}finally{pumping=false;}},300);
server.listen(Number(new URL(f.baseURL).port),'127.0.0.1',()=>console.log(JSON.stringify({url:f.baseURL,ready,review,active,failed:failed.id})));
async function close(){clearInterval(pump);server.closeAllConnections();await new Promise(r=>server.close(r));await h.close();for(const fn of cleanups.reverse())await fn();process.exit(0);}
process.once('SIGINT',close);process.once('SIGTERM',close);
