import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createProvider,loadConfig} from '../../server/providers.mjs';
import {createWorkspaceApp} from '../../server/workspace-http.mjs';
import {createOralCourse} from '../../server/oral-course.mjs';
import {accountFixture} from './accounts.mjs';
import {seedHistoricalCourse,seedLearning} from './learning.mjs';
import {syntheticAudio} from './feedback.mjs';
import {visitingDrinks} from './visiting-drinks.mjs';

export async function goalClass(t,{preview=true}={}) {
  const f=await accountFixture(t);
  // Keep the initial one-day test authorization valid for the workspace
  // header, which reads the wall clock, as well as the simulated lesson.
  let clock=Date.now()-23*60*60_000,transcript;
  const now=()=>clock;
  const providerFactory=()=>({...createProvider({mode:'demo',config:loadConfig({})}),
    capabilities:{text:true,speech:true},transcribe:async()=>({text:transcript}),
    synthesize:async()=>({mimeType:'audio/wav',bytes:Buffer.from(syntheticAudio.base64,'base64')})});
  const l=await seedLearning(f,{now,providerFactory,preview});
  const {learning,catalog,group,principal}=l;
  const tenant=f.alpha.id,scene=visitingDrinks(),goalId='drinks-2';
  const version=await seedHistoricalCourse(f,createOralCourse(scene));
  await catalog.grant(f.platform.id,tenant,{versionId:version.id,status:'active'});
  const task=await catalog.assign(f.teacher.id,tenant,{classId:group.id,versionId:version.id,
    title:'家访 · 到朋友家做客',studentIds:null,dueAt:null});
  const act=(v,op,fields)=>learning.action(principal,v.id,op,{revision:v.revision,requestId:randomUUID(),...fields});
  const say=(v,text)=>{transcript=text;return act(v,'submit',{audio:syntheticAudio});};
  let lesson=await learning.start(principal,{taskId:task.id,roleId:'guest',requestId:randomUUID()});
  for(const turn of scene.turns.filter(t=>t.speakerRoleId==='guest')){
    clock+=5000;
    if(turn.id===goalId)lesson=await act(lesson,'help',{kind:'example'});
    lesson=await say(lesson,turn.text);
  }
  clock+=1000;
  const answer=scene.turns.find(t=>t.id===goalId).text;
  transcript=answer;
  const server=createWorkspaceApp({...f,catalog,learning});
  server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await learning.close();});
  return {f,l,now,tenant,task,lesson,goalId,answer,act,say,advance:ms=>{clock+=ms;},setTranscript:s=>{transcript=s;}};
}
