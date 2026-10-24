import { randomUUID } from 'node:crypto';
import { publicationFixture } from './publication-fixture.mjs';
import { seedLearning } from './learning.mjs';
export async function activityFixture(f,options={}) {
  const l=options.learningSeed??await seedLearning(f,options),h=await publicationFixture(f,{activities:2,...options});
  const course=await h.make(options.shared?{actor:f.platform,tenant:null,shared:true}:{});
  for(const a of course.draft.proposal.activities)await h.preview(course,a.id);
  const reviewed=await h.approve(course),release=await h.publication.publish(course.tenant?f.owner.id:f.platform.id,course.tenant,course.draft.id,h.publishInput(1,reviewed.reviewId,course.tenant));
  const input=(activityIds=['first','activity-2'])=>({classId:l.group.id,publicationId:release.publicationId,activityIds,studentIds:null,title:'两项教室活动',dueAt:null,suitableConfirmed:true,requestId:randomUUID()});
  const start=(task,activityId,requestId=randomUUID())=>l.learning.start(l.principal,{taskId:task.id,activityId,requestId});
  const act=(view,operation,text)=>l.learning.action(l.principal,view.id,operation,{revision:view.revision,requestId:randomUUID(),...(text?{text}:{})});
  const complete=async view=>{for(const text of ['The robot is drawing.','Where are you?','What are you doing?'])view=await act(view,'submit',text);return view;};
  return{...l,h,course,release,input,start,act,complete,close:async()=>{await l.learning.close();await h.close();}};
}
