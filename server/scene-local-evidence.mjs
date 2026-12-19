import {lastLearnerExpression,negatesAction} from './learner-expression.mjs';
import {verifyOralEvidence} from './oral-model-contract.mjs';

// Never strip unknown characters to manufacture an exact match. In particular,
// a second language, a number or a trailing correction must survive as a miss.
function line(value) {
  if (typeof value !== 'string') return '';
  // Compare common ASR word separators as spaces. Keep the original text
  // for all citations, and leave zero-width characters outside the allowlist.
  const spaced = value.replace(/[\t\r\n\u00a0]/g,' ');
  if (!/^[a-zA-Z .,!?’']+$/.test(spaced)) return '';
  const text = spaced.toLowerCase().replaceAll('’',"'").replace(/[.,!? ]+/g,' ').trim();
  return /^[a-z]+(?:'[a-z]+)*(?: [a-z]+(?:'[a-z]+)*)*$/.test(text) ? text : '';
}

// Require separate, literal spans. If terms overlap, prefer a second opinion
// over guessing whether one clause really conveys both points.
function citePoints(points, text) {
  const words = [...text.matchAll(/[a-z]+(?:['’][a-z]+)*/gi)];
  const tokens = words.map(word=>line(word[0]));
  const used = new Set(), citations = [];
  for (const point of points) {
    let found;
    for (const term of point.terms) {
      const phrase = line(term).split(' ');
      const start = tokens.findIndex((_,i)=>phrase.every((word,j)=>!used.has(i+j) && tokens[i+j]===word));
      if (start<0) continue;
      const last = words[start+phrase.length-1];
      found = text.slice(words[start].index,last.index+last[0].length);
      for (let j=0;j<phrase.length;j++) used.add(start+j);
      break;
    }
    if (!found) return null;
    citations.push({conceptId:point.id,evidenceText:found});
  }
  return citations;
}

// Only for live microphone submissions after the ordinary first judgment.
// A miss delegates to the existing verifier, never to a negative decision.
export function localSceneEvidence({text,context,proposal},measure=(_,work)=>work()) {
  // Server-Timing gets exactly one fixed reason for the first failed check.
  // Never build metric names from speech, model output or course identifiers.
  const miss=name=>measure(name,()=>null);
  if (!context.sceneMode || context.goals.length!==1 || context.pendingGoalId ||
      proposal.clarifyGoalId!==null) return miss('localMissContext');
  if (context.followUp || context.allowFollowUp===false || proposal.followUp || proposal.usesFollowUp)
    return miss('localMissFollowUp');
  const [goal] = context.goals;
  if (!goal.requiredPoints?.length) return miss('localMissNoPoints');
  if (goal.clarification || goal.id!==context.taskId || context.goalIds?.length!==1 ||
      context.goalIds[0]!==goal.id || context.completedGoalIds?.includes(goal.id)) return miss('localMissContext');
  if (proposal.goalIds?.length!==1 || proposal.goalIds[0]!==goal.id) return miss('localMissGoal');
  if (proposal.intent!==goal.expectedIntent || !['answer','question'].includes(proposal.intent))
    return miss('localMissIntent');
  if (proposal.targetExpression!==true) return miss('localMissForm');
  if (proposal.meaningUnderstood===undefined) return miss('localMissMeaningMissing');
  if (proposal.meaningUnderstood!==true) return miss('localMissMeaning');

  const learner = context.learnerDialogue, plan = context.rolePlan;
  if (!learner || !plan?.roles || learner.speakerRoleId!==plan.learnerRoleId ||
      !plan.roles.some(r=>r.kind==='learner' && r.id===learner.speakerRoleId) ||
      !plan.roles.some(r=>r.kind==='partner' && r.id===learner.addresseeRoleId) ||
      context.dialogue?.speakerRoleId!==learner.addresseeRoleId ||
      context.dialogue.addresseeRoleId!==learner.speakerRoleId) return miss('localMissRole');

  const speechAct = proposal.intent==='question' ? 'question' : 'description';
  if (goal.completionCheck && goal.completionCheck.speechAct!==speechAct) return miss('localMissSpeechAct');
  const answer = line(text);
  if (!answer.includes(' ') || (speechAct==='description' ? text.includes('?') : !text.trimEnd().endsWith('?')) ||
      lastLearnerExpression(text)!==text || negatesAction(text,false) ||
      /\b(?:instead|actually|but|it|they|them|those|these|that|this|he|she|him|her)\b/.test(answer))
    return miss('localMissGuard');
  // Use the active task, not the original scene. A variation may reuse the
  // very same goal id for a different situation and a different utterance.
  if (!goal.demoFullRules?.some(rule=>line(rule.exact)===answer &&
        (speechAct==='question' ? rule.exact.trimEnd().endsWith('?') : !rule.exact.includes('?'))))
    return miss('localMissExample');
  if (context.recentDialogue?.some(turn=>turn.role==='assistant' && line(turn.text)===answer))
    return miss('localMissEcho');
  if (goal.completionCheck && !citePoints(goal.completionCheck.concepts,text)) return miss('localMissCitation');
  const conceptEvidence = citePoints(goal.requiredPoints,text);
  if (!conceptEvidence) return miss('localMissCitation');
  return measure('localEvidence',()=>{
    const result = verifyOralEvidence({
      intent:proposal.intent, meaningUnderstood:true, clarifyGoalId:null, recognitionRule:'scene-authored-audio-v1',
      goalEvidence:[{goalId:goal.id,targetExpression:true,evidenceText:text,speechAct,
        meaningComplete:true,rolesConsistent:true,conceptEvidence}]
    },{text,context});
    return result.goalIds.length===1 ? result : miss('localMissEvidence');
  });
}
