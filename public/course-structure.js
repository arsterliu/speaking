// A teaching activity is a stage inside a complete lesson scene. Persisted
// activityId continues to identify the existing runtime package.
export function teachingActivities(pkg, roleId) {
  if (pkg?.schemaVersion !== 'oral-scene-package-v1') return [];
  return pkg.stages.map(s => ({id:s.id,title:s.titleZh,context:s.contextZh,turnIds:pkg.turns.filter(t=>t.stageId===s.id).map(t=>t.id),
    goals:pkg.turns.filter(t=>t.stageId===s.id&&t.goal&&(!roleId||t.speakerRoleId===roleId)).map(t=>({id:t.id,title:t.goal.labelZh}))}));
}
export function revisionScopes(proposal,current={}) {
  const scenes=proposal?.activities??[];
  return [['','本课时全部内容'],...scenes.flatMap(a=>[
    ...(scenes.length>1||a.package?.schemaVersion!=='oral-scene-package-v1'||current.targetActivity===a.id&&!current.targetStage?[[a.id,`完整情境：${a.title}（不含课时设置）`]]:[]),
    ...teachingActivities(a.package).map((s,i)=>[`${a.id}::${s.id}`,`${scenes.length>1?a.title+' / ':''}活动 ${i+1}：${s.title}`])])];
}
export const revisionScopeValue = (activityId,stageId) => stageId?`${activityId}::${stageId}`:activityId??'';
export function revisionScopeRequest(value='') {
  const [activityId,stageId]=value.split('::');
  return {targetActivity:activityId||null,targetStage:stageId||null};
}
export function teachingProgress(pkg,view) {
  const roleId=view.learnerRoleId??view.roleCast?.learner?.id;
  if(!pkg?.roles?.some(r=>r.id===roleId&&r.playable))return {};
  let activities=teachingActivities(pkg,roleId);
  if(view.rehearsal?.kind==='goal'){
    activities=activities.map(a=>({...a,goals:a.goals.filter(g=>g.id===view.rehearsal.goalId)})).filter(a=>a.goals.length);
    const variant=view.rehearsal.variant;
    if(variant?.titleZh)activities=activities.map(a=>({...a,title:'换情境练习',context:variant.contextZh,
      turnIds:[view.rehearsal.goalId],goals:a.goals.map(g=>({...g,title:variant.titleZh}))}));
  }
  if(!activities.length)return {};
  const completed=new Set(view.completedGoals??(view.completionEvidence??[]).filter(g=>g.completed).map(g=>g.id));
  const skipped=new Set(view.skipped??[]);
  return {teachingActivities:activities.map(a=>({...a,goals:a.goals.map(g=>({...g,completed:completed.has(g.id),skipped:skipped.has(g.id)}))})),
    currentTeachingActivityId:activities.find(a=>a.goals.some(g=>g.id===view.step))?.id??null};
}
export function teachingGoalLabel(view,goal) {
  const activity=view.teachingActivities?.find(a=>a.goals.some(g=>g.id===goal.id));
  return activity?`${activity.title} · ${goal.title}`:goal.title;
}
