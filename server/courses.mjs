import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { course, fixed, initialState, actionFor, fixedResponse, helpText, summarize } from './course.mjs';
import { checkCandidate } from './policy.mjs';
import { createPartyCourse } from './party-course.mjs';
import { createOralCourse } from './oral-course.mjs';

export const fruitAdapter={course,start:fixed.start,initialState,actionFor,fixedResponse,helpText,summarize,checkCandidate};
export const partyDraftPath=fileURLToPath(new URL('../data/imports/surprise-2026-10-03/draft.json',import.meta.url));
export const oralDraftPath=fileURLToPath(new URL('../data/imports/surprise-2026-10-03/oral-v1.json',import.meta.url));
export const warmupDraftPath=fileURLToPath(new URL('../data/imports/surprise-2026-10-03/warmup-v1.json',import.meta.url));

export function createCourses({party,oral,warmup,draftPath=partyDraftPath,oralPath=oralDraftPath,warmupPath=warmupDraftPath}={}) {
  const entries=new Map([[course.id,fruitAdapter]]);
  if(party) entries.set(party.course.id,party);
  else {
    try { const adapter=createPartyCourse(JSON.parse(readFileSync(draftPath,'utf8'))); entries.set(adapter.course.id,{...adapter,archived:draftPath === partyDraftPath}); }
    catch {}
  }
  let oralUnavailable=null;
  if(oral) entries.set(oral.course.id,oral);
  else if(draftPath === partyDraftPath) {
    try { const adapter=createOralCourse(JSON.parse(readFileSync(oralPath,'utf8'))); entries.set(adapter.course.id,adapter); }
    catch { oralUnavailable={id:'surprise-party-oral-v1',sceneId:'surprise-party',versionLabel:'和妈妈通话',title:'惊喜生日派对',available:false,reason:'本机任务包缺失或无效，请准备教材内容；水果场景仍可使用。'}; }
  }
  if(warmup) entries.set(warmup.course.id,warmup);
  else if(!oral && draftPath === partyDraftPath && oralPath === oralDraftPath) {
    try { const adapter=createOralCourse(JSON.parse(readFileSync(warmupPath,'utf8'))); entries.set(adapter.course.id,adapter); }
    catch {}
  }
  return {
    get:id=>entries.get(id),
    all:()=>[...entries.values()].filter(adapter=>!adapter.archived),
    list:()=>[...entries.values()].filter(adapter=>!adapter.archived).map(({course:selected})=>({id:selected.id,title:selected.title,description:selected.description,version:selected.version,
      sceneId:selected.sceneId ?? selected.id,versionLabel:selected.versionLabel,kind:selected.kind ?? 'fruit',reviewStatus:selected.reviewStatus,steps:selected.steps,stepNames:selected.stepNames ?? {},available:true,
      oneTimeCosts:selected.oneTimeCosts ?? null,notice:selected.notice ?? '本机开发样例，尚未审核。'})).concat(oralUnavailable ? [oralUnavailable] : [])
  };
}
