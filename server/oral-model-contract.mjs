import { fault } from './errors.mjs';

// These labels describe the whole utterance, not per-goal completion. Help,
// stop and safety remain separate control actions and cannot complete goals.
export const oralContentIntents = Object.freeze(['answer', 'question', 'uncertain', 'out_of_scope']);

const evidenceWords = text => String(text).replaceAll('’', "'").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
const normalizedEvidence = text => evidenceWords(text).join(' ');

// Question and request overlap for partner-directed elicitation ("May I…?",
// "Please tell me…"). In scenes, full meaning and role checks must also pass;
// narrative descriptions and proposals are not interchangeable with them.
const matchesSpeechAct = (expected, actual, context) => expected === actual
  || context.sceneMode && ['request', 'question'].includes(expected) && ['request', 'question'].includes(actual);

// A configured elliptical choice question is already valid curriculum content.
// Match the entire utterance, not keywords, and only for the current scene goal.
export function configuredChoiceQuestion({text,context}){
  const choice=context.sceneMode&&context.choiceQuestion;
  const goal=choice&&context.goals.find(g=>g.id===choice.goalId&&g.expectedIntent==='question');
  if(!goal||context.completedGoalIds?.includes(goal.id)||!/^[a-z\s.,?!'’-]+$/iu.test(text)||!/^[a-z\s.,?!'’-]+$/iu.test(choice.text))return null;
  const sample=normalizedEvidence(choice.text);
  if(!/^[a-z]+(?: [a-z]+){0,2} or [a-z]+(?: [a-z]+){0,2}$/u.test(sample)
    ||/\b(?:i|you|he|she|we|they|not|no|never|do|does|is|are|can|would|will|want|like)\b/u.test(sample)
    ||normalizedEvidence(text)!==sample)return null;
  const result=verifyOralEvidence({intent:'question',clarifyGoalId:null,goalEvidence:[{goalId:goal.id,evidenceText:text,speechAct:'question',targetExpression:false,meaningComplete:true,rolesConsistent:true}],recognitionRule:'scene-choice-v1'},{text,context});
  return result.goalIds.length?result:null;
}

export function suppressUnavailableClarification(result, context) {
  const goal = context.goals.find(item => item.id === result.clarifyGoalId);
  return goal && !goal.clarification ? { ...result, clarifyGoalId: null } : result;
}

export function verifyOralEvidence(result, { text, context }) {
  const latest = String(text).split(/\b(?:i mean|actually)\b/iu).at(-1);
  const tokens = [...latest.replaceAll('’', "'").matchAll(/[a-z]+(?:'[a-z]+)?/gi)];
  const normalized = tokens.map(token => token[0].toLowerCase());
  const rejectedEvidence = [...(result.rejectedEvidence ?? [])];
  const goalEvidence = (result.goalEvidence ?? []).filter(evidence => {
    const goal = context.goals.find(item => item.id === evidence.goalId);
    const reject = reason => { rejectedEvidence.push({ goalId: evidence.goalId, reason }); return false; };
    const quote = typeof evidence.evidenceText === 'string' ? evidence.evidenceText.trim() : '';
    const quotedWords = evidenceWords(quote);
    let offset = -1;
    for (let index = 0; index <= normalized.length - quotedWords.length; index++) {
      if (quotedWords.length && quotedWords.every((word, position) => normalized[index + position] === word)) offset = index;
    }
    if (!goal || offset < 0) return reject('ungrounded');
    if (!['request', 'proposal', 'question', 'description'].includes(evidence.speechAct)
      || goal.expectedIntent === 'question' && !matchesSpeechAct('question', evidence.speechAct, context)) return reject('speech_act');
    const start = tokens[offset].index;
    const end = tokens[offset + quotedWords.length - 1].index + tokens[offset + quotedWords.length - 1][0].length;
    const prefix = latest.slice(0, start);
    const suffix = latest.slice(end);
    const clause = prefix.split(/[.!?;\n]/u).at(-1) + latest.slice(start, end) + suffix.split(/[.!?;\n]/u)[0];
    const check = goal.completionCheck;
    if(context.sceneMode&&(evidence.meaningComplete!==true||evidence.rolesConsistent!==true))return reject('unconfirmed_meaning');
    if (check && !matchesSpeechAct(check.speechAct, evidence.speechAct, context)) return reject('speech_act');
    if (check && /\b(?:no|not|never|cannot|\w+n't)\b/iu.test(clause)) return reject('negated');
    const continuation = context.pendingGoalId === goal.id && (goal.clarification?.continuationRules ?? [])
      .some(rule => rule.exact && normalizedEvidence(latest) === normalizedEvidence(rule.exact));
    if (check && !continuation) {
      const padded = ` ${normalizedEvidence(quote)} `;
      if (check.concepts.some(concept => !concept.terms.some(term => padded.includes(` ${normalizedEvidence(term)} `))
        && !(context.sceneMode&&Array.isArray(evidence.conceptEvidence)&&evidence.conceptEvidence.some(item=>{
          const quote=typeof item?.evidenceText==='string'?normalizedEvidence(item.evidenceText):'';
          return item?.conceptId===concept.id&&quote&&padded.includes(` ${quote} `);
        })))) return reject('missing_concept');
      if (check.speechAct === 'request' && /^(?:(?:my|our|your|the)\s+)?(?:[a-z']+\s+){1,3}(?:invites|invited|brings|brought|asks|asked|is|are|was|were|has|had)\b/iu.test(normalizedEvidence(clause))) return reject('narrative_request');
    }
    return true;
  });
  const goalIds = goalEvidence.map(evidence => evidence.goalId);
  const noGoalMeaning = !goalIds.length && !result.clarifyGoalId && ['answer', 'question'].includes(result.intent);
  return { ...result, ...(noGoalMeaning && result.meaningUnderstood === undefined ? { meaningUnderstood: true } : {}),
    intent: noGoalMeaning ? 'uncertain' : result.intent,
    goalIds, goalEvidence, targetExpression: goalEvidence.length > 0 && goalEvidence.every(evidence => evidence.targetExpression), rejectedEvidence };
}

export function suppressResolvedDestinationClarification(result, { text, context }) {
  if (context.taskType !== 'invite' || !result.clarifyGoalId) return result;
  const goal = context.goals.find(item => item.id === result.clarifyGoalId && item.clarification);
  const request = String(text).match(/\b(?:invite|bring|ask)\b[\s\S]*?\b(?:friends?|them)\b([\s\S]*)/iu);
  if (!goal || !request) return result;
  const tail = request[1].replace(/[.!?,]/gu, ' ').toLowerCase().trim();
  const explicitDestination = /^(?:to|at)\s+(?:(?:my|our|your|the|a|an)\s+)?(?!(?:come|join|have|be|visit|do|my|our|your|the|a|an)\b)[a-z]+/iu.test(tail);
  const configuredDestination = (goal.clarification.continuationRules ?? []).some(rule => rule.exact && ` ${tail} `.includes(` ${rule.exact.toLowerCase().trim()} `));
  return explicitDestination || configuredDestination ? { ...result, clarifyGoalId: null } : result;
}

export function requireOralContract(condition, stage, result, context) {
  if (condition) return;
  const ids = Array.isArray(result.goalIds) ? result.goalIds : Array.isArray(result.goalEvidence) ? result.goalEvidence.map(item => item?.goalId) : [];
  const allowed = new Set(context.goals.map(goal => goal.id));
  const error = fault('PROVIDER_INVALID', '口语服务的判定格式未通过检查，请重试；不会记为语言错误。', 502);
  error.diagnostic = {
    stage, intent: ['answer', 'question', 'uncertain', 'help', 'stop', 'safety', 'out_of_scope'].includes(result.intent) ? result.intent : 'invalid',
    knownGoalIds: ids.filter(id => allowed.has(id)).slice(0, 20), unknownGoalCount: ids.filter(id => !allowed.has(id)).length,
    clarificationState: result.clarifyGoalId === null ? 'none' : allowed.has(result.clarifyGoalId) ? 'known-goal' : typeof result.clarifyGoalId === 'string' ? 'unknown' : 'invalid',
    clarificationDuplicatesEvidence: ids.includes(result.clarifyGoalId),
    evidenceTypes: Array.isArray(result.goalEvidence) ? result.goalEvidence.slice(0, 20).map(item => typeof item?.targetExpression) : [],
    fieldTypes: Object.fromEntries(['intent', 'goalIds', 'goalEvidence', 'targetExpression', 'clarifyGoalId'].map(key => [key, result[key] === null ? 'null' : Array.isArray(result[key]) ? 'array' : typeof result[key]]))
  };
  throw error;
}

export function oralReplyInput(input) {
  const context = value => value && {
    taskId: value.taskId, taskType: value.taskType, phase: value.phase,
    learnerRoleZh: value.learnerRoleZh, partnerRoleZh: value.partnerRoleZh, vocabulary: value.vocabulary
  };
  return { text: input.text, action: input.action, current: context(input.current), next: context(input.next), candidate: input.candidate };
}
