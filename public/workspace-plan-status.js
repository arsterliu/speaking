// A saved pause describes the last attempt, not current model availability.
export function planWaitingState(plan) {
  const job=plan?.jobs?.[0];
  if(job?.status!=='waiting_service')return null;
  const modelReady=plan.models?.currentAvailable===true;
  const budgetReady=plan.budget?.remaining>0&&!plan.budget.unresolved&&!plan.budget.running;
  const canResume=modelReady&&budgetReady&&plan.writable&&plan.sourceAvailable&&!job.retryMayInvoke;
  return {
    canResume:!!canResume,
    label:canResume?'模型已就绪，等待继续分析':modelReady?'分析已暂停':'模型分析暂不可用',
    reason:canResume?'可继续处理当前任务，已完成片段会保留。':job.reason,
    needsModelSetup:!modelReady,
  };
}
