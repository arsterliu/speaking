import {requireValue} from './errors.mjs';
import {goalVariation,withGoalVariation} from './goal-variation.mjs';
import {isControlAttempt} from './practice-results.mjs';

// The browser may select a goal, never a prompt, role, answer or assessment rule.
export function validateRetry(retry) {
  const goal=typeof retry?.goalId==='string'&&/^[a-z0-9-]{1,60}$/u.test(retry.goalId);
  const keys=goal?['sessionId','goalId','variantId']:['sessionId','attemptId'];
  requireValue(retry&&typeof retry==='object'&&!Array.isArray(retry)&&Object.keys(retry).every(k=>keys.includes(k))
    &&typeof retry.sessionId==='string'&&(goal?(!Object.hasOwn(retry,'variantId')||typeof retry.variantId==='string'&&/^[a-z0-9-]{1,60}$/u.test(retry.variantId)):typeof retry.attemptId==='string'),
    'INVALID_INPUT','请选择原练习中的一句话或一个目标。');
}

export function matchesRetry(details,retry) {
  return (details?.sourceSessionId??null)===(retry?.sessionId??null)
    &&(details?.sourceAttemptId??null)===(retry?.attemptId??null)
    &&(details?.goalId??null)===(retry?.goalId??null)
    &&(details?.variant?.id??null)===(retry?.variantId??null);
}

// A step is the next prompt, not proof of practice. The history list supplies
// just the attempt metadata plus the saved completion, skip and help evidence.
export function practicedGoalIds(state,goals=[]) {
  const ids=new Set([...(state?.completedGoals??[]),...(state?.skipped??[])]);
  for(const g of goals)if(g.completed||g.result==='skipped'||g.help>0)ids.add(g.id);
  for(const h of state?.helpHistory??[])ids.add(h.target);
  for(const a of state?.attempts??[])if(!a.technicalError&&!isControlAttempt(a)&&['audio','text'].includes(a.inputMode))ids.add(a.target);
  return ids;
}

export function prepareGoalPractice(source,retry,adapter,now) {
  const {goalId,variantId}=retry;
  const state=source.state,ended=['completed','stopped'].includes(source.status)||
    (source.status==='active'&&source.public_view?.expiresAt<=now);
  requireValue(ended&&source.public_view&&!source.public_view.rehearsal&&!state?.rehearsal&&adapter.sceneMode&&
    state?.learnerRoleId===adapter.selectedRoleId&&practicedGoalIds(state).has(goalId),
    'REHEARSAL_UNAVAILABLE','请选择已结束情境中练到的目标。',409);
  const lines=adapter.goalOpening(goalId);
  requireValue(lines?.length,'REHEARSAL_UNAVAILABLE','这个角色没有该目标。',409);
  const variant=variantId?goalVariation(adapter,goalId):null;
  requireValue(!variantId||variant?.id===variantId,'REHEARSAL_UNAVAILABLE','这个目标暂时没有这种情境。',409);
  const opening=variant?withGoalVariation(adapter,goalId,variantId).initialDialogueTurns:lines;
  const context={state:{...adapter.initialState(),step:goalId},dialogueTurns:opening,
    dialogue:opening.at(-1).dialogue,prompt:opening.map(t=>t.text).join('\n')};
  return {context,details:{kind:'goal',goalId,sourceSessionId:source.id,...(variant?{variant}:{})}};
}

// Keep the same goal through retries, help, reload and a fresh service process.
// The normal scene advances to the first unresolved turn, which can be earlier
// in the script. A focused drill must neither do that nor credit earlier goals.
export function focusedCourse(course,details) {
  if(details?.kind!=='goal')return course;
  const {goalId,variant}=details;
  const adapter=variant?withGoalVariation(course,goalId,variant.id):course;
  return {...adapter,actionFor(understanding,state,transcript){
    const decision=adapter.actionFor(understanding,state,transcript);
    if(!decision.informationComplete)decision.next.step=goalId;
    return decision;
  }};
}

export function practiceGoals(goals,details){
  if(details?.kind!=='goal')return goals;
  // Review and reload start from the original lesson, not the isolated task.
  const selected=goals.filter(g=>g.id===details.goalId);
  const title=details.variant?.titleZh;
  return title?selected.map(g=>({...g,labelZh:title})):selected;
}

export function sameLesson(source,view) {
  return source&&!source.rehearsal&&source.versionId&&source.taskId&&source.learnerRoleId&&source.learnerRoleId===view.learnerRoleId
    &&source.versionId===view.versionId&&source.taskId===view.taskId&&source.activityId===view.activityId;
}

const spoke=(record,goalId)=>record.attempts?.some(a=>a.target===goalId&&a.inputMode==='audio'
  &&!a.technicalError&&!isControlAttempt(a));

// Read only the saved classification and linked audio evidence. A sentence
// drill, typed answer or missing record cannot establish a speaking milestone.
export function progressStep(record,goal,stage,result) {
  if(goal?.resultVersion!==1)return;
  const step={sessionId:record.id,stage,result};
  if(!goal.completed){
    if(stage==='lesson'&&result==='skipped')return step;
    if(result==='incomplete'&&spoke(record,goal.id))return step;
    return;
  }
  if(!['independent','assisted'].includes(result))return;
  const evidence=goal.evidence??[],answer=evidence.at(-1);
  if(!answer?.attemptId||answer.inputMode!=='audio')return;
  if(answer.priorAttemptId){
    const first=evidence.at(-2);
    if(result!=='assisted'||first?.attemptId!==answer.priorAttemptId||first.inputMode!=='audio'
      ||first.attemptId===answer.attemptId)return;
    step.followUp=true;
  }
  return step;
}

// The original, first independent answer in each setting and latest result
// are enough to show change. Do not turn repeated tries into a long log.
function milestones(source,goalId,steps,previousId) {
  const goal=source.public_view.completionEvidence?.find(g=>g.id===goalId);
  const initial=progressStep(source,goal,'lesson',goal?.result);
  if(!initial||!steps?.length)return;
  const latest=steps[0],seen=new Set();
  const previous=previousId&&steps.find(s=>s.sessionId===previousId);
  const progress=[initial];
  for(const step of steps.slice(1).reverse()){
    if(step.result!=='independent')continue;
    // Keep the actual earlier answer for a delayed comparison, even if
    // today's independent attempt was made in exactly the same setting.
    if(step!==previous&&(step.stage===previous?.stage||seen.has(step.stage)
      ||latest.result==='independent'&&latest.stage===step.stage))continue;
    seen.add(step.stage);
    progress.push(step);
  }
  return [...progress,latest];
}

// Records are newest first. The task list only needs the latest result.
// A single review additionally gets scoped links, never other transcripts.
export function goalPracticeHistory(records,review) {
  const history=new Map();
  const sources=new Map(records.filter(r=>r.public_view&&!r.public_view.rehearsal).map(r=>[r.id,r]));
  for(const r of records){
    const view=r.public_view,drill=view?.rehearsal;
    if(drill?.kind!=='goal'||!['completed','stopped'].includes(r.status))continue;
    const source=sources.get(drill.sourceSessionId);
    if(!sameLesson(source?.public_view,view)||r.activity_id!==source.activity_id)continue;
    if(review){
      if(source.id!==review.source.id||!review.variants.has(drill.goalId)
        ||drill.variant&&review.variants.get(drill.goalId)?.id!==drill.variant.id)continue;
      // Reading an old drill must not bring later outcomes into that review.
      if(review.through&&r.id!==review.through.id&&!(r.started_at<review.through.started_at))continue;
    }
    const goal=view.completionEvidence?.find(g=>g.id===drill.goalId);
    if(goal?.resultVersion!==1)continue;
    // Older snapshots also set goalAttempted when the only audio was a
    // control. Preserve the original flag if no attempt metadata survives.
    const tried=view.goalAttempted&&(!r.attempts?.length||spoke(r,goal.id));
    const result=r.status==='completed'&&goal.completed&&['independent','assisted'].includes(goal.result)?goal.result:
      !goal.completed&&tried?'incomplete':null;
    if(!result)continue;
    const goals=history.get(drill.sourceSessionId)??new Map();
    const item=goals.get(goal.id)??{};
    if(review){
      const step=progressStep(r,goal,drill.variant?'variant':'repeat',result);
      // A category alone can guide the next action, but must not make an
      // earlier recording look like the latest comparison.
      if(!item.latest)item.steps=step?[step]:[];
      else if(step&&item.steps.length)item.steps.push(step);
    }
    item.latest??=result;
    if(drill.variant&&result==='independent')item.variantIndependent=true;
    goals.set(goal.id,item);
    history.set(drill.sourceSessionId,goals);
  }
  return history;
}

export function goalPracticeOptions(row,view,adapter,records,previousId) {
  if(!adapter.sceneMode||view.status==='active'||view.rehearsal&&view.rehearsal.kind!=='goal')return;
  const sourceSessionId=view.rehearsal?.sourceSessionId??row.id;
  const source=view.rehearsal?records.find(r=>r.id===sourceSessionId):{...row,attempts:row.state?.attempts};
  if(!sameLesson(source?.public_view,view)||source.activity_id!==row.activity_id)return;
  const practiced=practicedGoalIds(row.state);
  const variants=new Map(view.completionEvidence.filter(g=>practiced.has(g.id)).map(g=>[g.id,goalVariation(adapter,g.id)]));
  const history=goalPracticeHistory(records,{source,variants,through:view.rehearsal?row:null}).get(sourceSessionId);
  const targets=Array.from(variants,([goalId,variant])=>{
    const {steps,...summary}=history?.get(goalId)??{};
    const progress=steps?.length&&(!view.rehearsal||steps[0].sessionId===row.id)?milestones(source,goalId,steps,previousId):undefined;
    return {goalId,...summary,...(variant?{variant}:{}),...(progress?{progress}:{})};
  });
  // Empty targets still allow resuming the lesson or returning to its review.
  return {sourceSessionId,targets};
}
