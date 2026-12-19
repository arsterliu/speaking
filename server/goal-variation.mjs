import {requireValue} from './errors.mjs';
import {createOralCourse} from './oral-course.mjs';
import {practiceRules, missingPointHint} from './scene-practice.mjs';
import {lastLearnerExpression} from './learner-expression.mjs';

const drinkChoice = Object.freeze({
  id:'drink-choice-v1',
  titleZh:'主人直接给出两种饮料',
  contextZh:'主人直接问你想喝哪一种饮料。选一种，礼貌接受并道谢。'
});

// Compatibility for the original published lesson. Match the approved exchange, never a course
// title or a database id. A revision changing roles, requirements, sources or
// lines should keep ordinary practice but no longer offer this transformation.
function drinkExchange(adapter, goalId) {
  const turns = adapter?.sceneDefinition?.turns;
  if (!adapter?.selectedRoleId || !Array.isArray(turns)) return null;
  const index = turns.findIndex(turn => turn.id === goalId);
  if (index < 1 || index + 2 >= turns.length) return null;
  const [offer, accept, choice, order] = turns.slice(index - 1, index + 3);
  const guest = adapter.selectedRoleId, host = accept.addresseeRoleId;
  const hostName = adapter.sceneDefinition.roles.find(role => role.id === host)?.nameZh.split(/[（(]/u)[0].trim();
  if (![offer, choice].every(turn => turn.speakerRoleId === host && turn.addresseeRoleId === guest && turn.goal?.expectedIntent === 'question')
    || ![accept, order].every(turn => turn.speakerRoleId === guest && turn.addresseeRoleId === host && turn.goal?.expectedIntent === 'answer')
    || ![offer, choice, order].every(turn => turn.stageId === accept.stageId)
    || !accept.sourceIds.some(id => [offer, choice, order].every(turn => turn.sourceIds.includes(id)))
    || accept.goal.completionCheck || accept.goal.labelZh !== '接受招待'
    || !hostName || accept.goal.meaningZh !== `礼貌接受饮料并感谢${hostName}。`
    || offer.text !== 'Can I get you a drink?' || accept.text !== 'Oh, yes, please. Thanks.'
    || choice.text !== 'Water or tea?' || order.text !== 'A cup of tea, please. Your home looks nice.') return null;
  return {accept, choice, order};
}

function authoredPractice(adapter, goalId) {
  if (!adapter?.selectedRoleId) return null;
  return adapter.sceneDefinition?.turns.find(t => t.id === goalId && t.speakerRoleId === adapter.selectedRoleId)?.goal?.practice;
}

export function goalVariation(adapter, goalId) {
  const practice = authoredPractice(adapter, goalId);
  if (practice) {
    if (!practice.variation) return null;
    const {id,titleZh,contextZh} = practice.variation;
    return {id,titleZh,contextZh};
  }
  return drinkExchange(adapter, goalId) ? drinkChoice : null;
}

// Look only at a speaker's last correction, as in verifyOralEvidence. These
// checks can veto a completion, never award one without the normal judgement.
function drinkReply(text) {
  const reply = lastLearnerExpression(text).toLowerCase().replaceAll('’', "'")
    .replace(/[\s.,!?;:-]+/gu, ' ').trim();
  const water = /\bwater\b/u.test(reply), tea = /\btea\b/u.test(reply);
  const thanks = /\b(?:thanks|thank (?:you|ya)|cheers|much appreciated|(?:i|we) (?:really )?appreciate (?:it|that|you))\b/u.test(reply);
  const refused = /\b(?:no thanks|no thank you|neither|(?:no|not|never|cannot|\w+n't) (?:want |like |have |take |drink )?(?:any |some )?(?:tea|water|either|both|a drink))\b/u.test(reply);
  return {reply, water, tea, thanks, refused};
}

function confirmsChoice(evidence, transcript) {
  const quote = drinkReply(evidence?.evidenceText);
  const answer = transcript == null ? quote : drinkReply(transcript);
  if (evidence?.meaningComplete === false || evidence?.rolesConsistent === false || quote.refused || answer.refused || !answer.thanks) return false;
  if (quote.water === quote.tea || (quote.water && !answer.water) || (quote.tea && !answer.tea)) return false;
  return !/\b(?:water (?:or|and) tea|tea (?:or|and) water|both)\b/u.test(answer.reply);
}

// A helpful nudge needs stronger evidence than an unsuccessful attempt. For
// unfamiliar wording or a refusal, let the learner choose the ordinary hints.
function drinkHint(text) {
  const {reply, water, tea, thanks, refused} = drinkReply(text);
  if (refused) return null;
  if (water && tea && /^(?:water (?:or|and) tea|tea (?:or|and) water)(?: please)?(?: thanks| thank you)?$/u.test(reply))
    return '刚才提到了两种饮料。挑一种你想喝的，再向主人道谢。';
  if (!thanks && /^(?:(?:i'd like|i would like|i'll have|can i have|may i have) )?(?:some |a (?:cup|glass) of )?(?:water|tea)(?: please)?$/u.test(reply))
    return '你已经选好饮料了。再说一次，这次记得向主人道谢。';
  if (/^(?:oh )?(?:yes )?(?:please )?(?:thanks|thank you)(?: so much| very much)?$/u.test(reply))
    return '你已经道谢了。你想喝水还是茶呢？把你的选择和道谢一起说出来。';
  return null;
}

function configureDrinkTask(task, exchange) {
  const {accept, choice, order} = exchange;
  const [goal] = task.goals;
  // The host's actual two-option question replaces the yes/no offer. Keep the
  // original acceptance and thanks, but require the learner to name a choice.
  task.contextZh = drinkChoice.contextZh;
  task.entryText = choice.text;
  task.instructionZh = '选水或茶中的一种，礼貌接受并向主人道谢。';
  goal.meaningZh = accept.goal.meaningZh + '这次主人直接给出两种选择，须说出水或茶中的一种。只答应或只道谢还不够';
  goal.help = {instruction:task.instructionZh, keyword:'water; tea; thanks', starter:"I'd like",
    example:order.text.split('.')[0] + '. ' + accept.text.split('. ')[1]};
  // Demo rules are only used by the offline preview. Live practice keeps the
  // normal two-stage meaning, role and quotation checks for free expression.
  goal.demoRules = ['Water', 'Tea', 'A cup of tea', 'A glass of water'].flatMap(item =>
    ['thanks.', 'thank you.', 'please. Thanks.', 'please. Thank you.'].map(ending => ({exact:`${item}, ${ending}`})));
  for (const drink of ['water', 'tea']) {
    goal.demoRules.push({exact:`I'd like some ${drink}, thank you.`}, {exact:`I would love some ${drink}, thank you so much!`});
  }
  goal.demoFullRules = goal.demoRules;
  return choice.id;
}

function configureAuthoredTask(task, variation) {
  const [goal] = task.goals;
  task.titleZh = variation.titleZh;
  task.contextZh = variation.contextZh;
  task.entryText = variation.prompt;
  task.instructionZh = goal.meaningZh = variation.meaningZh;
  task.roleTransitionZh = '';
  goal.help = {instruction:variation.meaningZh, ...variation.help, example:variation.example};
  Object.assign(goal, practiceRules(variation.example, variation));
  // Keep the speech act and all original concept IDs. Their example words
  // can change with the new situation. Do not reuse the story's next reply.
  if (goal.completionCheck) for (const concept of goal.completionCheck.concepts)
    concept.terms = variation.points.find(point => point.id === concept.id).terms;
  if (goal.expectedIntent === 'question') goal.partnerReply = 'Okay.';
  return variation.id;
}

export function withGoalVariation(adapter, goalId, variantId) {
  const practice = authoredPractice(adapter, goalId);
  const variation = practice?.variation;
  const exchange = !practice && drinkExchange(adapter, goalId);
  requireValue(variation ? variation.id === variantId : exchange && variantId === drinkChoice.id,
    'REHEARSAL_UNAVAILABLE', '这个目标暂时不能换情境练习，可以按原情境再试。', 409);
  const task = structuredClone(adapter.definition.tasks.find(item => item.id === goalId));
  const turnId = variation ? configureAuthoredTask(task, variation) : configureDrinkTask(task, exchange);
  // Keep the goal ID for progress, but don't give the learner or the judge
  // the old situation's label (e.g. vocabulary instead of listening).
  task.goals[0].labelZh = (variation ?? drinkChoice).titleZh;

  // Isolate the exchange: never feed the rest of the scripted tea order into
  // this decision, continue to serving tea, or create credit for another goal.
  const isolated = createOralCourse({...adapter.definition, tasks:[task], facts:[],
    fixed:{...adapter.definition.fixed, complete:'这次换情境练习完成了。', skipped:'这次先练到这里。'}});
  return {
    ...adapter, ...isolated,
    course:{...isolated.course, version:adapter.course.version},
    initialDialogueTurns:[{turnId, text:task.entryText, dialogue:isolated.initialDialogue}],
    initialState:() => ({...isolated.initialState(), learnerRoleId:adapter.selectedRoleId}),
    context(state) {
      // The historical choice exercise below checks both the drink and
      // acceptance against a single recording.
      return {...isolated.context(state), sceneMode:true, learnerDialogue:isolated.learnerDialogue(state),
        ...(!variation ? {allowFollowUp:false} : {}),
        ...(variation && task.goals[0].expectedIntent === 'question' ? {choiceQuestion:{goalId,text:variation.example}} : {}),
        recentDialogue:adapter.context(state).recentDialogue};
    },
    focusHint:variation ? (text, state, missingId) => missingId
      ? variation.points.find(point => point.id === missingId)?.hintZh ?? null
      : missingPointHint(variation.points, text, [variation.example, ...variation.alternatives]) : drinkHint,
    actionFor(understanding, state, transcript) {
      if (!variation && understanding.goalIds?.includes(goalId)) {
        const evidence = understanding.goalEvidence?.find(item => item.goalId === goalId);
        if (!confirmsChoice(evidence, transcript)) {
          return isolated.actionFor({intent:'uncertain',goalIds:[],targetExpression:false}, state);
        }
      }
      return isolated.actionFor(understanding, state);
    }
  };
}
