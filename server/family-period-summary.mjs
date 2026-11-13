import {goalResultCounts} from '../public/practice-results.js';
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
    const goals=[...latest.values()].flatMap(s=>s.goals??[]);
    return [{taskId:task.id,title:task.title,sessions:attempts.length,goalResults:goalResultCounts(goals),
      spoken:attempts.reduce((n,s)=>n+count(s,'spoken'),0),written:attempts.reduce((n,s)=>n+count(s,'written'),0),help:attempts.reduce((n,s)=>n+count(s,'help'),0),
      completedGoals:[...new Set(goals.filter(g=>g.completed===true&&typeof g.title==='string').map(g=>g.title))],
      pendingGoals:[...new Set(goals.filter(g=>g.completed!==true&&typeof g.title==='string').map(g=>g.title))]}];
  });
  return {days,from:new Date(from).toISOString(),to:new Date(now).toISOString(),sessions:rows.length,tasks:activities};
}
