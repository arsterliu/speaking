import {practiceFieldPath} from './course-revision.js';

// Display-only adaptation. Original findings and approval state stay unchanged.
export const reviewHandlingChoices=[
  {value:'fix',label:'按意见修改',description:'认可这些意见，请系统修正相关内容。',instruction:'我认可当前复核意见，请修正其中指出的问题，保留无关内容与既定教学范围，修改后再次复核。'},
  {value:'keep',label:'保留当前设计',description:'认为当前设计合适，请保留并重新检查。',instruction:'请保留当前教学设计，将我的意见作为教学取舍重新核实复核疑点；不要仅因机器意见改写，也不能将此选择视为检查通过或发布授权。若仍有明确问题，请说明原因。'},
  {value:'custom',label:'填写修改意见',description:'有其他处理要求，填写具体意见后交给模型处理。',instruction:'请按以下人工修改意见处理当前课程，保留未要求修改的内容，处理后再次复核。人工修改意见：'}
];
export function reviewHandlingFeedback(data={}){
  const choice=reviewHandlingChoices.find(x=>x.value===data.reviewHandling);
  if(!choice)throw Error('请选择处理方式。');
  if(choice.value!=='custom')return choice.instruction;
  const note=String(data.feedback??'').trim();
  if(!note)throw Error('请填写修改意见。');
  if(note.length>1600)throw Error('修改意见请控制在 1600 字以内。');
  return `${choice.instruction}\n${note}`;
}
const internalTerms=/\b(?:platformTextVersion|schemaVersion|JSON|schema|sourceIds)\b|结构校验|字段缺失/u;
const internalPath=/(?:^|\.)(?:platformTextVersion|schemaVersion)(?:\.|$)/u;
export const isSystemReviewIssue=value=>typeof value==='string'?internalTerms.test(value):internalPath.test(value?.path??'')||[value?.problem,value?.issue,value?.impact,value?.suggestion].some(x=>internalTerms.test(x??''));
export function reviewText(text=''){
  const labels={demoRules:'预演中的表达识别方式',demoFullRules:'预演中的完整表达判断方式',platformTextVersion:'课程文字版本',schemaVersion:'课程格式版本',JSON:'课程数据',schema:'课程格式',sourceIds:'材料来源',expectedIntent:'对话类型',completionCheck:'完成条件',speechAct:'表达意图',partnerReply:'伙伴回应',entryText:'伙伴开场白',continueText:'伙伴继续引导语',meaningZh:'目标含义',labelZh:'目标名称',learnerRoleZh:'学生角色',partnerRoleZh:'伙伴角色',instructionZh:'任务说明',outputVocabulary:'词汇',learnerNotes:'学生基础说明',sourceId:'材料来源',targetExpression:'完整表达',prerequisites:'前置活动'};
  // Translate explicit field paths only. "Practice" and "points" can occur
  // verbatim in the English dialogue cited by the reviewer.
  return String(text)
    .replace(/\bactivities\.(\d+)\.package\.turns\.(\d+)\.goal\.(practice\b(?:\.[A-Za-z0-9_-]+)*)/gu,
      (_,activity,turn,path)=>`情境 ${Number(activity)+1} · 第 ${Number(turn)+1} 句 · ${practiceFieldPath(path)}`)
    .replace(/\b(?:activities|tasks|goals)\.\d+(?:\.[A-Za-z0-9_-]+)+/gu,'对应课程内容')
    .replace(/\b(?:goal\.practice\b|practice(?=\.[A-Za-z]))(?:\.[A-Za-z0-9_-]+)*/gu,path=>practiceFieldPath(path.replace(/^goal\./u,'')))
    .replace(/\bhintZh\b/gu,'按需提示').replace(new RegExp(`\\b(${Object.keys(labels).join('|')})\\b`,'gu'),key=>labels[key]);
}
export function reviewPresentation(review={}){
  // Wording must not determine workflow or hide a reviewer's concern.
  const teaching=reviewText;
  const clean=items=>(items??[]).flatMap(x=>{
    const problem=teaching(x.problem??x.issue);if(!problem)return [];
    return [{...x,problem,issue:problem,...Object.fromEntries(['impact','suggestion','quote','reason'].map(key=>[key,teaching(x[key])]))}];
  });
  return {issues:(review.issues??[]).map(teaching).filter(Boolean),confirmed:clean(review.confirmed),unverified:clean(review.unverified),suggestions:clean(review.suggestions)};
}


// Navigation hints only: never treat a keyword match as proof that an AI opinion is correct.
export function reviewGroups(review,proposal){
  const groups=new Map();
  for(const [index,opinion] of review.issues.entries()){
    const technical=isSystemReviewIssue(opinion);
    const activities=proposal.activities.filter(a=>opinion.includes(a.id)||opinion.includes(a.title)||(a.package.tasks??a.package.stages??[]).some(t=>opinion.includes(t.id)||opinion.includes(t.titleZh)));
    const topic=technical?'系统规则核对':activities.length===1?activities[0].title:activities.length>1?'跨场景核对':'整课教学安排';
    const key=technical?'system':activities.map(a=>a.id).join('|');
    if(!groups.has(key))groups.set(key,{key,technical,topic,activities,items:[]});
    groups.get(key).items.push({index,opinion});
  }
  return [...groups.values()];
}
