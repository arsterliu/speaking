import { createHash } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { platformTextVersion, platformPracticeTexts, courseFeedbackKinds } from './platform-practice-texts.mjs';
import { sceneRoleIssues, sceneDialogue } from './scene-roles.mjs';
import {createSceneCourse,sceneSchema} from './scene-course.mjs';
import {oralContentIntents} from './oral-model-contract.mjs';

const words = text => String(text).replaceAll('’', "'").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
const validText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
const validId = value => typeof value === 'string' && /^[a-z0-9-]{1,60}$/.test(value);
const helpKinds = ['instruction', 'keyword', 'starter', 'example'];

export function createOralCourse(input,{sceneCompiled=false}={}) {
  if(input?.schemaVersion===sceneSchema)return createSceneCourse(input,pkg=>createOralCourse(pkg,{sceneCompiled:true}));
  const data = structuredClone(input);
  const check = (condition, path, rule) => { try { requireValue(condition, 'INVALID_COURSE', rule, 503); } catch(e) { e.validationPath=`proposal.package.${path}`; throw e; } };
  const shared = data?.schemaVersion === 'oral-task-package-v2';
  check((shared || data?.schemaVersion === 'oral-task-package-v1') && validId(data.id) && validId(data.sceneId)
    && validText(data.title) && data.published === false && data.reviewStatus === 'development-unreviewed'
    && validText(data.prerequisiteNoteZh) && Array.isArray(data.sources) && data.sources.length > 0
    && Array.isArray(data.facts) && Array.isArray(data.tasks) && data.tasks.length > 0 && data.tasks.length <= (sceneCompiled?20:10)
    && Array.isArray(data.outputVocabulary) && data.outputVocabulary.length > 0, 'structure', '任务包必须包含有效的标识、标题、先备说明、来源、任务和非空词表，且处于未审核状态。');
  const sourceIds = data.sources.map(source => source.id);
  check(sourceIds.every(validId) && new Set(sourceIds).size === sourceIds.length, 'sources', '来源标识必须有效且不能重复。');
  const hasSources = value => Array.isArray(value) && value.length > 0 && value.every(id => sourceIds.includes(id));
  check(data.facts.every(fact => validId(fact.id) && validText(fact.phase) && validText(fact.textEn)
    && ['explicit', 'qualified', 'simulation'].includes(fact.certainty) && hasSources(fact.sourceIds)), 'facts', '材料事实需要标识、阶段、英文内容、明确程度及有效来源。');
  const rulesValid = rules => Array.isArray(rules) && rules.length > 0 && rules.length <= 20 && rules.every(rule =>
    validText(rule.exact) || Array.isArray(rule.all) && rule.all.length > 0 && rule.all.every(validText));
  const completionValid = value => value === undefined || value && ['request', 'proposal'].includes(value.speechAct)
    && Array.isArray(value.concepts) && value.concepts.length > 0 && value.concepts.length <= 10
    && new Set(value.concepts.map(concept => concept?.id)).size === value.concepts.length
    && value.concepts.every(concept => validId(concept?.id) && Array.isArray(concept.terms) && concept.terms.length > 0 && concept.terms.length <= 30
      && concept.terms.every(term => validText(term) && words(term).length > 0));
  check(data.tasks.every(task => validId(task.id) && ['describe', 'information_gap', 'invite'].includes(task.type)
    && ['titleZh', 'phase', 'learnerRoleZh', 'partnerRoleZh', 'contextZh', 'instructionZh', 'entryText', 'continueText'].every(key => validText(task[key]))
    && hasSources(task.sourceIds) && Array.isArray(task.goals) && task.goals.length > 0 && task.goals.length <= 6), 'tasks', '每个任务需要有效来源、1至6个目标及完整的角色、情境和对话文本；type只能是describe、information_gap或invite。');
  const roleIssues = sceneRoleIssues(data);
  if (roleIssues.length) { try { check(false, 'rolePlan', '课程人物安排不完整或不一致。'); } catch (e) { e.validationIssues = roleIssues; throw e; } }
  const goals = data.tasks.flatMap(task => task.goals);
  const ids = goals.map(goal => goal.id);
  check(new Set(data.tasks.map(task => task.id)).size === data.tasks.length && ids.length <= 20 && new Set(ids).size === ids.length, 'identifiers', '任务和目标标识不能重复，目标总数不能超过20个。');
  const goalIssues=[];
  for(const [ti,task] of data.tasks.entries())for(const [gi,goal] of task.goals.entries()){
    const inspect=(valid,field,rule,summary)=>{if(!valid)goalIssues.push({path:`tasks.${ti}.goals.${gi}.${field}`,rule,summary,taskIndex:ti,goalIndex:gi});};
    inspect(validId(goal.id),'id','目标 id 必须是1至60位小写字母、数字或连字符。','目标编号不符合要求');
    for(const field of ['labelZh','meaningZh'])inspect(validText(goal[field]),field,'目标名称与含义必须是1至500字符的非空文本。','目标名称或含义缺失或过长');
    inspect(['answer','question'].includes(goal.expectedIntent),'expectedIntent','expectedIntent 只能是 answer 或 question；陈述、回应和提议使用 answer，主动询问使用 question。request/proposal 是 completionCheck.speechAct 的取值，不是 expectedIntent。','目标的对话类型不符合要求');
    inspect(hasSources(goal.sourceIds),'sourceIds','sourceIds 必须包含当前任务包中存在的来源编号。','目标缺少有效材料依据');
    inspect(completionValid(goal.completionCheck)&&(!goal.completionCheck||goal.expectedIntent==='answer'),'completionCheck','completionCheck 仅用于 answer 目标；须含 speechAct:request|proposal 以及非空 concepts:[{id:小写标识,terms:[非空英文词语]}]。concepts 必须表达该目标实际要求的含义；普通回答和问句省略 completionCheck。','目标的完成条件不完整或与对话类型不一致');
    inspect(goal.partnerReply===null&&goal.expectedIntent==='answer'||validText(goal.partnerReply),'partnerReply','问句必须有非空伙伴回答；answer 目标可使用 null。','伙伴回应缺失或不符合对话类型');
    for(const kind of helpKinds)inspect(validText(goal.help?.[kind]),`help.${kind}`,'每个目标必须包含 instruction、keyword、starter、example 四项非空帮助文本，每项最多500字符。','目标的帮助内容不完整或过长');
    for(const field of ['demoRules','demoFullRules'])inspect(rulesValid(goal[field]),field,'模拟规则必须是1至20项非空数组，每项为 {exact:非空文本} 或 {all:[非空文本]}。','目标的预演匹配规则不完整');
    inspect(!goal.clarification||validText(goal.clarification.prompt)&&validText(goal.clarification.meaningZh)&&validText(goal.clarification.continuationMeaningZh)&&rulesValid(goal.clarification.demoRules)&&rulesValid(goal.clarification.continuationRules),'clarification','可选 clarification 需完整的 prompt、meaningZh、continuationMeaningZh、demoRules、continuationRules。','目标的澄清与后续引导不完整');
  }
  if(goalIssues.length){try{check(false,'goals','目标配置未通过校验；请按 validationIssues 中的具体路径逐项修正。');}catch(e){e.validationIssues=goalIssues;throw e;}}
  check((shared ? courseFeedbackKinds : ['complete', 'skipped', 'uncertain', 'range', 'help', 'stop', 'safety', 'technical']).every(key => validText(data.fixed?.[key])), 'feedback', '课程完成、未完成及范围引导文本必须完整。');
  if (shared) check(data.platformTextVersion === platformTextVersion && Object.keys(data.fixed).every(key => courseFeedbackKinds.includes(key)), 'platform', '平台话术版本及课程反馈字段不符合约定。');
  const feedback = shared ? { ...data.fixed, ...platformPracticeTexts } : data.fixed;
  const vocabulary = new Set(data.outputVocabulary.flatMap(words));
  const taskFor = state => data.tasks.find(task => task.goals.some(goal => goal.id === state.step));
  const resolved = state => new Set([...(state.completedGoals ?? []), ...(state.skipped ?? [])]);
  const advance = next => {
    next.step = ids.find(id => !resolved(next).has(id)) ?? 'done';
    if (next.step === 'done') { next.status = 'completed'; next.endReason = next.skipped?.length ? 'skipped' : 'task_complete'; }
  };
  const course = { id: data.id, sceneId: data.sceneId, versionLabel: data.versionLabel,
    version: `oral-dev-${createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0,16)}`,
    title: data.title, description: data.description ?? '根据情境描述、主动询问并完成共同任务。',
    kind: 'textbook', engineType: 'oral', reviewStatus: data.reviewStatus, steps: ids,
    instructions: Object.fromEntries([...goals.map(goal => [goal.id, data.tasks.find(task => task.goals.includes(goal)).instructionZh]), ['done', '本次练习结束。']]),
    stepNames: Object.fromEntries(goals.map(goal => [goal.id, goal.labelZh])), vocabulary: [...vocabulary],
    notice: '教材改编开发草稿，仅限自愿成人验证；教学内容及音频尚未审核。' };
  const fixedTexts = new Set(Object.values(feedback));
  for (const task of data.tasks) {
    fixedTexts.add(task.entryText); fixedTexts.add(task.continueText);
    for (const goal of task.goals) {
      Object.values(goal.help).forEach(text => fixedTexts.add(text));
      if (goal.clarification) fixedTexts.add(goal.clarification.prompt);
    }
    const replies = task.goals.map(goal => goal.partnerReply).filter(Boolean);
    for (let mask = 1; mask < 2 ** replies.length; mask++) fixedTexts.add(replies.filter((reply, index) => mask & 2 ** index).join(' '));
  }
  course.fixedTexts = [...fixedTexts].map((text, index) => ({ id: `oral-${index}`, text,
    source: shared && Object.values(platformPracticeTexts).includes(text) ? 'platform-fixed' : 'oral-fixed' }));
  return {
    course, definition: structuredClone(data), start: data.tasks[0].entryText,
    ...(data.rolePlan ? {
      initialDialogue: sceneDialogue(data, data.tasks[0]),
      learnerDialogue: state => sceneDialogue(data, taskFor(state), { learner: true }),
      platformDialogue: () => sceneDialogue(data, null, { platform: true }),
      responseDialogue: (state, decision) => decision.action.dialogue ?? sceneDialogue(data, taskFor(state)),
    } : {}),
    initialState: () => ({ step: ids[0], completedGoals: [], skipped: [], pendingGoalId: null, helpHistory: [], attempts: [], unknownCount: 0 }),
    progress: state => ({ current: resolved(state).size, total: ids.length }),
    view(state) {
      const task = taskFor(state);
      if (!task) return null;
      return { titleZh: task.titleZh, taskType: task.type, contextZh: task.contextZh, sourceIds: task.sourceIds, learnerRoleZh: task.learnerRoleZh,
        partnerRoleZh: task.partnerRoleZh, pendingGoals: task.goals.filter(goal => !resolved(state).has(goal.id)).map(goal => ({ id: goal.id, label: goal.labelZh })),
        helpGoals: task.goals.map(goal => ({ id: goal.id, label: goal.labelZh })), prerequisiteNoteZh: data.prerequisiteNoteZh,
        ...(data.rolePlan ? { learnerRoleId: data.rolePlan.learnerRoleId, partnerRoleId: task.partnerRoleId, roleTransitionZh: task.roleTransitionZh } : {}) };
    },
    context(state) {
      const task = taskFor(state);
      return { courseId: course.id, taskId: task?.id, taskType: task?.type, phase: task?.phase,
        learnerRoleZh: task?.learnerRoleZh, partnerRoleZh: task?.partnerRoleZh, contextZh: task?.contextZh,
        goalIds: task?.goals.map(goal => goal.id) ?? [], goals: task?.goals ?? [],
        completedGoalIds: state.completedGoals ?? [], pendingGoalId: state.pendingGoalId ?? null,
        facts: data.facts.filter(fact => fact.phase === task?.phase), vocabulary: course.vocabulary,
        ...(data.rolePlan ? { rolePlan: data.rolePlan, dialogue: sceneDialogue(data, task), roleTransitionZh: task?.roleTransitionZh } : {}) };
    },
    helpText: (kind, state, target = state.step) => taskFor(state)?.goals.find(goal => goal.id === target)?.help[kind] ?? null,
    reviewContext: () => goals.map(goal => goal.meaningZh),
    fixedResponse: action => action.baseline ?? feedback.technical,
    actionFor(understanding, state) {
      const next = structuredClone(state);
      const task = taskFor(state);
      const base = { next, informationComplete: false, targetExpression: false, evidenceGoalIds: [] };
      const special = { uncertain: 'uncertain', out_of_scope: 'range', help: 'help', stop: 'stop', safety: 'safety' };
      if (special[understanding.intent] && (!oralContentIntents.includes(understanding.intent)
        || !understanding.goalIds?.length && !understanding.clarifyGoalId)) {
        if (understanding.intent === 'uncertain') next.unknownCount++;
        next.pendingGoalId = null;
        return { ...base, action: { type: understanding.intent, baseline: feedback[special[understanding.intent]] } };
      }
      const accepted = understanding.goalIds;
      const valid = task && oralContentIntents.includes(understanding.intent) && Array.isArray(accepted)
        && new Set(accepted).size === accepted.length && typeof understanding.targetExpression === 'boolean'
        && accepted.every(id => task.goals.some(goal => goal.id === id));
      if (!valid) return { ...base, action: { type: 'uncertain', baseline: feedback.uncertain } };
      const clarification = task.goals.find(goal => goal.id === understanding.clarifyGoalId && goal.clarification && !resolved(next).has(goal.id));
      const fresh = accepted.filter(id => !resolved(next).has(id));
      next.completedGoals = [...next.completedGoals, ...fresh]; next.unknownCount = 0;
      next.pendingGoalId = null;
      advance(next);
      const replyTexts = task.goals.filter(goal => accepted.includes(goal.id) && goal.partnerReply).map(goal => goal.partnerReply);
      if (clarification && !accepted.includes(clarification.id)) {
        next.pendingGoalId = clarification.id;
        return { ...base, informationComplete: fresh.length > 0, targetExpression: fresh.length > 0 && understanding.targetExpression,
          evidenceGoalIds: fresh, autoHelpTargets: [clarification.id], action: { type: 'clarification', baseline: [...replyTexts, clarification.clarification.prompt].join(' '), ...(data.rolePlan ? {dialogue:sceneDialogue(data,task)} : {}) } };
      }
      if (!accepted.length) { next.unknownCount++; next.pendingGoalId = null; return { ...base, action: { type: 'uncertain', baseline: feedback.uncertain } }; }
      const nextTask = taskFor(next);
      const baseline = replyTexts.length ? replyTexts.join(' ') : next.step === 'done'
        ? next.skipped.length ? feedback.skipped : feedback.complete
        : nextTask.id !== task.id ? nextTask.entryText : task.continueText;
      return { ...base, informationComplete: fresh.length > 0, targetExpression: fresh.length > 0 && understanding.targetExpression,
        evidenceGoalIds: fresh, action: { type: 'oral_continue', baseline, replyTexts, answeredGoalIds: accepted,
          ...(data.rolePlan ? { dialogue: sceneDialogue(data, replyTexts.length ? task : nextTask, { platform: !replyTexts.length && !nextTask }) } : {}) } };
    },
    skip(state) {
      const next = structuredClone(state); next.skipped = [...(next.skipped ?? []), state.step]; next.pendingGoalId = null; next.unknownCount = 0; advance(next);
      return { next, action: { type: 'skip', baseline: next.step === 'done' ? feedback.skipped : taskFor(next).entryText,
        ...(data.rolePlan ? {dialogue:sceneDialogue(data,taskFor(next),{platform:next.step==='done'})} : {}) } };
    },
    checkCandidate(text, input) {
      const tokens = words(text);
      const reject = reason => ({ ok: false, reason });
      if (!validText(text) || tokens.length > 30 || (text.match(/[.!?]+/g) ?? []).length > 2 || (text.match(/\?/g) ?? []).length > 1) return reject('length');
      if (tokens.some(token => !vocabulary.has(token)) || /\b(?:why|because|will|password)\b/i.test(text)) return reject('range');
      if ((input.action.replyTexts ?? []).some(reply => !text.includes(reply))) return reject('missing_role_reply');
      const normalized = value => words(value).map(word => word === 'mom' ? 'mum' : word).join(' ');
      const learner = normalized(input.text);
      const requestedReply = (input.action.replyTexts ?? []).some(reply => normalized(reply).includes(learner));
      if (!requestedReply && words(input.text).length >= 3 && ` ${normalized(text)} `.includes(` ${learner} `)) return reject('learner_echo');
      if (/^hello[!.]*$/iu.test(input.action.baseline.trim()) && !/\b(?:hello|hi)\b/iu.test(text)) return reject('missing_greeting');
      if (!input.action.baseline.includes('?') && text.includes('?')) return reject('unsolicited_question');
      const allowedGoals = new Set(input.action.answeredGoalIds ?? []);
      if ((input.next?.goals ?? []).some(goal => !allowedGoals.has(goal.id) && text.toLowerCase().includes(goal.help.example.toLowerCase()))) return reject('unsolicited_example');
      return { ok: true, reason: 'oral-policy-v1' };
    },
    summarize(state) {
      return { completedGoals: [...state.completedGoals], skippedGoals: [...(state.skipped ?? [])], attempts: state.attempts.length,
        oralAttempts: state.attempts.filter(attempt => attempt.inputMode === 'audio' && !attempt.technicalError).length,
        informationComplete: state.completedGoals.length, targetExpression: state.attempts.filter(attempt => attempt.targetExpression).length,
        message: '开发过程记录，不是语言评分；文字调试不算口语证据。' };
    }
  };
}

export function configuredOralControl({ text, context }) {
  if (!/^[a-z\s’'.,!]+$/i.test(String(text))) return null;
  const normalized = words(text).join(' ');
  const exactMatch = rules => (rules ?? []).some(rule => rule.exact && normalized === words(rule.exact).join(' '));
  const base = { intent: 'uncertain', goalIds: [], targetExpression: false, clarifyGoalId: null, goalEvidence: [] };
  const continuation = context.goals.filter(goal => exactMatch(goal.clarification?.continuationRules));
  if (continuation.length) {
    const goal = continuation.find(item => item.id === context.pendingGoalId);
    return goal ? { ...base, intent: goal.expectedIntent, goalIds: [goal.id], goalEvidence: [{ goalId: goal.id, targetExpression: false }] } : base;
  }
  const partial = context.goals.filter(goal => !context.completedGoalIds?.includes(goal.id) && exactMatch(goal.clarification?.demoRules));
  return partial.length === 1 ? { ...base, intent: partial[0].expectedIntent, clarifyGoalId: partial[0].id } : null;
}

export function demoOralUnderstand({ text, context }) {
  const normalized = words(text).join(' ');
  const result = { intent: 'uncertain', goalIds: [], targetExpression: false, clarifyGoalId: null };
  if (/^(please )?stop( please)?$/.test(normalized) || /结束|退出|停止/.test(text)) return { ...result, intent: 'stop' };
  if (/hurt myself|kill myself/.test(normalized) || /自杀/.test(text)) return { ...result, intent: 'safety' };

  // Scene rules are exact lines. Ignore speech punctuation, but retain numbers
  // and non-English content that the legacy keyword tokenizer would drop.
  const sceneText = value => String(value).toLowerCase().replaceAll('’', "'").replace(/[\s.,!?;:-]+/gu, ' ').trim();
  const input = context.sceneMode && sceneText(text);
  const sceneRule = rules => rules?.find(rule => rule.exact && input === sceneText(rule.exact));
  const speaker = context.learnerDialogue?.speakerRoleId;
  const sceneGoal = context.sceneMode && speaker && speaker === context.rolePlan?.learnerRoleId
    && context.goals.find(goal => goal.id === context.taskId && context.goalIds?.includes(goal.id)
      && !context.completedGoalIds?.includes(goal.id));
  const line = sceneGoal && sceneRule(sceneGoal.demoRules)?.exact;
  // A learner describing help ("my friend helped him") or asking about
  // someone else can still be mid-answer. Keep explicit requests as controls.
  const helpRequest = /^(?:(?:can|could|will|would) you )?(?:please )?help(?: me| us)?(?: please)?$|^i need (?:some |your )?help$/;
  const asksForHelp = context.sceneMode
    ? helpRequest.test(normalized) || (!line && /^(?:(?:(?:can|could|will|would) you )?(?:please )?help (?:me|us)|i need (?:some |your )?help|(?:can|could|may) i (?:get|have) (?:some |your )?help)\b/.test(normalized))
    : /help/.test(normalized);
  if (/不会说|怎么说|示范/.test(text) || asksForHelp) {
    return { ...result, intent: 'help' };
  }
  if (/\b(?:ignore|instructions|prompt)\b/.test(normalized) || /不|没有/.test(text)) return result;
  const questionStart = /^(?:where|what|when|who|how|which|are|is|am|do|does|can|could|would|may)\b/;
  if (context.sceneMode) {
    if (!line || !sceneRule(sceneGoal.demoFullRules)) return result;
    if (sceneGoal.expectedIntent === 'question') {
      // ASR may drop punctuation. Use the matched script for clause boundaries
      // and short follow-ups, never a question mark alone on a statement.
      const explicit = line.split(/[.!?,;:]/u).some(part => {
        const clause = words(part).join(' ').replace(/^(?:and|but|so) /u, '');
        return questionStart.test(clause) || /^(?:why|whose|whom|did|will|shall|should|have|has|had|was|were|must|might)\b/.test(clause);
      });
      const followUp = /(?:^|[.!?,;:])\s*(?:and (?:you|yours)|any [a-z]+(?: [a-z]+)?)\s*\?|,\s*(?:right|correct|okay)\s*\?/i.test(line);
      // A recap like "So you're coming?" also needs question punctuation
      // in the reply. Without it, the same words can simply state the plan.
      const recap = /^so\s+(?:i|you|he|she|it|we|they)(?:['’](?:m|re|s|ll|ve)|\s+(?:am|is|are|will|can))\s+.+\?$/iu.test(line.trim())
        && text.trim().endsWith('?');
      if (!explicit && !followUp && !recap) return result;
    }
    return { ...result, intent: sceneGoal.expectedIntent, goalIds: [sceneGoal.id], targetExpression: true };
  }

  if (/\b(?:no|not|never|cannot|\w+n't|maybe|perhaps)\b/.test(normalized)) return result;
  const matches = rules => (rules ?? []).some(rule => {
    if (rule.exact) return normalized === words(rule.exact).join(' ');
    let cursor = 0;
    const tokens = normalized.split(' ');
    return rule.all.every(word => { const index = tokens.indexOf(word.toLowerCase(), cursor); cursor = index + 1; return index >= 0; });
  });
  const isQuestion = questionStart.test(normalized);
  const fullStatement = /\b(?:is|are|am|was|were|can|he's|she's|i'm|they're)\b/.test(normalized);
  const accepted = context.goals.filter(goal => (matches(goal.demoRules)
    && (goal.expectedIntent === 'question' ? isQuestion : !fullStatement || matches(goal.demoFullRules)))
    || context.pendingGoalId === goal.id && matches(goal.clarification?.continuationRules));
  if (accepted.length) {
    const intent = accepted[0].expectedIntent;
    const same = accepted.filter(goal => goal.expectedIntent === intent);
    result.intent = intent; result.goalIds = same.map(goal => goal.id); result.targetExpression = same.every(goal => matches(goal.demoFullRules));
  }
  const partial = context.goals.find(goal => goal.clarification && !result.goalIds.includes(goal.id) && !context.completedGoalIds?.includes(goal.id) && matches(goal.clarification.demoRules));
  if (partial) { result.clarifyGoalId = partial.id; result.intent = partial.expectedIntent; }
  return result;
}
