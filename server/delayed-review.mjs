import {sameLesson,progressStep} from './goal-practice.mjs';
import {isControlAttempt} from './practice-results.mjs';

// A product interval, measured in elapsed time, not a local calendar change.
const day=24*60*60*1000;
const started=r=>new Date(r.startedAt??r.started_at).getTime();

// Only the server's saved decisions and attempt metadata are used. Never infer
// recall from similar sentences, replay, pronunciation scores or time on page.
function observation(record,goal) {
  const answers=record.attempts?.filter(a=>a.target===goal.id&&a.inputMode==='audio'
    &&!a.technicalError&&!isControlAttempt(a))??[];
  if(!answers.length)return;
  const result=goal.completed?goal.result:'incomplete';
  if(!progressStep(record,goal,'repeat',result))return;
  if(!goal.completed)return {result};
  const answer=answers.find(a=>a.id===goal.evidence.at(-1).attemptId);
  if(!answer||!Number.isSafeInteger(answer.occurredAt)||answer.occurredAt<started(record))return;
  return {result,at:answer.occurredAt,first:answers.length===1};
}

// Both session queries return newest first, scoped to one tenant and student.
// Keep a single state per assigned goal, including across repeated whole lessons.
// A clean delayed answer retires the reminder until the student struggles again.
export function delayedPractice(records,now) {
  const goals=new Map(),results=new Map();
  const originals=new Map(records.filter(r=>r.public_view&&!r.public_view.rehearsal).map(r=>[r.id,r]));
  for(let i=records.length-1;i>=0;i--){
    const record=records[i],view=record.public_view,drill=view?.rehearsal;
    const expired=record.status==='active'&&view?.expiresAt!=null&&view.expiresAt<=now;
    if(!view?.learnerRoleId||!expired&&!['completed','stopped'].includes(record.status))continue;
    const {taskId,activityId,versionId,learnerRoleId:roleId}=view;
    const keyFor=id=>JSON.stringify([taskId,activityId,versionId,roleId,id]);
    // A sentence can come from another drill. It only refreshes the clock
    // for a goal already on file and can never create a review or a pass.
    if(drill&&drill.kind!=='goal'){
      for(const attempt of record.attempts??[]){
        const previous=goals.get(keyFor(attempt.target));
        if(previous?.at&&!attempt.technicalError&&!isControlAttempt(attempt)&&attempt.occurredAt>previous.at)
          previous.at=attempt.occurredAt;
      }
      continue;
    }
    const source=drill?originals.get(drill.sourceSessionId):record;
    if(!sameLesson(source?.public_view,view)||source.activity_id!==record.activity_id)continue;
    for(const goal of view.completionEvidence??[]){
      if(goal.resultVersion!==1||drill?.kind==='goal'&&drill.goalId!==goal.id)continue;
      const original=source.public_view.completionEvidence?.find(g=>g.id===goal.id);
      if(!original)continue;
      const key=keyFor(goal.id);
      const previous=goals.get(key);
      const answer=observation(record,goal);
      if(!answer){
        // Seeing help and leaving or typing refreshes the words.
        // A blank exit or ASR failure does not.
        if(previous?.at&&(goal.help>0||record.attempts?.some(a=>a.target===goal.id&&!a.technicalError&&!isControlAttempt(a)))){
          const end=new Date(record.updatedAt).getTime();
          if(end>previous.at)previous.at=end;
        }
        continue;
      }
      const days=previous?.at?Math.floor((started(record)-previous.at)/day):0;
      const independent=answer.result==='independent';
      if(days>=1&&drill)results.set(record.id,{days,result:independent&&!answer.first?'retried':answer.result,
        previousId:previous.recordId});
      if(!independent){
        goals.set(key,{});
      }else if(days>=1&&answer.first){
        goals.delete(key);
      }else if(previous||!answer.first){
        goals.set(key,{taskId,activityId,versionId,roleId,sessionId:source.id,recordId:record.id,
          goalId:goal.id,title:original.title,at:answer.at});
      }
    }
  }
  const due=[...goals.values()].filter(g=>g.at&&now-g.at>=day).sort((a,b)=>a.at-b.at);
  return {due,results};
}

export function availableReviews(records,tasks,now) {
  const {due}=delayedPractice(records,now);
  return due.flatMap(({versionId,at,recordId,...goal})=>{
    const task=tasks.find(t=>t.id===goal.taskId);
    if(!task?.availability.canStart||!task.recipientActive||task.status!=='active'||task.courseStatus!=='active'
      ||task.classStatus!=='active'||task.enrollmentStatus!=='active'||task.dueAt&&new Date(task.dueAt).getTime()<=now)return [];
    const activity=task.progress.activities.find(a=>a.id===goal.activityId&&a.versionId===versionId);
    if(!activity?.ready||activity.activeSessionId||!activity.roles?.some(r=>r.id===goal.roleId))return [];
    return [{...goal,days:Math.floor((now-at)/day),practicedAt:new Date(at).toISOString()}];
  });
}
