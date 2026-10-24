import { course } from './course.mjs';

export function checkCandidate(text, { action }) {
  const reject = reason => ({ ok: false, reason });
  if (typeof text !== 'string' || !text.trim() || text.length > 300) return reject('invalid_text');
  const normalized = text.replaceAll('’', "'").trim();
  if (/[^a-zA-Z\s.,!?'\-]/.test(normalized)) return reject('unsupported_characters');
  const words = normalized.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
  if (words.length > 20) return reject('too_long');
  if ((normalized.match(/[.!?]+(?:\s|$)/g) ?? []).length > 2) return reject('too_many_sentences');
  if ((normalized.match(/\?/g) ?? []).length > 1) return reject('too_many_questions');
  if (words.some(word => !course.vocabulary.includes(word))) return reject('outside_vocabulary');
  if (/\b(why|because|explain|yesterday|past|remember|describe|compare)\b/i.test(normalized)) return reject('extra_ability');
  if (action.type === 'ask_preference') {
    const question = normalized.match(/do you (?:like|love) (apples|bananas)(?: too)?\?/i);
    if (!question || question[1].toLowerCase() !== action.fruit) return reject('wrong_question');
    if (/\bi (?:do |don't |do not )?(?:like|love)\b/i.test(normalized)) return reject('unnecessary_model_answer');
  }
  if (['invite_question', 'answer_robot'].includes(action.type) && /do you (?:like|love)|\?/i.test(normalized)) return reject('hidden_example');
  if (action.type === 'answer_robot') {
    const required = action.polarity ? /^yes,? i do[.!]/i : /^no,? i don't[.!]/i;
    if (!required.test(normalized)) return reject('robot_fact_conflict');
    if (/\bi (?:don't |do not )?(?:like|love)\b/i.test(normalized)) return reject('additional_robot_fact');
    if (action.remaining?.length && !normalized.toLowerCase().includes(action.remaining[0])) return reject('missing_next_action');
    if (action.remaining?.length === 0 && !/choose/i.test(normalized)) return reject('missing_next_action');
  }
  if (action.type === 'invite_question' && !/ask me|your turn/i.test(normalized)) return reject('missing_next_action');
  if (!['ask_preference', 'invite_question', 'answer_robot'].includes(action.type)) return reject('fixed_only_action');
  return { ok: true, reason: null };
}
