import { createOralCourse } from './oral-course.mjs';
import { requireValue } from './errors.mjs';
import { prepareGeneratedPackage } from './platform-practice-texts.mjs';
import { sceneRoleIssues } from './scene-roles.mjs';
import {courseDialogueIssues} from './course-dialogue-checks.mjs';
import {sceneExampleIssues} from './scene-example-check.mjs';
import {mergeTeachingActivity} from './teaching-activity-edit.mjs';

export const authoringPurposes = ['understand', 'generate', 'review'];
export function stableJson(value) { return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(k => [k,item[k]])) : item); }
export const uuid = value => { requireValue(typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value), 'INVALID_ID', '标识无效。'); return value; };
export function shape(value, allowed) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => allowed.includes(k)), 'AUTHORING_INVALID', '内容包含不支持的字段。');
}
export function text(value, max = 500, optional = false) {
  requireValue(typeof value === 'string' && value.length <= max && (optional || value.trim()) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value), 'AUTHORING_INVALID', '请填写长度合适的文本。'); return value.trim();
}
const lines = (value, max = 10) => { requireValue(Array.isArray(value) && value.length <= max, 'AUTHORING_INVALID', '内容列表过长或不完整。'); return value.map(x => text(x)); };
export function validateUnderstanding(input, sources) {
  const check=(path,work)=>{try{return work();}catch(e){e.validationPath=path;throw e;}};
  shape(input, ['summary', 'facts', 'questions', 'assumptions']);check('summary',()=>text(input.summary,3000));
  check('questions',()=>lines(input.questions,5));check('assumptions',()=>lines(input.assumptions));
  check('facts',()=>requireValue(Array.isArray(input.facts) && input.facts.length <= 60, 'AUTHORING_INVALID', '材料事实不完整。'));
  for (const fact of input.facts)check('facts.source',()=>{shape(fact, ['text', 'sourceId', 'certainty']); text(fact.text); requireValue(sources.some(s => s.id === fact.sourceId) && ['explicit','qualified','simulation'].includes(fact.certainty), 'SOURCE_INVALID', '材料事实缺少有效来源。');});
  return structuredClone(input);
}
export function validateProposal(input, sources, { existing, targetActivity, targetStage, generated = false } = {}) {
  if(targetStage!=null){
    requireValue(existing&&targetActivity,'AUTHORING_INVALID','教学活动修改需要当前课时和完整情境。');
    return validateProposal(mergeTeachingActivity(input,existing,targetActivity,targetStage),sources);
  }
  shape(input, ['schemaVersion','title','description','objectives','learnerNotes','assumptions','activities','samples']);
  requireValue(input.schemaVersion === 'course-proposal-v1', 'AUTHORING_INVALID', '课程方案版本无效。');
  text(input.title, 120); text(input.description, 500); text(input.learnerNotes); lines(input.objectives, 6); lines(input.assumptions);
  requireValue(input.objectives.length && Array.isArray(input.activities) && input.activities.length >= 1 && input.activities.length <= 3, 'AUTHORING_INVALID', '单课需要 1—3 个足够完成目标的对话活动。');
  const ids = new Set(), output = structuredClone(input);
  for (const a of output.activities) {
    shape(a, ['id','title','type','minutes','prerequisites','package']);
    requireValue(/^[a-z0-9-]{1,60}$/u.test(a.id) && !ids.has(a.id) && a.type === 'dialogue' && Number.isInteger(a.minutes) && a.minutes >= 1 && a.minutes <= 30, 'AUTHORING_INVALID', '对话活动标识或时长无效。');
    requireValue(Array.isArray(a.prerequisites) && a.prerequisites.every(id => ids.has(id)), 'AUTHORING_INVALID', '活动依赖须指向本课前面的活动。'); ids.add(a.id); text(a.title, 120);
    const pkg = generated && (!targetActivity || a.id === targetActivity) ? (a.package = prepareGeneratedPackage(a.package)) : a.package;
    if(pkg?.schemaVersion==='oral-scene-package-v1'){
      requireValue(Array.isArray(pkg.sources)&&pkg.sources.length&&pkg.sources.every(s=>s&&sources.some(p=>p.id===s.id)),'SOURCE_INVALID','情境引用了未选用的材料。');
      pkg.sources=pkg.sources.map(s=>structuredClone(sources.find(p=>p.id===s.id)));
      try{
        const adapter=createOralCourse(pkg);
        if (!targetActivity || a.id===targetActivity) {
          const issues=sceneExampleIssues(adapter).filter(i=>i.severity==='blocking');
          if (issues.length) throw Object.assign(new Error(issues[0].problem),{code:'AUTHORING_INVALID',validationIssues:issues});
        }
      }catch(e){
        if(e.validationIssues) {
          const activityIndex=output.activities.indexOf(a);
          e.validationIssues=e.validationIssues.map(issue=>({...issue,activityIndex,path:`activities.${activityIndex}.package.${issue.path}`}));
          e.validationPath??=e.validationIssues[0]?.path;
        }
        throw e;
      }
      continue;
    }
    shape(pkg, ['schemaVersion','id','sceneId','title','description','versionLabel','published','reviewStatus','prerequisiteNoteZh','sources','facts','tasks','outputVocabulary','fixed','platformTextVersion','rolePlan']);
    requireValue(Array.isArray(pkg.facts) && pkg.facts.length <= 60 && Array.isArray(pkg.outputVocabulary) && pkg.outputVocabulary.length <= 300 && pkg.outputVocabulary.every(x => typeof x === 'string' && x.length <= 100), 'AUTHORING_INVALID', '任务包超过单课容量。');
    requireValue(pkg && Array.isArray(pkg.sources) && pkg.sources.length && pkg.sources.every(s => sources.some(p => p.id === s.id)), 'SOURCE_INVALID', '活动引用了未选用的材料。');
    // The model cannot invent source metadata or publish its output.
    pkg.sources = pkg.sources.map(s => structuredClone(sources.find(p => p.id === s.id)));
    requireValue(pkg.published === false && pkg.reviewStatus === 'development-unreviewed', 'AUTHORING_INVALID', '生成方案只能保存为未审核草稿。');
    try{
      const adapter = createOralCourse(pkg); requireValue(adapter.course, 'AUTHORING_INVALID', '课程无法进入预演。');
      const issues = sceneRoleIssues(pkg, {required: generated && (!targetActivity || a.id === targetActivity)});
      if(issues.length)throw Object.assign(new Error('课程人物安排需要补充或修正。'),{code:'AUTHORING_INVALID',validationIssues:issues});
    }
    catch(e){if(e.validationIssues)e.validationIssues=e.validationIssues.map(issue=>({...issue,activityIndex:output.activities.indexOf(a),path:`activities.${output.activities.indexOf(a)}.package.${issue.path}`}));throw e;}
  }
  requireValue(Array.isArray(output.samples) && output.samples.length <= (output.activities.some(a=>a.package.schemaVersion==='oral-scene-package-v1')?30:15), 'AUTHORING_INVALID', '预演样例数量无效。');
  for (const sample of output.samples) {
    shape(sample, ['activityId','kind','inputs','expected','roleId']);
    requireValue(ids.has(sample.activityId) && ['normal','negative','clarification','help'].includes(sample.kind) && Array.isArray(sample.inputs) && sample.inputs.length <= 20, 'AUTHORING_INVALID', '预演样例无效。');
    sample.inputs.forEach(x => text(x, 500)); text(sample.expected);
    if(sample.roleId!==undefined)requireValue(output.activities.find(a=>a.id===sample.activityId)?.package.roles?.some(r=>r.id===sample.roleId&&r.playable),'AUTHORING_INVALID','预演样例必须对应本课的可选角色。');
    if(output.activities.find(a=>a.id===sample.activityId)?.package.schemaVersion==='oral-scene-package-v1')requireValue(sample.roleId!==undefined,'AUTHORING_INVALID','完整情境的预演样例须指定角色。');
  }
  for(const a of output.activities.filter(a=>a.package.schemaVersion==='oral-scene-package-v1'))for(const r of a.package.roles.filter(r=>r.playable))requireValue(output.samples.some(s=>s.activityId===a.id&&s.roleId===r.id&&s.kind==='normal'&&s.inputs.length),'AUTHORING_INVALID','每个可选角色都需要正常交流样例。');
  if (existing && targetActivity) {
    requireValue(existing.activities.some(a => a.id === targetActivity), 'AUTHORING_INVALID', '没有这个活动。');
    const changed = output.activities.find(a => a.id === targetActivity); requireValue(changed, 'AUTHORING_INVALID', '局部修改必须保留目标活动。');
    // Server, rather than an LLM promise, preserves all unrelated content.
    const merged = { ...structuredClone(existing), activities: existing.activities.map(a => a.id === targetActivity ? changed : structuredClone(a)),
      samples: [...existing.samples.filter(s => s.activityId !== targetActivity), ...output.samples.filter(s => s.activityId === targetActivity)] };
    return validateProposal(merged, sources);
  }
  const dialogueIssues=courseDialogueIssues(output);
  if(dialogueIssues.length)throw Object.assign(new Error('学生表达与伙伴台词存在归属冲突，请按具体位置修正。'),{code:'AUTHORING_INVALID',validationPath:dialogueIssues[0].path,validationIssues:dialogueIssues.map(i=>({...i,rule:i.problem,summary:i.problem}))});
  return output;
}
// Recheck retained candidates with today's validator, including legacy failures
// which saved only a broad category. Never trust model-supplied diagnostics.
export function proposalRepairIssues(failure,sources){
  if(!failure?.data||!Array.isArray(sources))return [];
  try{validateProposal(failure.data,sources,{generated:true});return [];}
  catch(e){return (e.validationIssues??[]).slice(0,30);}
}
export function validateReview(input) {
  const check=(path,work)=>{try{return work();}catch(e){e.validationPath=path;throw e;}};
  if(input&&Object.hasOwn(input,'findings')){
    check('review',()=>shape(input,['summary','findings']));
    check('review.summary',()=>text(input.summary,2000));
    check('review.findings',()=>requireValue(Array.isArray(input.findings)&&input.findings.length<=15,'AUTHORING_INVALID','复核意见数量无效。'));
    for(const [i,f] of input.findings.entries()){
      const at='review.findings.'+i;
      check(at,()=>shape(f,['category','severity','path','quote','problem','impact','suggestion']));
      check(at+'.category',()=>requireValue(['structure','source','role','language','sequence','goal','safety'].includes(f.category),'AUTHORING_INVALID','复核问题类型无效。'));
      check(at+'.severity',()=>requireValue(['blocking','suggestion'].includes(f.severity),'AUTHORING_INVALID','复核问题级别无效。'));
      for(const field of ['path','quote','problem','impact','suggestion'])
        check(at+'.'+field,()=>text(f[field],field==='path'?250:500));
    }
    return structuredClone(input);
  }
  check('review',()=>shape(input, ['ready','issues','summary']));
  check('review.ready',()=>requireValue(typeof input.ready === 'boolean', 'AUTHORING_INVALID', '复核结论无效。'));
  check('review.issues',()=>lines(input.issues, 15));
  check('review.summary',()=>text(input.summary, 2000));
  check('review.consistency',()=>requireValue(!input.ready || input.issues.length === 0, 'AUTHORING_INVALID', '有待修订问题的方案不能标记为通过。'));
  return structuredClone(input);
}
export function proposalDiff(before, after) {
  const result = [];
  for (const key of ['title','description','objectives','learnerNotes','assumptions','samples']) if (stableJson(before[key]) !== stableJson(after[key])) result.push({ field: key, before: before[key], after: after[key] });
  for (const id of new Set([...before.activities, ...after.activities].map(a => a.id))) {
    const a = before.activities.find(a => a.id === id), b = after.activities.find(a => a.id === id);
    if (stableJson(a) !== stableJson(b)) result.push({ field: `activity:${id}`, before: a ?? null, after: b ?? null });
  }
  return result;
}
