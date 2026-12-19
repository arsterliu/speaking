import {partnerQuestion} from './scene-follow-up.mjs';

const words = text => String(text).replaceAll('’', "'").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
const recoveryVocabulary = words("I'm listening. Could you say that another way? Sorry, hello hi okay thanks thank you yes no let's keep talking tell me more about it sounds good nice great please can we and or the a an is are at in to your our my now together");

export const recoveryTexts = Object.freeze({
  preview_limit: '本次演练的服务调用额度已用完，已有记录已保留。请返回预演记录，开始新的演练。',
  meaning_unclear: 'Could you say that another way?',
  conversation: "I'm listening.",
  recognition_language: '本次语音被识别为中文，暂未确认英语表达。如果你刚才说的是英语，请再录一次；也可以先查看提示。',
  recognition_failed: '刚才没有识别出你说的话。请再录一次，不算答错。',
  recognition_service: '刚才这段暂时没接收到，请稍后再说一次。',
  service_error: '系统暂时未能完成判断，请稍后重试。这不表示你说错了。',
  response_service: '回应暂时没准备好，可以继续说，也可以稍后再试。',
  audio_service: '这句语音暂时没准备好，可以先看文字继续说。'
});

export function recoveryFor({ technicalError, stage, understanding = {}, action = {},inputMode,transcript,practiceLanguage,context } = {}) {
  if (technicalError) {
    if (technicalError === 'PREVIEW_LIMIT') return {kind:'preview_limit',speaker:'system',text:recoveryTexts.preview_limit};
    const recognition = stage === 'transcribe' && technicalError === 'ASR_UNCERTAIN';
    return { kind: recognition ? 'recognition_failed' : 'service_error', speaker: 'system',
      text: recognition ? recoveryTexts.recognition_failed : stage === 'transcribe' ? recoveryTexts.recognition_service : recoveryTexts.service_error };
  }
  if (action.type === 'clarification') return { kind: 'missing_information', speaker: 'partner', text: action.baseline };
  if (!['uncertain', 'out_of_scope'].includes(action.type)) return null;
  if(inputMode==='audio'&&practiceLanguage==='English'&&/[\u3400-\u9fff]/u.test(transcript??'')&&!/[a-z]/iu.test(transcript??''))return {kind:'recognition_language',speaker:'system',text:recoveryTexts.recognition_language};
  if(context?.sceneMode){
    const goal=context.goals.find(g=>!context.completedGoalIds?.includes(g.id));
    if(goal){
      const partial = understanding.followUp;
      const question = partnerQuestion(partial);
      if (!context.followUp && question && partial.goalId === goal.id && !understanding.goalIds?.length)
        return {kind:'scene_follow_up', speaker:'partner', text:question};
      const meaning=goal.meaningZh.trim();
      return {kind:'goal_unconfirmed',speaker:'system',text:`这句话尚未确认完成当前沟通目标：${meaning}${/[。！？.!?]$/u.test(meaning)?'':'。'}可以换一种说法，或查看提示后继续。`};
    }
  }
  const understood = understanding.meaningUnderstood === true || ['answer', 'question', 'out_of_scope'].includes(understanding.intent);
  const kind = understood ? 'conversation' : 'meaning_unclear';
  return { kind, speaker: 'partner', text: recoveryTexts[kind] };
}

export function recoveryContext(curriculum, state) {
  const context = curriculum.context?.(state) ?? {
    partnerRoleZh: '水果小伙伴', learnerRoleZh: '一起选水果的伙伴',
    contextZh: '一起说说水果喜好并选择共同喜欢的水果。',
    facts: Object.entries(curriculum.course.robot ?? {}).map(([fruit, preference]) => ({ textEn: `I ${preference ? 'like' : "don't like"} ${fruit}.`, certainty: 'explicit' }))
  };
  return {
    partnerRoleZh: context.partnerRoleZh, learnerRoleZh: context.learnerRoleZh, contextZh: context.contextZh,
    phase: context.phase, vocabulary: [...new Set([...(context.vocabulary ?? curriculum.course.vocabulary ?? []), ...recoveryVocabulary])],
    facts: (context.facts ?? []).map(fact => ({ textEn: fact.textEn, certainty: fact.certainty })),
    pendingGoals: (context.goals ?? []).filter(goal => !(state.completedGoals ?? []).includes(goal.id) && !(state.skipped ?? []).includes(goal.id))
      .map(goal => ({ labelZh: goal.labelZh, meaningZh: goal.meaningZh }))
  };
}

export function checkRecoveryCandidate(text, { text: learnerText, context, curriculum, state }) {
  const reject = reason => ({ ok: false, reason });
  if (typeof text !== 'string' || !text.trim() || text.length > 350 || /[^a-z\s'’.,?!-]/iu.test(text)) return reject('recovery_format');
  const tokens = words(text);
  if (!tokens.length || tokens.length > 30 || (text.match(/[.!?]+/gu) ?? []).length > 2 || (text.match(/\?/gu) ?? []).length > 1) return reject('recovery_length');
  if (tokens.some(token => !context.vocabulary.includes(token))) return reject('recovery_vocabulary');
  if (/\b(?:wrong|correct|score|completed|finished|skip|hint|password|repeat|will)\b/iu.test(text)) return reject('recovery_instruction');
  const normalized = value => words(value).join(' ');
  if (words(learnerText).length >= 3 && normalized(text).includes(normalized(learnerText))) return reject('learner_echo');
  const goals = curriculum.context?.(state)?.goals ?? [];
  if (goals.some(goal => !(state.completedGoals ?? []).includes(goal.id) && typeof goal.help?.example === 'string'
    && normalized(text).includes(normalized(goal.help.example)))) return reject('unsolicited_example');
  return { ok: true, reason: 'conversation-recovery-v1' };
}
