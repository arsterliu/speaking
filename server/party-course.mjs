import { createHash } from 'node:crypto';
import { fixed, summarize } from './course.mjs';
import { requireValue } from './errors.mjs';

const meanings = ['爸爸正在打电话给妈妈', '到达阶段大家正在街上跳舞', '扮演妈妈：自己在工作地点', '扮演妈妈：朋友正在为自己举办派对', '请妈妈邀请朋友来家里', '大家可以一起办一个大派对'];
const keywords = ['calling / Mum', 'dancing / street', 'at work', 'friends / party', 'invite / friends / home', 'one / big / party'];
const starters = ['Dad is…', "They're…", "I'm…", "They're…", 'Mum, invite…', 'We can…'];

export function createPartyCourse(draft) {
  requireValue(draft?.id === 'surprise-party-draft' && draft.status === 'draft_pending_teacher_review'
    && draft.published === false && Array.isArray(draft.tasks) && draft.tasks.length === 3
    && Array.isArray(draft.facts) && Array.isArray(draft.vocabulary), 'INVALID_COURSE', '教材草稿格式无效。', 503);
  const rounds = draft.tasks.flatMap(task => {
    requireValue(task.adaptation === true && Array.isArray(task.rounds) && task.rounds.length === 2
      && typeof task.titleZh === 'string', 'INVALID_COURSE', '教材任务结构无效。', 503);
    return task.rounds.map(round => ({...round, taskTitle:task.titleZh}));
  });
  const ids = rounds.map(round => round.id);
  requireValue(new Set(ids).size === 6 && rounds.every(round => /^[a-z0-9-]{1,60}$/.test(round.id)
    && typeof round.promptEn === 'string' && round.promptEn.length <= 150 && round.promptEn.trim()
    && (round.promptEn.match(/\?/g) ?? []).length <= 1 && typeof round.contextZh === 'string'
    && typeof round.phase === 'string' && Array.isArray(round.examples) && round.examples.length > 0
    && round.examples.every(example => typeof example === 'string' && example.length <= 160)
    && Array.isArray(round.sourceIds) && round.sourceIds.length > 0), 'INVALID_COURSE', '教材回合或来源定位无效。', 503);
  requireValue(draft.facts.every(fact => typeof fact.textEn === 'string' && typeof fact.phase === 'string')
    && draft.vocabulary.every(item => typeof item.text === 'string'), 'INVALID_COURSE', '教材事实或词汇无效。', 503);
  const instructions = Object.fromEntries(rounds.map(round => [round.id, round.contextZh]));
  instructions.done = '本次教材练习结束，草稿仍待审核。';
  const vocabulary = new Set((draft.vocabulary.map(item=>item.text).join(' ') + ' ' + rounds.map(round=>[round.promptEn,...round.examples].join(' ')).join(' ')
    + " okay good great thanks yes no he she they it i you we your her his mum dad friends are is am can all one big have having giving a the at in on to for please let's invite calling dancing work home them not don't isn't aren't do doing what where now tell me that sounds").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g));
  const course = {
    id:draft.id, version:`party-dev-${createHash('sha256').update(JSON.stringify(draft)).digest('hex').slice(0,16)}`,
    title:draft.title, sceneId:'surprise-party', versionLabel:'旧版对照', description:'描述动作、和妈妈通电话，再邀请朋友一起过生日。',
    reviewStatus:'development-unreviewed', steps:ids, instructions, vocabulary:[...vocabulary],
    stepNames:Object.fromEntries(rounds.map((round,index)=>[round.id,['爸爸打电话','街上跳舞','妈妈在哪里','朋友做什么','邀请朋友','一起聚会'][index]])),
    kind:'textbook', notice:'教材改编开发草稿，内容与语音尚未审核；仅限自愿成人验证。'
  };
  const getRound = state => rounds.find(round => round.id === state.step);
  const finish = next => {
    if (next.step === 'done') { next.status='completed'; next.endReason=next.skipped?.length ? 'skipped' : 'task_complete'; }
  };
  const helpText = (kind,state) => {
    const round=getRound(state);
    if(!round) return null;
    const index=ids.indexOf(state.step);
    return {instruction:round.contextZh,keyword:keywords[index],starter:starters[index],example:round.examples[0]}[kind] ?? null;
  };
  const fixedResponse = action => action.type === 'next_task' ? getRound({step:action.step})?.promptEn
    : action.type === 'party_complete' ? action.skipped ? fixed.skipped : fixed.completed
    : ({uncertain:fixed.clarify,out_of_scope:'这次先按故事里的角色和情景练习，也可以求助或跳过。',stop:fixed.stopped,safety:fixed.safety,help:'可以使用关键词、句首或完整示范。'})[action.type] ?? fixed.technical;
  const adapter = {
    course, start:rounds[0].promptEn,
    initialState:()=>({step:ids[0],completedGoals:[],helpHistory:[],attempts:[],unknownCount:0}),
    helpText, fixedResponse, summarize,
    context(state) {
      const round=getRound(state);
      const index=ids.indexOf(state.step);
      return {courseId:course.id,phase:round?.phase,role:index === 2 || index === 3 ? 'child-roleplays-story-Mum-not-personal-location' : 'story-observer-or-child-character',
        goalIds:index === 4 ? ids.slice(4) : [state.step],
        goals:(index === 4 ? [4,5] : [index]).filter(value=>value>=0).map(value=>({id:ids[value],meaningZh:meanings[value],kind:['calling','dancing','work','party','invite','together'][value]})),
        facts:draft.facts.filter(fact=>fact.phase === round?.phase || fact.phase === 'habitual-background'),
        promptEn:round?.promptEn,vocabulary:course.vocabulary};
    },
    actionFor(understanding,state) {
      const next=structuredClone(state);
      const base={next,informationComplete:false,targetExpression:false};
      if(['stop','safety','help','out_of_scope','uncertain'].includes(understanding.intent)) {
        if(understanding.intent === 'uncertain') next.unknownCount++;
        return {...base,action:{type:understanding.intent}};
      }
      const allowed=adapter.context(state).goalIds;
      if(understanding.intent !== 'answer' || !Array.isArray(understanding.goalIds)
        || !understanding.goalIds.includes(state.step) || understanding.goalIds.some(id=>!allowed.includes(id))) {
        next.unknownCount++;
        return {...base,action:{type:'uncertain'}};
      }
      next.completedGoals=[...new Set([...state.completedGoals,...understanding.goalIds])];
      next.step=ids.slice(ids.indexOf(state.step)+1).find(id=>!next.completedGoals.includes(id)) ?? 'done';
      next.unknownCount=0;
      finish(next);
      return {...base,next,action:next.step === 'done' ? {type:'party_complete',skipped:next.skipped?.length > 0} : {type:'next_task',step:next.step},
        informationComplete:true,targetExpression:understanding.targetExpression};
    },
    skip(state) {
      const next=structuredClone(state);
      next.skipped.push(state.step);
      next.step=ids[ids.indexOf(state.step)+1] ?? 'done';
      next.unknownCount=0;
      finish(next);
      return {next,action:next.step === 'done' ? {type:'party_complete',skipped:true} : {type:'next_task',step:next.step}};
    },
    checkCandidate(text,{action}) {
      const reject=reason=>({ok:false,reason});
      if(typeof text !== 'string' || !text.trim() || text.length > 300 || /[^a-zA-Z\s.,!?'’\-]/.test(text)) return reject('invalid_text');
      const normalized=text.replaceAll('’',"'");
      const words=normalized.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
      if(words.length > 30 || (text.match(/\?/g) ?? []).length > 1 || (text.match(/[.!?]+(?:\s|$)/g) ?? []).length > 2) return reject('too_long');
      if(words.some(word=>!vocabulary.has(word))) return reject('outside_vocabulary');
      if(/\b(why|because|explain|yesterday|compare|will|colleagues)\b/i.test(text)) return reject('extra_ability');
      if(action.type !== 'next_task') return reject('fixed_only_action');
      return {ok:true,reason:null};
    }
  };
  const texts=new Set([fixed.clarify,fixed.stopped,fixed.completed,fixed.skipped,fixed.safety,fixed.technical,fixed.limit,
    fixedResponse({type:'out_of_scope'}),fixedResponse({type:'help'}),...rounds.map(round=>round.promptEn)]);
  for(const id of ids) for(const kind of ['instruction','keyword','starter','example']) texts.add(helpText(kind,{step:id}));
  course.fixedTexts=[...texts].map(text=>({text,source:'textbook-fixed'}));
  return adapter;
}
