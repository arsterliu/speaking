import { randomUUID } from 'node:crypto';
import { createContentMaterials } from '../../server/content-materials.mjs';
import {createFixtureModels as createAuthoringModels} from './model-certification.mjs';
import { createCourseAuthoring } from '../../server/course-authoring.mjs';
import { createAuthoringBatches } from '../../server/authoring-batches.mjs';
import { createCoursePublication } from '../../server/course-publication.mjs';
import { syntheticProposal,syntheticReview } from './authoring-fixture.mjs';
import { tinyPdf } from './material-files.mjs';
export function syntheticPlan(pages){const lessons=[],size=Math.max(2,Math.ceil(pages.length/40));for(let i=0;i<pages.length;i+=size){const n=lessons.length+1,id=`lesson-${n}`;lessons.push({id,title:`教室交流 ${n}`,unit:i<4?'第一单元':'第二单元',pages:pages.slice(i,i+size),goals:[`目标 ${n}`],prerequisites:i?[{lessonId:lessons.at(-1).id,reason:'建议先练习相邻话题。',basis:'suggested',sourcePages:[]}]:[],reuseNote:'',dialogueSuitable:true,reason:'',questions:[]});}return{title:'多课教室交流',basis:'inferred',directoryPages:[],lessons,unassigned:[],notes:['按内容提出的建议，须人工审阅。']};}
export async function batchFixture(f,{pages=7,actor=f.owner,tenant=f.alpha.id,shared=false,invoke,parser,vision=false,previewOptions}={}){
  const calls=[],materials=createContentMaterials(f.database,{autoRun:false,parser:parser??(async input=>({pageCount:pages,pages:(input.selectedPages.length?input.selectedPages:Array.from({length:Math.min(pages,20)},(_,i)=>i+1)).map(number=>({number,state:'ready',kind:'text',text:`The robot is drawing. Lesson ${number}.`}))}))});
  const models=createAuthoringModels(f.database,{secret:f.secret,env:{},invoke:async args=>{calls.push(args);if(invoke){const value=await invoke(args);if(value!==undefined)return value;}let data;
    if(args.input.workflow==='batch-scan')data={summary:'本段的自编教室交流材料',candidates:args.input.pages.map(p=>({title:`材料 ${p.number}`,pages:[p.number],goals:['询问与回答'],note:''})),questions:[]};
    else if(args.input.workflow==='batch-plan'){data=syntheticPlan(args.input.pageIndex.map(p=>p.number));if(args.input.existing){data=structuredClone(args.input.existing);data.lessons[0].title='调整后的第一课';}}
    else if(args.purpose==='understand')data={summary:'自编教室材料',facts:[{text:'The robot is drawing.',sourceId:args.input.sources[0].id,certainty:'explicit'}],questions:[],assumptions:[]};
    else if(args.purpose==='review')data=syntheticReview;
    else{data=syntheticProposal(args.input.sources);if(args.input.requirements?.coursePlan)data.title=args.input.requirements.coursePlan.title;}
    return{data,tokens:{input:40,output:30}};
  }}),publication=createCoursePublication(f.database,{enabled:true}),authoring=createCourseAuthoring(f.database,{courseFormat:'task-package-v2',materials,models,publication,autoRun:false,previewOptions}),batches=createAuthoringBatches(f.database,{courseFormat:'task-package-v2',materials,models,authoring,autoRun:false});
  const c=await models.save(f.platform.id,{name:'Synthetic batch fixture',protocol:'openai-compatible',baseURL:'https://example.com',model:'fixture',vision,apiKey:'fixture-batch-not-a-real-key'});for(const purpose of ['understand','generate','review']){await models.certifyFixture(f.platform.id,c.id,purpose,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await models.activate(f.platform.id,c.id,purpose);}
  const policy=(await models.list(f.platform.id)).policy;await models.updatePolicy(f.platform.id,{version:policy.version,enabled:true,defaultTokenBudget:500000});await materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:true});
  const bytes=tinyPdf(pages);let source=await materials.create(actor.id,tenant,{requestId:randomUUID(),title:'自编多课材料',kind:'pdf',files:[{name:'lessons.pdf',mimeType:'application/pdf',size:bytes.length}],usageNote:'Self-authored synthetic batch fixture',allowAdapt:true,allowDownload:false});await materials.upload(actor.id,tenant,source.id,source.files[0].id,bytes);
  for(let start=1;start<=pages;start+=20){source=await materials.get(actor.id,tenant,source.id);await materials.start(actor.id,tenant,source.id,{requestId:randomUUID(),version:source.version,pages:Array.from({length:Math.min(20,pages-start+1)},(_,i)=>start+i)});await materials.runNext();}
  source=await materials.get(actor.id,tenant,source.id);if(shared){await materials.changeState(actor.id,tenant,source.id,{version:source.version,action:'share',confirmed:true});source=await materials.get(actor.id,tenant,source.id);}
  calls.length=0;
  const planInput=extra=>({requestId:randomUUID(),materialId:source.id,revision:source.revision,...extra});
  async function drain(service=batches,max=200){for(let i=0;i<max;i++)if(!await service.runNext())return;throw Error('fixture did not terminate');}
  return{materials,models,publication,authoring,batches,source,connection:c,calls,planInput,drain,close:async()=>{await batches.close();await authoring.close();await materials.close();}};
}
