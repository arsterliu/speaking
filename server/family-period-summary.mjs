import {goalResultCounts} from '../public/practice-results.js';
import {goalPracticeHistory} from './goal-practice.mjs';
const day=86400000;
const count=(row,key)=>Number.isSafeInteger(row.outcome?.[key])?Math.max(0,Math.min(10000,row.outcome[key])):0;

// Explicit family DTO: never spread session/public_view or return original speech.
export function familyPeriodSummary(sessions,tasks,{days,now}) {
  const from=now-days*day;
  const rows=sessions.filter(s=>new Date(s.started_at).getTime()>=from&&new Date(s.started_at).getTime()<=now);
  const activities=tasks.flatMap(task=>{
    const attempts=rows.filter(s=>s.task_id===task.id);
    if(!attempts.length)return [];
    const latest=new Map();
    for(const s of [...attempts].sort((a,b)=>new Date(b.started_at)-new Date(a.started_at)))if(!s.rehearsal&&!latest.has(s.activity_id))latest.set(s.activity_id,s);
    const originals=[...latest.values()],goals=originals.flatMap(s=>s.goals??[]);
    // This is a milestone, not a replacement of the original task result.
    const retries=attempts.filter(s=>s.rehearsal?.kind==='goal'&&s.status==='completed'&&count(s,'spoken')>0);
    const progress=goalPracticeHistory([...originals,...retries].map(s=>({
      id:s.id,status:s.status,activity_id:s.activity_id,public_view:{taskId:s.task_id,activityId:s.activity_id,
        versionId:s.versionId,learnerRoleId:s.roleId,rehearsal:s.rehearsal,completionEvidence:s.goals}
    })));
    const improved=originals.flatMap(s=>(s.goals??[]).filter(g=>g.id&&typeof g.title==='string'&&g.resultVersion===1&&g.completed&&g.result==='assisted'
      &&progress.get(s.id)?.get(g.id)?.latest==='independent').map(g=>g.title));
    return [{taskId:task.id,title:task.title,sessions:attempts.length,goalResults:goalResultCounts(goals),improvedGoals:[...new Set(improved)],
      spoken:attempts.reduce((n,s)=>n+count(s,'spoken'),0),written:attempts.reduce((n,s)=>n+count(s,'written'),0),help:attempts.reduce((n,s)=>n+count(s,'help'),0),
      completedGoals:[...new Set(goals.filter(g=>g.completed===true&&typeof g.title==='string').map(g=>g.title))],
      pendingGoals:[...new Set(goals.filter(g=>g.completed!==true&&typeof g.title==='string').map(g=>g.title))]}];
  });
  return {days,from:new Date(from).toISOString(),to:new Date(now).toISOString(),sessions:rows.length,tasks:activities};
}
