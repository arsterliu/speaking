export const course = Object.freeze({
  id: 'fruit-picnic', version: 'fruit-v1-development', title: '和小橙一起选水果',
  description: '说说你喜欢什么，再问问小橙，一起选出野餐的水果。',
  reviewStatus: 'development-unreviewed', robot: { apples: true, bananas: false },
  steps: ['apples', 'bananas', 'ask', 'choose'],
  vocabulary: "i you we do don't like love apples bananas apple banana yes no and or are nice great too your turn ask me about now choose fruit both thanks thank let's together have a picnic that sounds good okay ok not please can us for our some then the what would is it".split(' '),
  instructions: {
    apples: '告诉小橙，你喜不喜欢苹果。', bananas: '再说说你喜不喜欢香蕉。',
    ask: '轮到你提问了：问问小橙喜不喜欢苹果和香蕉。', choose: '根据刚才的对话，选出你们都喜欢的水果。没有共同喜欢的也可以。',
    done: '今天的任务结束啦。',
  },
});

export const fixed = Object.freeze({
  start: 'Do you like apples?', bananas: 'Do you like bananas?', invite: 'Your turn! Ask me about apples and bananas.',
  choose: 'Now choose our fruit!', clarify: '这句还不太确定。可以再说一次，也可以使用提示或跳过。',
  range: '你可以喜欢别的水果。这次我们先用苹果和香蕉来练习，也可以跳过。',
  stopped: '练习已经结束。想继续时，可以重新开始。', completed: '本次任务完成啦！',
  insufficient: '本次任务结束啦。因为有信息跳过，暂时不能判断共同喜好。',
  skipped: '本次练习结束啦。跳过的内容不会记为完成。',
  safety: '我们先停下来。如果你现在需要帮助，请联系身边你信任的大人。',
  technical: '刚才的服务没有完成。可以重试、跳过，或者结束练习。',
  limit: '本次练习已达到次数或时间上限，可以先休息一下。',
  wrongChoice: '再想一想你和小橙刚才的回答。可以换一个选择，也可以结束。',
  correctionBananas: `好，已更新你的喜好。${course.instructions.bananas}`,
  correctionAsk: `好，已更新你的喜好。${course.instructions.ask}`,
  correctionChoose: `好，已更新你的喜好。${course.instructions.choose}`,
});

export function initialState() {
  return { step: 'apples', preferences: { apples: null, bananas: null }, asked: [], helpHistory: [], attempts: [], unknownCount: 0 };
}

export function parseChoice(text) {
  const normalized = String(text).toLowerCase().replaceAll('’', "'").trim().replace(/[.!。！]+$/u, '').trim().replaceAll(',', ' ').replace(/\s+/g, ' ');
  if (/^(?:none|(?:we have |there is |there are )?no (?:shared|common) fruits?|没有共同喜欢的(?:水果)?|没有共同水果)$/.test(normalized)) return 'none';
  const match = normalized.match(/^(?:(?:(?:i|we) (?:choose|pick)|let's (?:choose|pick)|choose|pick) )?(apples?|bananas?|苹果|香蕉)$/);
  if (!match) return null;
  return ['apple', 'apples', '苹果'].includes(match[1]) ? 'apples' : 'bananas';
}

export function actionFor(understanding, state) {
  const next = structuredClone(state);
  const intent = understanding.intent;
  if (['stop', 'safety', 'help', 'out_of_scope', 'uncertain'].includes(intent)) {
    if (intent === 'uncertain') next.unknownCount += 1;
    return { next, action: { type: intent }, informationComplete: false, targetExpression: false };
  }
  if (state.step === 'choose' && intent === 'choice' && [null, 'apples', 'bananas'].includes(understanding.fruit) && understanding.polarity === null) {
    const choice = understanding.fruit ?? 'none';
    const supported = choice === 'apples' ? state.preferences.apples === true : choice === 'none' && state.preferences.apples === false;
    const uncertain = state.preferences.apples === null;
    next.unknownCount = 0;
    next.decision = { choice, supported, uncertain };
    if (supported || uncertain) {
      next.status = 'completed';
      next.step = 'done';
      next.endReason = uncertain ? 'insufficient_evidence' : 'task_complete';
    }
    return { next, action: { type: 'decision', supported, uncertain }, informationComplete: supported, targetExpression: false };
  }
  if (['bananas', 'ask', 'choose'].includes(state.step) && intent === 'answer'
    && Object.hasOwn(course.robot, understanding.fruit)
    && typeof state.preferences[understanding.fruit] === 'boolean'
    && typeof understanding.polarity === 'boolean'
    && state.preferences[understanding.fruit] !== understanding.polarity) {
    next.preferences[understanding.fruit] = understanding.polarity;
    next.unknownCount = 0;
    return { next, action: { type: 'correction', fruit: understanding.fruit, polarity: understanding.polarity, step: state.step }, evidenceTarget: understanding.fruit, informationComplete: true, targetExpression: Boolean(understanding.targetExpression) };
  }
  if (['apples', 'bananas'].includes(state.step) && intent === 'answer' && understanding.fruit === state.step && typeof understanding.polarity === 'boolean') {
    next.preferences[state.step] = understanding.polarity;
    next.step = state.step === 'apples' ? 'bananas' : 'ask';
    next.unknownCount = 0;
    return { next, action: next.step === 'bananas' ? { type: 'ask_preference', fruit: 'bananas' } : { type: 'invite_question' }, informationComplete: true, targetExpression: Boolean(understanding.targetExpression) };
  }
  if (state.step === 'ask' && intent === 'question' && Object.hasOwn(course.robot, understanding.fruit)) {
    next.asked = [...new Set([...state.asked, understanding.fruit])];
    next.step = next.asked.length === 2 ? 'choose' : 'ask';
    next.unknownCount = 0;
    return { next, action: { type: 'answer_robot', fruit: understanding.fruit, polarity: course.robot[understanding.fruit], remaining: ['apples', 'bananas'].filter(fruit => !next.asked.includes(fruit)) }, informationComplete: true, targetExpression: Boolean(understanding.targetExpression) };
  }
  next.unknownCount += 1;
  return { next, action: { type: 'uncertain' }, informationComplete: false, targetExpression: false };
}

export function fixedResponse(action) {
  if (action.type === 'decision') return action.supported ? fixed.completed : action.uncertain ? fixed.insufficient : fixed.wrongChoice;
  if (action.type === 'correction') return ({ bananas: fixed.correctionBananas, ask: fixed.correctionAsk, choose: fixed.correctionChoose })[action.step] ?? fixed.technical;
  if (action.type === 'ask_preference') return fixed.bananas;
  if (action.type === 'invite_question') return fixed.invite;
  if (action.type === 'answer_robot') return `${action.polarity ? 'Yes, I do.' : "No, I don't."} ${action.remaining?.length ? `Ask me about ${action.remaining[0]}.` : fixed.choose}`;
  return ({ uncertain: fixed.clarify, out_of_scope: fixed.range, stop: fixed.stopped, safety: fixed.safety, help: '可以用“关键词”“句子开头”或“完整示范”来帮忙。' })[action.type] ?? fixed.technical;
}

export function helpText(kind, state) {
  const fruit = state.step === 'bananas' ? 'bananas' : 'apples';
  if (kind === 'instruction') return course.instructions[state.step];
  if (kind === 'keyword') return state.step === 'ask' ? 'do / like / apples / bananas' : `like / ${fruit}`;
  if (kind === 'starter') return state.step === 'ask' ? 'Do you like…?' : 'I like… / I don’t like…';
  if (kind === 'example') return state.step === 'ask' ? 'Do you like apples?' : `I like ${fruit}. / I don't like ${fruit}.`;
  return null;
}

export function summarize(session) {
  const oral = session.attempts.filter(attempt => attempt.inputMode === 'audio');
  return {
    informationCompleted: session.attempts.filter(attempt => attempt.informationComplete).length,
    oralAttempts: oral.length,
    unpromptedOral: oral.filter(attempt => attempt.informationComplete && attempt.unprompted).length,
    promptedOral: oral.filter(attempt => attempt.informationComplete && !attempt.unprompted).length,
    questions: oral.filter(attempt => attempt.understanding?.intent === 'question' && attempt.informationComplete).length,
    uncertain: session.attempts.filter(attempt => attempt.understanding?.intent === 'uncertain').length,
    skipped: session.skipped ?? [],
    message: oral.length ? '这里只记录本次自动识别的尝试与帮助，不能据此判断发音或长期掌握。' : '本次使用文字调试，未形成口语表现证据。',
  };
}
