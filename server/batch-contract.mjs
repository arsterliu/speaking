import { requireValue } from './errors.mjs';
import { shape,text,stableJson } from './authoring-contract.mjs';
export const batchLimits=Object.freeze({pages:500,lessons:40,lessonPages:6,characters:30000,inputCharacters:110000});
const array=(v,max)=>requireValue(Array.isArray(v)&&v.length<=max,'BATCH_INVALID','拆课方案的列表不完整或超过本次容量。');
const strings=(v,max=6)=>{array(v,max);for(const s of v)text(s,500);};
export function pageNumbers(v,allowed,max=batchLimits.pages){
  try{array(v,max);requireValue(v.length&&new Set(v).size===v.length&&v.every(n=>Number.isInteger(n)&&allowed.includes(n)),'BATCH_INVALID','拆课方案必须引用本次有效来源页。');}
  catch(e){e.pageReferenceIssue={allowed:allowed.filter(Number.isSafeInteger).slice(0,500),received:Array.isArray(v)?v.filter(Number.isSafeInteger).slice(0,500):[],issue:!Array.isArray(v)?'type':!v.length?'empty':v.some(n=>!Number.isSafeInteger(n))?'type':new Set(v).size!==v.length?'duplicate':v.length>max?'count':'outside'};throw e;}
  return [...v].sort((a,b)=>a-b);
}
export function validateScan(v,pages){
  const check=(path,work)=>{try{return work();}catch(e){e.validationPath=path;throw e;}};
  check('scan',()=>shape(v,['summary','candidates','questions']));check('scan.summary',()=>text(v.summary,3000));
  check('scan.questions',()=>array(v.questions,5));
  for(const q of v.questions){check('scan.questions',()=>{shape(q,['question','pages']);text(q.question);});check('scan.questions.pages',()=>pageNumbers(q.pages,pages,6));}
  check('scan.candidates',()=>array(v.candidates,20));
  for(const c of v.candidates){check('scan.candidates',()=>shape(c,['title','pages','goals','note']));check('scan.candidates.title',()=>text(c.title,120));check('scan.candidates.pages',()=>pageNumbers(c.pages,pages));check('scan.candidates.goals',()=>strings(c.goals));check('scan.candidates.note',()=>text(c.note,500,true));}
  requireValue(stableJson(v).length<=14000,'BATCH_CAPACITY','单段拆课摘要过长，请缩小范围。');return structuredClone(v);
}
export function validatePlan(v,source){
  shape(v,['title','basis','directoryPages','lessons','unassigned','notes','questionResolutions']);text(v.title,120);
  requireValue(['source_directory','inferred'].includes(v.basis),'BATCH_INVALID','请说明拆课依据是目录还是内容建议。');
  array(v.directoryPages,10);if(v.basis==='source_directory')pageNumbers(v.directoryPages,source.readyPages,10);else requireValue(v.directoryPages.length===0,'BATCH_INVALID','内容推断不能冒充原材料目录。');
  array(v.lessons,batchLimits.lessons);requireValue(v.lessons.length,'BATCH_INVALID','未得到可供审阅的课程候选。');strings(v.notes,10);
  const ids=new Set(),used=new Map();
  for(const l of v.lessons){
    shape(l,['id','title','unit','pages','goals','prerequisites','reuseNote','dialogueSuitable','reason','questions']);
    requireValue(typeof l.id==='string'&&/^[a-z0-9-]{1,60}$/u.test(l.id)&&!ids.has(l.id),'BATCH_INVALID','课程标识重复或无效。');ids.add(l.id);
    text(l.title,120);text(l.unit,120,true);pageNumbers(l.pages,source.readyPages,batchLimits.lessonPages);strings(l.goals);requireValue(l.goals.length,'BATCH_INVALID','课程需有目标摘要。');strings(l.questions,40);text(l.reuseNote,500,true);text(l.reason,500,true);requireValue(typeof l.dialogueSuitable==='boolean'&&(l.dialogueSuitable||l.reason.trim()),'BATCH_INVALID','不适合对话的材料需说明原因。');
    array(l.prerequisites,10);for(const p of l.prerequisites){shape(p,['lessonId','reason','basis','sourcePages']);text(p.reason);requireValue(['explicit','suggested'].includes(p.basis),'BATCH_INVALID','请区分材料依据与教学建议。');array(p.sourcePages,6);if(p.basis==='explicit'||p.sourcePages.length)pageNumbers(p.sourcePages,source.readyPages,6);}
    for(const p of l.pages)used.set(p,[...(used.get(p)??[]),l]);
    requireValue(source.pages.filter(p=>l.pages.includes(p.number)).reduce((n,p)=>n+p.characters,0)<=batchLimits.characters,'BATCH_CAPACITY','单课文字超过3万字，请通过拆课意见缩小范围。');
    requireValue(source.pages.filter(p=>l.pages.includes(p.number)).reduce((n,p)=>n+(p.imageBytes??0),0)<=8*1024*1024,'BATCH_CAPACITY','单课图片超过8MB，请通过拆课意见缩小范围。');
  }
  const done=new Set(),visiting=new Set(),byId=new Map(v.lessons.map(l=>[l.id,l]));
  function visit(id){requireValue(!visiting.has(id),'BATCH_INVALID','课程先备提示不能形成循环。');if(done.has(id))return;visiting.add(id);for(const p of byId.get(id).prerequisites){requireValue(byId.has(p.lessonId)&&p.lessonId!==id,'BATCH_INVALID','先备提示引用了不存在的课程。');visit(p.lessonId);}visiting.delete(id);done.add(id);}
  for(const id of ids)visit(id);
  for(const lessons of used.values())if(lessons.length>1)requireValue(lessons.every(l=>l.reuseNote.trim()),'BATCH_INVALID','复用同一页的课程须说明用途，避免无意重复。');
  array(v.unassigned,batchLimits.pages);const unassigned=new Set();for(const x of v.unassigned){shape(x,['page','reason']);requireValue(source.readyPages.includes(x.page)&&!used.has(x.page)&&!unassigned.has(x.page),'BATCH_INVALID','未分配页与课程引用冲突。');text(x.reason);unassigned.add(x.page);}
  requireValue(source.readyPages.every(p=>used.has(p)||unassigned.has(p)),'BATCH_INVALID','存在未解释的遗漏页，不能直接采用拆课方案。');
  if(v.questionResolutions!==undefined){array(v.questionResolutions,500);for(const r of v.questionResolutions){
    shape(r,['questionId','lessonIds','handling','reason','sourcePages']);text(r.questionId,60);array(r.lessonIds,40);
    requireValue(r.lessonIds.length&&new Set(r.lessonIds).size===r.lessonIds.length&&r.lessonIds.every(id=>ids.has(id)),'BATCH_INVALID','疑点处理须对应本方案的课程。');
    requireValue(['resolved','out_of_scope'].includes(r.handling),'BATCH_INVALID','疑点处理方式无效。');text(r.reason,500);pageNumbers(r.sourcePages,source.readyPages);
  }}
  requireValue(stableJson(v).length<=65000,'BATCH_CAPACITY','拆课方案超过单次容量。');return structuredClone(v);
}
export function scanQuestions(scans){return scans.flatMap((scan,i)=>(scan.questions??[]).map((q,k)=>({id:`scan-${i+1}-question-${k+1}`,...q})));}
export function planRepairContext(failed,source,scans=[]){
  const candidate=failed.data,lessons=Array.isArray(candidate?.lessons)?candidate.lessons:[],unassigned=Array.isArray(candidate?.unassigned)?candidate.unassigned:[];
  const used=lessons.flatMap(l=>Array.isArray(l?.pages)?l.pages:[]).filter(Number.isSafeInteger),excluded=unassigned.map(x=>x?.page).filter(Number.isSafeInteger);
  const questions=scanQuestions(scans),seen=new Set(),resolutionReferenceIssues=[];
  for(const r of Array.isArray(candidate?.questionResolutions)?candidate.questionResolutions:[]){
    const q=questions.find(q=>q.id===r?.questionId),allowedLessonIds=q?lessons.filter(l=>Array.isArray(l?.pages)&&l.pages.some(p=>q.pages.includes(p))).map(l=>l.id):[];
    for(const id of Array.isArray(r?.lessonIds)?r.lessonIds:[]){const key=`${r.questionId}:${id}`;if(!allowedLessonIds.includes(id)||seen.has(key))resolutionReferenceIssues.push({questionId:r.questionId,invalidLessonId:id,allowedLessonIds,duplicate:seen.has(key)});seen.add(key);}
  }
  return{candidate,issue:failed.rule,missingPages:source.readyPages.filter(p=>!used.includes(p)&&!excluded.includes(p)),invalidPages:[...new Set([...used,...excluded].filter(p=>!source.readyPages.includes(p)))],conflictingUnassignedPages:excluded.filter(p=>used.includes(p)),resolutionReferenceIssues};
}
export function applyScanQuestions(proposal,scans,source){
  const result=validatePlan(proposal,source),questions=scanQuestions(scans),handled=new Set();
  for(const r of result.questionResolutions??[]){
    const q=questions.find(q=>q.id===r.questionId);requireValue(q,'BATCH_INVALID','疑点处理引用了不存在的材料疑点。');
    for(const id of r.lessonIds){const lesson=result.lessons.find(l=>l.id===id),key=`${q.id}:${id}`;
      const excluded=r.handling==='out_of_scope'&&q.pages.every(p=>result.unassigned.some(x=>x.page===p)&&r.sourcePages.includes(p));
      requireValue((lesson.pages.some(p=>q.pages.includes(p))||excluded)&&!handled.has(key),'BATCH_INVALID','疑点处理与课程来源无关或重复。');handled.add(key);
    }
  }
  for(const q of questions)for(const lesson of result.lessons)if(lesson.pages.some(p=>q.pages.includes(p))&&!handled.has(`${q.id}:${lesson.id}`)&&!lesson.questions.includes(q.question))lesson.questions.push(q.question);
  return validatePlan(result,source);
}
export function planDiff(before,after){const old=new Map(before.lessons.map(l=>[l.id,l])),next=new Map(after.lessons.map(l=>[l.id,l]));return [...new Set([...old.keys(),...next.keys()])].filter(id=>stableJson(old.get(id))!==stableJson(next.get(id))).map(id=>({id,before:old.get(id)??null,after:next.get(id)??null}));}
