import {createOralCourse} from './oral-course.mjs';
import {completionEvidence} from './practice-results.mjs';

const text=value=>typeof value==='string'?value:'';
const normalized=value=>text(value).replaceAll('’',"'").replace(/\s+/gu,' ').trim();
const score=value=>Number.isFinite(value)&&value>=0&&value<=100?value:null;
const mode=value=>['audio','text'].includes(value)?value:'unknown';

// Read-only projection: no re-evaluation, persistence or external services.
// Never return state, provider diagnostics, audio hashes or private audit data.
export function lessonReview(row,feedback=[],view=row.public_view??{}) {
  const state=row.state??{},attempts=Array.isArray(state.attempts)?state.attempts:[];
  let definitions=[];
  try {
    if(row.definition?.kind==='oral'){
      const root=createOralCourse(JSON.parse(row.definition.packageSource));
      const course=root.forRole?root.forRole(state.learnerRoleId??view.learnerRoleId):root;
      definitions=course.definition.tasks.flatMap(task=>task.goals);
    }
  }catch{/* Old packages remain readable using their saved goal labels. */}
  if(!definitions.length)definitions=(view.completionEvidence??[]).map(g=>({id:g.id,labelZh:g.title}));
  let goals=Array.isArray(state.completedGoals)&&definitions.length?completionEvidence(state,definitions):view.completionEvidence??[];
  if(view.rehearsal){
    const relevant=new Set(attempts.flatMap(a=>[a.target,...(a.goalEvidence??[]).map(e=>e.goalId)]));
    goals=goals.filter(g=>relevant.has(g.id)).map(g=>({...g,completed:attempts.some(a=>!a.technicalError&&a.goalEvidence?.some(e=>e.goalId===g.id&&e.informationComplete===true)),evidence:g.evidence.filter(e=>attempts.some(a=>a.id===e.attemptId))}));
  }
  const projectedGoals=goals.map(g=>{
    const evidence=(g.evidence??[]).map(e=>({attemptId:text(e.attemptId)||null,text:text(e.text),inputMode:mode(e.inputMode)}));
    let category=!g.completed?(g.result==='skipped'?'skipped':'incomplete'):g.resultVersion!==1?'legacy':
      ['independent','assisted'].includes(g.result)?g.result:
      evidence.some(e=>e.inputMode==='text')&&!evidence.some(e=>e.inputMode==='audio')?'typed':'unverified';
    const basis=attempts.find(a=>!a.technicalError&&a.inputMode==='audio'&&a.goalEvidence?.some(e=>e.goalId===g.id&&e.informationComplete===true&&e.oralEvidence===true&&typeof e.unprompted==='boolean'&&Array.isArray(e.helpIds)));
    return {id:text(g.id),title:text(g.title),completed:g.completed===true,category,evidence,
      basisAttemptId:['independent','assisted'].includes(category)?text(basis?.id)||null:category==='typed'?evidence.find(e=>e.inputMode==='text')?.attemptId??null:null};
  });
  const language=state.languageReview??view.languageReview;
  const languageStatus=['ready','pending','unavailable'].includes(language?.status)?language.status:'not_generated';
  const availableSuggestions=languageStatus==='ready'&&Array.isArray(language.items)?language.items:[];
  const sentences=attempts.map(a=>{
    const inputMode=mode(a.inputMode),technicalFailure=Boolean(a.technicalError),original=text(a.transcript);
    const achieved=technicalFailure?[]:projectedGoals.filter(g=>g.completed&&g.evidence.some(e=>e.attemptId===a.id)&&a.goalEvidence?.some(e=>e.goalId===g.id&&e.informationComplete===true));
    const target=projectedGoals.find(g=>g.id===a.target);
    const raw=feedback.find(f=>f.attemptId===a.id);
    let pronunciation={status:inputMode==='text'?'not_applicable':technicalFailure?'technical_failure':raw?.status==='pending'?'pending':raw?'unavailable':'not_requested'};
    if(inputMode==='audio'&&!technicalFailure&&raw?.status==='succeeded'&&score(raw.accuracy)!==null&&score(raw.fluency)!==null){
      pronunciation={status:'succeeded',accuracy:raw.accuracy,fluency:raw.fluency,referenceText:text(raw.referenceText),
        words:(raw.words??[]).map(w=>({word:text(w.word),accuracy:score(w.accuracy),review:w.review===true&&score(w.accuracy)!==null}))};
    }
    const suggestions=technicalFailure?[]:availableSuggestions.filter(s=>s.attemptId===a.id&&['correction','natural'].includes(s.kind)&&normalized(s.original)&&normalized(original).includes(normalized(s.original)))
      .map(s=>({kind:s.kind,original:text(s.original),better:text(s.better),explanationZh:text(s.explanationZh)}));
    return {id:text(a.id),text:original,inputMode,technicalFailure,targetId:target?.id??null,targetTitle:target?.title??null,
      achievedGoals:achieved.map(g=>({id:g.id,title:g.title})),
      communication:technicalFailure?'unavailable':achieved.length?'confirmed':a.informationComplete===false&&target?'not_confirmed':'unrecorded',
      suggestions,pronunciation};
  });
  // With no stored attempts, show only saved evidence; never join by text or index.
  if(!Array.isArray(state.attempts))for(const goal of projectedGoals)for(const e of goal.evidence){
    const existing=e.attemptId&&sentences.find(s=>s.id===e.attemptId);
    if(existing){existing.achievedGoals.push({id:goal.id,title:goal.title});continue;}
    sentences.push({id:e.attemptId??`legacy-${sentences.length}`,text:e.text,inputMode:e.inputMode,technicalFailure:false,targetId:goal.id,targetTitle:goal.title,
      achievedGoals:goal.completed?[{id:goal.id,title:goal.title}]:[],communication:'unrecorded',suggestions:[],pronunciation:{status:e.inputMode==='text'?'not_applicable':'unrecorded'}});
  }
  const counts={independent:0,assisted:0,typed:0,unverified:0,legacy:0,incomplete:0,skipped:0};
  for(const goal of projectedGoals)counts[goal.category]++;
  const audio=sentences.filter(s=>s.inputMode==='audio'&&!s.technicalFailure);
  const coverage={spoken:audio.length,written:sentences.filter(s=>s.inputMode==='text'&&!s.technicalFailure).length,
    obtained:audio.filter(s=>s.pronunciation.status==='succeeded').length,pending:audio.filter(s=>s.pronunciation.status==='pending').length,
    unavailable:audio.filter(s=>s.pronunciation.status==='unavailable').length,notSent:audio.filter(s=>s.pronunciation.status==='not_requested').length,
    unrecorded:audio.filter(s=>s.pronunciation.status==='unrecorded').length,technicalFailures:sentences.filter(s=>s.technicalFailure).length};
  if(!Array.isArray(state.attempts)){
    // A single old utterance may be cited by several goals. Do not count those
    // citations as separate recordings, or pretend missing totals are zero.
    coverage.spoken=Number.isSafeInteger(view.outcome?.spoken)?view.outcome.spoken:null;
    coverage.written=Number.isSafeInteger(view.outcome?.written)?view.outcome.written:null;
    coverage.unrecorded=coverage.spoken;
  }
  return {version:1,scope:view.rehearsal?'sentence':'session',goals:projectedGoals,counts,completed:projectedGoals.filter(g=>g.completed).length,total:projectedGoals.length,
    sentences,coverage,language:{status:languageStatus,partial:language?.partial===true},evidenceLimited:!Array.isArray(state.attempts)||!projectedGoals.length};
}
