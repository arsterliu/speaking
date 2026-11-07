import { requireValue } from './errors.mjs';
import { automaticAssessmentReference } from './institution-pronunciation.mjs';

// Store only curriculum state needed to repeat a turn, never audio or prior transcripts.
export function capturePracticeContext(state,adapter) {
  const fields=Object.keys(adapter.initialState()).filter(key=>!['attempts','helpHistory'].includes(key));
  return {state:Object.fromEntries(fields.filter(key=>Object.hasOwn(state,key)).map(key=>[key,structuredClone(state[key])])),prompt:state.response?.text??adapter.start,
    ...(state.response?.dialogue?{dialogue:structuredClone(state.response.dialogue)}:{}),...(state.response?.dialogueTurns?{dialogueTurns:structuredClone(state.response.dialogueTurns)}:{})};
}
export function prepareRehearsal(source,attemptId,adapter,feedback) {
  const attempt=source.state?.attempts?.find(item=>item.id===attemptId);
  requireValue(attempt&&automaticAssessmentReference(attempt)!==null&&feedback?.status==='succeeded','REHEARSAL_UNAVAILABLE','这句暂不可单独复练，可以返回任务重新练习。',409);
  let context=attempt.practiceContext;
  // Older fruit records predate context capture. Recover only the known fruit task;
  // other legacy courses must use whole-task practice rather than guessed context.
  if(!context&&source.definition.kind==='fruit'&&['apples','bananas','ask','choose'].includes(attempt.target)) {
    const state=adapter.initialState();state.step=attempt.target;
    if(state.step==='choose')state.preferences=structuredClone(source.state.preferences);
    if(state.step==='ask')state.asked=['apples','bananas'].filter(f=>f!==attempt.understanding.fruit);
    context={state,prompt:{apples:'Do you like apples?',bananas:'Do you like bananas?',ask:'Your turn! Ask me about apples and bananas.',choose:'Now choose our fruit!'}[state.step]};
  }
  requireValue(context?.state&&typeof context.prompt==='string','REHEARSAL_UNAVAILABLE','这份历史记录没有保留单句情境，请返回任务重新练习。',409);
  return {context:structuredClone(context),details:{sourceSessionId:source.id,sourceAttemptId:attemptId,referenceText:feedback.referenceText,
    words:feedback.words.filter(word=>word.review).map(word=>word.word)}};
}
