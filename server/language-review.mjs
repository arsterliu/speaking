import { requireValue } from './errors.mjs';

export const reviewPolicy = 'end-language-review-v2';
const normalize = text => String(text).replaceAll('’', "'").replace(/\s+/gu, ' ').trim();
const invalid = condition => requireValue(condition, 'PROVIDER_INVALID', '表达建议尚未通过检查。', 502);
const expressionWords = text => normalize(text).toLowerCase().match(/[a-z]+(?:'[a-z]+)*|\d+/gu) ?? [];

function resolvedSelfRepair(text, item) {
  const original = expressionWords(item.original);
  const better = expressionWords(item.better);
  if (better.length < 2) return false;
  const words = expressionWords(text);
  let lastOriginal = -1;
  for (let offset = 0; offset <= words.length - original.length; offset++) {
    if (original.every((word, index) => word === words[offset + index])) lastOriginal = offset;
  }
  let offset = 0;
  for (const clause of text.split(/[.!?;\n]+/u)) {
    const clauseWords = expressionWords(clause);
    if (offset > lastOriginal && lastOriginal >= 0 && clauseWords.length === better.length
      && better.every((word, index) => word === clauseWords[index])) return true;
    offset += clauseWords.length;
  }
  return false;
}

export function finalExpression(text) {
  const markers = [...String(text).matchAll(/\b(?:i mean|actually|oh no|sorry)\b/giu)];
  const last = markers.at(-1);
  return normalize(last ? text.slice(last.index + last[0].length) : text);
}

export function reviewInput(session, curriculum) {
  const eligible = (session.attempts ?? []).filter(attempt => !attempt.technicalError && typeof attempt.transcript === 'string'
    && /[a-z]/iu.test(attempt.transcript) && attempt.transcript.length <= 2000);
  const attempts = [];
  const tasks=curriculum.definition?.tasks??[];
  const roles=curriculum.sceneDefinition?.roles??curriculum.definition?.rolePlan?.roles??[];
  const learner=roles.find(r=>r.id===(session.learnerRoleId??curriculum.definition?.rolePlan?.learnerRoleId));
  let size = 0;
  for (const attempt of eligible.toReversed()) {
    const text = finalExpression(attempt.transcript);
    if (!text || size + text.length > 8000 || attempts.length >= 20) continue;
    const task=tasks.find(t=>t.goals?.some(g=>g.id===attempt.target)),goal=task?.goals.find(g=>g.id===attempt.target);
    attempts.unshift({ id: attempt.id, text, inputMode: attempt.inputMode,
      ...(attempt.dialogue?{dialogue:attempt.dialogue}:{}),...(goal?{goal:{labelZh:goal.labelZh,meaningZh:goal.meaningZh},partnerPrompt:task.entryText}:{}),
      // Names in automatic transcripts can be wrong. They are not spelling
      // corrections or proof that the learner used the wrong person's name.
      transcriptSource:attempt.inputMode==='audio'?'asr-unverified':'typed'});
    size += text.length;
  }
  return { attempts, partial: attempts.length < eligible.length, context: {
    title: curriculum.course.title,
    ...(learner?{learnerRole:{id:learner.id,nameZh:learner.nameZh,relationshipZh:learner.relationshipZh}}:{}),
    ...(roles.length?{roles:roles.map(r=>({id:r.id,nameZh:r.nameZh,relationshipZh:r.relationshipZh}))}:{}),
    learningGoals: curriculum.reviewContext?.() ?? Object.entries(curriculum.course.instructions ?? {}).filter(([key]) => key !== 'done').map(([, text]) => text)
  } };
}

export function validateReview(result, input) {
  invalid(result && Array.isArray(result.items) && result.items.length <= 3 && Object.keys(result).every(key => key === 'items'));
  const seen = new Set();
  return result.items.map(item => {
    invalid(item && typeof item === 'object' && Object.keys(item).length === 5
      && Object.keys(item).every(key => ['attemptId', 'kind', 'original', 'better', 'explanationZh'].includes(key))
      && ['correction', 'natural'].includes(item.kind));
    const attempt = input.attempts.find(attempt => attempt.id === item.attemptId);
    const english = text => typeof text === 'string' && text.trim().length > 0 && text.length <= 240 && /[a-z]/iu.test(text) && !/[<>\u3400-\u9fff]/u.test(text);
    invalid(attempt && english(item.original) && normalize(attempt.text).includes(normalize(item.original)) && english(item.better)
      && normalize(item.original) !== normalize(item.better)
      && typeof item.explanationZh === 'string' && item.explanationZh.trim().length > 0 && item.explanationZh.length <= 160
      && /[\u3400-\u9fff]/u.test(item.explanationZh)
      && !/笨|太差|很差|扣分|评分|分数|发音|口音|<[a-z]/iu.test(item.explanationZh));
    const negative = text => /\b(?:no|not|never|cannot|\w+n't)\b/iu.test(normalize(text));
    invalid(negative(item.original) === negative(item.better));
    const key = normalize(item.original).toLowerCase();
    invalid(!seen.has(key));
    seen.add(key);
    return { attemptId: item.attemptId, kind: item.kind, original: normalize(item.original), better: normalize(item.better), explanationZh: item.explanationZh.trim(), inputMode: attempt.inputMode };
  }).filter(item => !resolvedSelfRepair(input.attempts.find(attempt => attempt.id === item.attemptId).text, item));
}

export function validateCheckedReview(result, items) {
  invalid(result && Array.isArray(result.decisions) && result.decisions.length === items.length
    && Object.keys(result).every(key => key === 'decisions'));
  const seen = new Set();
  for (const decision of result.decisions) {
    invalid(decision && typeof decision === 'object' && Object.keys(decision).length === 3
      && Object.keys(decision).every(key => ['index', 'decision', 'reason'].includes(key))
      && Number.isInteger(decision.index) && decision.index >= 0 && decision.index < items.length && !seen.has(decision.index)
      && ['accept', 'reject'].includes(decision.decision));
    seen.add(decision.index);
    if (decision.decision === 'accept') {
      invalid(decision.reason === (items[decision.index].kind === 'correction' ? 'grammar_correction' : 'natural_expression'));
    } else {
      invalid(['self_repaired', 'already_appropriate', 'meaning_changed', 'unsupported', 'uncertain'].includes(decision.reason));
    }
  }
  return items.filter((item, index) => result.decisions.some(decision => decision.index === index && decision.decision === 'accept'));
}
