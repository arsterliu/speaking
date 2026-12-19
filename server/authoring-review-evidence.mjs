// Evidence checks establish that a critique refers to the current candidate.
// They do not prove a pedagogical judgement true.
import {courseDialogueIssues} from './course-dialogue-checks.mjs';
import {practicePointCovered} from './scene-practice.mjs';

// A confirmed quote can still be the only way the authored example covers
// its point. Surface the constraint to the next writer, keeping the finding.
export function practiceCoverageAtRisk(proposal, findings) {
  const risks=new Map();
  for(const finding of findings){
    const match=/^(activities\.(\d+)\.package\.turns\.(\d+)\.goal\.practice\.points\.(\d+))\.terms\.(\d+)$/u.exec(finding.path);
    if(!match||finding.severity!=='blocking')continue;
    const [,path,activity,turnIndex,pointIndex,termIndex]=match;
    const turns=proposal?.activities?.[activity]?.package?.turns;
    const turn=turns?.[turnIndex],point=turn?.goal?.practice?.points?.[pointIndex];
    if(!point?.terms?.[termIndex]?.includes(finding.quote)||!practicePointCovered(turn.text,point))continue;
    const terms=point.terms.filter((term,i)=>!findings.some(f=>f.severity==='blocking'
      &&f.path===path+'.terms.'+i&&term.includes(f.quote)));
    if(!practicePointCovered(turn.text,{terms})){
      risks.set(path,{path,turnId:turn.id,pointId:point.id,previousTurnId:turns[turnIndex-1]?.id});
    }
  }
  return [...risks.values()];
}

export function assessReview(review, proposal) {
  const result=assessEvidence(review,proposal),detected=courseDialogueIssues(proposal);
  if(!detected.length)return result;
  const confirmed=[...detected.map(f=>({...f,issue:f.problem})),...(result.confirmed??[])];
  const unique=[...new Map(confirmed.map(f=>[JSON.stringify([f.path,f.quote,f.issue]),f])).values()];
  return{...result,ready:false,confirmed:unique,suggestions:result.suggestions??[],unverified:result.unverified??[],
    issues:[...new Set([...unique.map(f=>f.issue),...(result.issues??[])])],findings:[...(review.findings??[]),...detected]};
}
function assessEvidence(review, proposal) {
  if(!review.findings){
    if(review.ready)return review;
    return {...review,confirmed:[],suggestions:[],unverified:review.issues.map(issue=>({issue,reason:'旧格式意见没有位置与原文证据，需要人工核实。'}))};
  }
  const confirmed=[],suggestions=[],unverified=[];
  for(const finding of review.findings){
    const item={...finding,issue:finding.problem};
    let value=proposal;
    const path=finding.path.split('.');
    const safe=path.length<=12&&path.every(key=>/^(?:[a-zA-Z][a-zA-Z0-9]*|0|[1-9][0-9]*)$/u.test(key)&&!['constructor','prototype','__proto__'].includes(key));
    if(safe)for(const key of path)value=value&&Object.hasOwn(value,key)?value[key]:undefined;
    const reason=finding.category==='structure'?'结构问题由程序校验，不采纳模型的结构判断。'
      :!safe||typeof value!=='string'||!value.includes(finding.quote)?'未提供可核对的文本位置与原文，不能据此自动修改。':null;
    // Evidence confidence and pedagogical severity are independent. A missing
    // text citation must never promote an optional suggestion into a blocker.
    if(finding.severity==='suggestion')suggestions.push(reason?{...item,reason}:item);
    else if(reason)unverified.push({...item,reason});
    else confirmed.push(item);
  }
  return {ready:!confirmed.length&&!unverified.length,issues:[...confirmed,...unverified].map(x=>x.issue),summary:review.summary,confirmed,suggestions,unverified,findings:review.findings};
}
