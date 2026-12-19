// Classify only the saved intent. Dialogue about giving or receiving help
// can be a genuine answer, even if its transcript contains the word "help".
export function isControlAttempt(attempt) {
  return ['help','stop','safety'].includes(attempt.understanding?.intent);
}

// Only an explicit link to the immediately preceding partial answer can
// contribute a second recording. Never infer a pair from words or proximity.
function pairedAnswer(previous, answer, proof) {
  return previous?.id && previous.id === proof.priorAttemptId && answer.id !== previous.id
    && previous.target === proof.goalId && answer.target === proof.goalId
    && previous.informationComplete === false && previous.response?.recovery?.kind === 'scene_follow_up'
    && [previous,answer].every(a => !a.technicalError && !isControlAttempt(a)
      && ['text','audio'].includes(a.inputMode) && typeof a.transcript === 'string' && a.transcript.trim());
}

const excerpt = a => ({attemptId:a.id,text:a.transcript,inputMode:a.inputMode});

// Classify from evidence captured at the time of the answer, never from later help.
// Versioned sessions only: legacy records are not retrospectively re-evaluated.
export function completionEvidence(state, goals) {
  return goals.map(goal => {
    const attempts=state?.attempts??[], evidence=[];
    let classified;
    for(const [index,attempt] of attempts.entries()){
      if(attempt.technicalError)continue;
      const proof=attempt.goalEvidence?.find(e=>e.goalId===goal.id&&(state?.resultVersion!==1||e.informationComplete===true));
      if(!proof)continue;
      const paired=Object.hasOwn(proof,'priorAttemptId'),previous=attempts[index-1];
      if(paired){
        if(!pairedAnswer(previous,attempt,proof))continue;
        evidence.push(excerpt(previous));
      }
      evidence.push({...excerpt(attempt),...(paired?{priorAttemptId:previous.id}:{})});
      if(!classified&&attempt.inputMode==='audio'&&(!paired||previous.inputMode==='audio')&&proof.oralEvidence===true
        &&typeof proof.unprompted==='boolean'&&Array.isArray(proof.helpIds))
        classified=!paired&&proof.unprompted&&!proof.helpIds.length?'independent':'assisted';
    }
    const completed=state?.completedGoals?.includes(goal.id)??false;
    const result={id:goal.id,title:goal.labelZh??goal.id,completed,
      evidence,
      help:(state?.helpHistory??[]).filter(h=>h.target===goal.id).length};
    if(state?.resultVersion!==1)return result;
    result.resultVersion=1;
    // Text/debug and incomplete historical evidence must never become oral success.
    result.result=completed?(classified??'unverified'):
      state.skipped?.includes(goal.id)?'skipped':'incomplete';
    return result;
  });
}
