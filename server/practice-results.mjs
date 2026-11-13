// Classify from evidence captured at the time of the answer, never from later help.
// Versioned sessions only: legacy records are not retrospectively re-evaluated.
export function completionEvidence(state, goals) {
  return goals.map(goal => {
    const attempts=(state?.attempts??[]).filter(a=>!a.technicalError&&a.goalEvidence?.some(e=>e.goalId===goal.id&&(state?.resultVersion!==1||e.informationComplete===true)));
    const completed=state?.completedGoals?.includes(goal.id)??false;
    const result={id:goal.id,title:goal.labelZh??goal.id,completed,
      evidence:attempts.map(a=>({attemptId:a.id,text:a.transcript,inputMode:a.inputMode})),
      help:(state?.helpHistory??[]).filter(h=>h.target===goal.id).length};
    if(state?.resultVersion!==1)return result;
    const oral=attempts.flatMap(a=>a.inputMode==='audio'?a.goalEvidence.filter(e=>e.goalId===goal.id&&e.informationComplete===true&&e.oralEvidence===true):[]);
    const classified=oral.find(e=>typeof e.unprompted==='boolean'&&Array.isArray(e.helpIds));
    result.resultVersion=1;
    // Text/debug and incomplete historical evidence must never become oral success.
    result.result=completed?(classified?(classified.unprompted&&classified.helpIds.length===0?'independent':'assisted'):'unverified'):
      state.skipped?.includes(goal.id)?'skipped':'incomplete';
    return result;
  });
}
