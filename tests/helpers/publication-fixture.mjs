import {previewRuntimeOptions,syntheticAudio} from './preview-runtime.mjs';
import { randomUUID } from 'node:crypto';
import { createContentMaterials } from '../../server/content-materials.mjs';
import { createAuthoringModels } from '../../server/authoring-models.mjs';
import { createCourseAuthoring } from '../../server/course-authoring.mjs';
import { createCoursePublication } from '../../server/course-publication.mjs';
import { syntheticProposal,syntheticUnderstanding,syntheticReview } from './authoring-fixture.mjs';

export async function publicationFixture(f,{enabled=true,vision=false,activities=1,prerequisite=true,previewOptions=previewRuntimeOptions()}={}) {
  const db=f.database,materials=createContentMaterials(db,{autoRun:false}),publication=createCoursePublication(db,{enabled});
  const models=createAuthoringModels(db,{secret:f.secret,env:{},invoke:async args=>{
    let data=args.purpose==='understand'?structuredClone(syntheticUnderstanding):args.purpose==='review'?structuredClone(syntheticReview):syntheticProposal(args.input.sources);
    if(args.purpose==='generate'&&!args.input.existing&&activities>1){for(let i=1;i<activities;i++){data.activities.push({...structuredClone(data.activities[0]),id:`activity-${i+1}`,title:`教室对话 ${i+1}`,prerequisites:prerequisite?[data.activities[i-1].id]:[]});data.samples.push({...structuredClone(data.samples[0]),activityId:`activity-${i+1}`});}}
    if(args.purpose==='generate'&&args.input.existing){data=structuredClone(args.input.existing);data.activities[0].title='修订后的教室对话';}
    return{data,tokens:{input:100,output:200}};
  }}),authoring=createCourseAuthoring(db,{materials,models,publication,previewOptions,autoRun:false});
  const c=await models.save(f.platform.id,{name:'Synthetic publication fixture',protocol:'openai-compatible',baseURL:'https://example.com',model:'fixture',vision,apiKey:'fixture-not-a-real-key'});
  for(const use of ['understand','generate','review']){await models.validate(f.platform.id,c.id,use,{confirmed:true,requestId:randomUUID()},{input:{sources:[{id:'page-1'}]}},()=>{});await models.activate(f.platform.id,c.id,use);}
  const p=(await models.list(f.platform.id)).policy;await models.updatePolicy(f.platform.id,{version:p.version,enabled:true,defaultTokenBudget:500000});
  await materials.setAuthor(f.owner.id,f.alpha.id,{membershipId:f.teacherMember.id,enabled:true});
  async function make({actor=f.teacher,tenant=f.alpha.id,shared=false,source:existing}={}){
    let source=existing;
    if(!source){source=await materials.create(shared?f.platform.id:actor.id,shared?null:tenant,{requestId:randomUUID(),title:'自编教室对话材料',kind:'text',text:'The robot is drawing.',files:[],usageNote:'Self authored synthetic acceptance',allowAdapt:true,allowDownload:false});
      if(shared){await materials.changeState(f.platform.id,null,source.id,{version:source.version,action:'share',confirmed:true});source=await materials.get(f.platform.id,null,source.id);}}
    const selection=await materials.select(actor.id,tenant,source.id,{requestId:randomUUID(),revision:source.revision,pages:[1]});
    const j=await authoring.create(actor.id,tenant,{requestId:randomUUID(),selectionId:selection.id});await authoring.runNext();await authoring.runNext();await authoring.runNext();
    const done=await authoring.get(actor.id,tenant,j.id),d=await authoring.getDraft(actor.id,tenant,done.draftId);return{actor,tenant,source,selection,job:j,draft:d};
  }
  async function preview(course,activityId='first'){const d=await authoring.getDraft(course.actor.id,course.tenant,course.draft.id);let state=await authoring.preview(course.actor.id,course.tenant,d.id,{revision:d.revision,activityId,confirmed:true,requestId:randomUUID()});
    for(const input of ['The robot is drawing.','Where are you?','What are you doing?'])state=await authoring.preview(course.actor.id,course.tenant,d.id,{revision:d.revision,activityId,previewId:state.id,turnRevision:state.turnRevision,action:'submit',...(input==='The robot is drawing.'?{audio:syntheticAudio}:{text:input}),requestId:randomUUID()});return state;
  }
  const submission=revision=>({requestId:randomUUID(),revision,note:'已检查教学适用性和材料，学生体验仿真已完成。',sourceConfirmed:true,teachingConfirmed:true});
  async function approve(course,reviewer=course.tenant?f.owner:f.platform){const d=await authoring.getDraft(course.actor.id,course.tenant,course.draft.id),s=await publication.submit(course.actor.id,course.tenant,d.id,submission(d.revision));await publication.decide(reviewer.id,course.tenant,d.id,{requestId:randomUUID(),revision:d.revision,reviewId:s.reviewId,decision:'approve',note:'核对材料、目标、帮助与流程，适合本次教学对象。',confirmed:true});return s;}
  const publishInput=(revision,reviewId,tenant)=>({requestId:randomUUID(),revision,reviewId,confirmed:true,visibility:tenant?'tenant_private':'platform_shared'});
  return{db,materials,models,publication,authoring,make,preview,approve,submission,publishInput,close:async()=>{await authoring.close();await materials.close();}};
}
