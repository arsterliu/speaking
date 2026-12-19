import {goalResultCounts} from './practice-results.js';
// Small projections of saved evidence. No new evaluation or ability score.
export function savedReview(view={}) {
  const goals=view.completionEvidence??[];
  return {
    ...(goals.some(g=>g.resultVersion===1)?{goalResults:goalResultCounts(goals)}:{}),
    completedGoals:goals.filter(g=>g.completed).map(g=>g.title).filter(Boolean),
    pendingGoals:goals.filter(g=>!g.completed).map(g=>g.title).filter(Boolean),
    words:[...new Set((view.feedback??[]).filter(f=>f.status==='succeeded').flatMap(f=>(f.words??[]).filter(w=>w.review).map(w=>w.word)))].slice(0,8)
  };
}

export function reviewCandidates(records) {
  const latest=new Map();
  for(const record of [...records].sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt))){
    if(record.rehearsal||record.status==='failed'||record.status==='starting')continue;
    const key=`${record.taskId}:${record.activityId??''}:${record.learnerRoleId??''}`;
    if(!latest.has(key))latest.set(key,record);
  }
  return [...latest.values()].filter(r=>r.status!=='active'&&((r.review?.words?.length??0)>0||
    (r.review?.focusGoals?r.review.focusGoals.length>0:(r.review?.pendingGoals?.length??0)>0||(r.outcome?.help??0)>0)));
}

export function reviewNextStep(view) {
  const resumeId=view.goalPractice?.resumeId??(view.availability?.canContinue&&view.activityId?
    view.taskProgress?.activities?.find(a=>a.id===view.activityId)?.activeSessionId:null);
  if(resumeId&&resumeId!==view.id&&view.availability?.canContinue!==false)return {kind:'resume',sessionId:resumeId,label:'继续正在进行的练习'};
  const pending=(view.completionEvidence??[]).find(g=>!g.completed);
  const next=view.taskProgress?.activities?.find(a=>a.id===view.taskProgress.nextActivityId);
  if(pending&&!view.rehearsal)return {kind:'task',label:view.goalPractice?'再练整个情境':`再练「${pending.title}」`,activityId:view.activityId};
  const feedback=(view.feedback??[]).find(f=>f.canRehearse&&f.words?.some(w=>w.review))??(view.feedback??[]).find(f=>f.canRehearse);
  if(feedback)return {kind:'sentence',label:'再练这一句',feedback};
  if(!view.rehearsal&&next&&view.availability?.canStart)return {kind:'next',label:`继续：${next.title}`,activity:next};
  return {kind:'home',label:'回到我的练习'};
}

// Rank only goals that this learner reached. Original evidence stays in the
// overview, while the next action takes later independent speech into account.
export function goalPracticePlan(view) {
  const plan=view.goalPractice;
  if(!plan)return [];
  const goals=view.learningReview?.goals??[];
  return plan.targets.flatMap(target=>{
    const goal=goals.find(g=>g.id===target.goalId);
    if(!goal)return [];
    const current=view.rehearsal?goal.category:target.latest??goal.category;
    const challenge=!!target.variant&&(!!view.rehearsal?.variant||current==='independent');
    const priority=current==='independent'?challenge&&!target.variantIndependent?2:3:
      current==='assisted'?1:0;
    return [{...target,title:goal.title,current,challenge,priority}];
  }).sort((a,b)=>a.priority-b.priority);
}
