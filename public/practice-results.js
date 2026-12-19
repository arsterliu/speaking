export const goalResultLabels=Object.freeze({independent:'独立完成',assisted:'求助后完成',skipped:'已跳过',incomplete:'未完成',unverified:'已达成 · 口语待验证'});
export function goalResultLabel(goal) {
  if(goal.resultVersion===1 && goal.result==='assisted' && goal.evidence?.some(item=>item.priorAttemptId))return '追问后补充完成';
  return goal.resultVersion===1&&Object.hasOwn(goalResultLabels,goal.result)?goalResultLabels[goal.result]:goal.completed?'已达成':'未完成';
}
export function goalAnswerParts(goal) {
  const last=goal.evidence?.at(-1);
  const previous=last?.priorAttemptId && goal.evidence.find(item=>item.attemptId===last.priorAttemptId);
  return previous ? [previous,last] : last ? [last] : [];
}
export function goalResultCounts(goals=[]) {
  const counts={independent:0,assisted:0,skipped:0,incomplete:0,unverified:0,legacy:0};
  for(const goal of goals) {
    if(goal.resultVersion===1&&Object.hasOwn(goalResultLabels,goal.result))counts[goal.result]++;
    else counts.legacy++;
  }
  return counts;
}
export function goalResultSummary(counts) {
  return ['independent','assisted','skipped','incomplete'].map(k=>`${k==='assisted'?'引导后完成':goalResultLabels[k]} ${counts[k]??0} 项`)
    .concat(counts.unverified?[`口语待验证 ${counts.unverified} 项`]:[],counts.legacy?[`历史目标 ${counts.legacy} 项（未分类）`]:[]).join(' · ');
}
