import {createDesignHelpers} from './workspace-design.js';

const labels={assisted:'提示后说出',incomplete:'开口后仍待确认',skipped:'跳过',typed:'仅打字',technical:'处理失败',unverified:'依据不足',independent:'独立说出'};
const delayedLabels={independent:'首次就独立说出',retried:'再试后独立说出',assisted:'引导后说出',incomplete:'尚未完成'};
const priority=({counts:c})=>c.assisted+c.incomplete+c.skipped+c.typed;
const focus=category=>['assisted','incomplete','skipped','typed'].includes(category);
export const needsPractice=s=>s.needsPractice??(!s.completed||!s.spoken||s.help||s.skipped||s.review);

// Both the class and each student's history use the same server projection.
export function goalProgressReport({el,p,button},report,{showStudents,assignmentEditor}={}){
  const {disclosure}=createDesignHelpers({el,p});
  const groups=[...(report.goalProgress??[])].sort((a,b)=>priority(b)-priority(a)||b.improved-a.improved);
  const targets=[];
  const byStudent=new Map(report.students.map(s=>[s.id,{name:s.name,focus:[],targetKeys:[],improved:[],variant:[],technical:false,
    summary:el('div',{class:'goal-follow-summary'})}]));
  const multipleActivities=new Set(groups.map(g=>g.activityId)).size>1;
  function goalRow(goal,index){
    const title=[multipleActivities&&goal.activityTitle,goal.roleTitle,goal.stageTitle,goal.title].filter(Boolean).join(' · ');
    const key=`goal-${index}`;
    if(priority(goal))targets.push([key,`待练 · ${title}`]);
    const members=goal.students.filter(member=>byStudent.has(member.id)).map(member=>({...member}));
    for(const member of members){
      const student=byStudent.get(member.id);
      if(focus(member.latest)){student.focus.push(title);student.targetKeys.push(key);}
      if(member.latest==='technical')student.technical=true;
      if(member.improved)student.improved.push(title);
      if(member.variantIndependent)student.variant.push(title);
    }
    const headline=Object.entries(labels).filter(([key])=>goal.counts[key]).map(([key,label])=>`${label} ${goal.counts[key]} 人`);
    if(goal.improved)headline.push(`有进步 ${goal.improved} 人`);
    if(goal.variantIndependent)headline.push(`换情境后曾独立说出 ${goal.variantIndependent} 人`);
    const delayed=Object.entries(delayedLabels).map(([kind,label])=>{
      const n=members.filter(m=>m.delayedReview?.result===kind).length;
      return n?`${label} ${n} 人`:null;
    }).filter(Boolean);
    const notesByMember=new Map(),status=el('span',{class:'form-note'}),list=el('div',{class:'goal-group-results'});
    const row=disclosure(el('span',{class:'goal-group-title'},el('strong',{},title),el('br'),el('span',{class:'form-note'},headline.join(' · ')),
      delayed.length?el('span',{class:'form-note'},'隔天复习 · '+delayed.join(' · ')):null,status),
      priority(goal)&&showStudents?button(`查看待练此目标的 ${priority(goal)} 人`,()=>showStudents(key),'secondary small'):null,list);
    function draw(){
      const names=new Map();
      for(const member of members){
        const student=byStudent.get(member.id);
        const {delayedReview:review,goalAssignment:assigned}=member;
        const notes=[];
        if(review&&delayedLabels[review.result])notes.push(`隔了 ${review.days} 天，${delayedLabels[review.result]}`);
        if(assigned)notes.push(`${assigned.variantId?'换情境':'原情境'}复练${assigned.status==='completed'?'已完成':'待完成'}`);
        if(notes.length){
          if(!notesByMember.has(member.id)){
            const note=p('');notesByMember.set(member.id,note);student.summary.append(note);
          }
          notesByMember.get(member.id).textContent=`「${title}」${notes.join(' · ')}`;
        }
        const changes=[];
        if(member.first!==member.latest)changes.push(`首次${labels[member.first]}`);
        if(member.variantIndependent)changes.push('换情境后曾独立说出');
        if(member.lastObservation&&member.lastObservation!==member.latest)changes.push(`最近一次${labels[member.lastObservation]}，保留上次结果`);
        changes.push(...notes);
        if(!names.has(member.latest))names.set(member.latest,[]);
        names.get(member.latest).push(student.name+(changes.length?`（${changes.join('，')}）`:''));
      }
      const assigned=members.filter(m=>m.goalAssignment);
      const done=assigned.filter(m=>m.goalAssignment.status==='completed').length;
      status.textContent=assigned.length?`目标复练 · 已完成 ${done} 人 · 待完成 ${assigned.length-done} 人`:'';
      const candidates=members.filter(m=>m.assignable===true&&m.goalAssignment?.status!=='pending')
        .map(m=>({id:m.id,name:byStudent.get(m.id).name,suggested:focus(m.latest),label:labels[m.latest]}));
      const editor=candidates.length&&assignmentEditor?assignmentEditor(goal,candidates,({studentIds,variantId})=>{
        for(const m of members)if(studentIds.includes(m.id))m.goalAssignment={status:'pending',variantId};
        draw();
        row.querySelector('summary').focus();
      }):null;
      list.replaceChildren(...[editor,...Object.entries(labels).filter(([key])=>names.has(key)).map(([key,label])=>
        el('div',{},el('strong',{},label),p(names.get(key).join('、'))))].filter(Boolean));
    }
    draw();
    return row;
  }
  const rows=groups.map(goalRow),overview=[];
  if(rows.length){
    const students=[...byStudent.values()];
    overview.push(el('h4',{},'沟通目标进展'),
      p(`${students.filter(s=>s.focus.length).length} 人有待练目标 · ${students.filter(s=>s.improved.length).length} 人有进步`),
      p('按待练人数排序。展开目标可查看学生和隔天复习情况。','form-note'),
      ...rows.slice(0,3));
    if(rows.length>3)overview.push(disclosure(`查看其余 ${rows.length-3} 个目标`,...rows.slice(3)));
  }
  return {overview,byStudent,targets};
}

export function practiceAdvice(student,progress){
  if(!student.started)return '先提醒学生开始原任务';
  const messages=[];
  if(!student.completed)messages.push('继续完成整课');
  if(progress?.technical)messages.push('检查录音和网络后再试');
  else if(!student.spoken)messages.push('试着开口说');
  if(progress?.focus.length)messages.push(`先练「${progress.focus[0]}」`);
  else if(student.needsPractice===undefined||student.needsPractice&&!messages.length){
    if(student.help)messages.push('再练练用过提示的句子');
    if(student.skipped)messages.push('补练跳过的步骤');
    if(student.review)messages.push('一起再练练重点词语');
  }
  return messages.join('，');
}

export function practiceRecordTitle(row,status,date){
  const {rehearsal,taskComplete}=row.result;
  const kind=rehearsal?.kind==='goal'?(rehearsal.variant?'换情境练习':'目标复练'):rehearsal?'单句练习':null;
  const state=!rehearsal&&taskComplete===false&&row.status==='completed'?'本次结束，目标未全部完成':status;
  return [row.activityTitle,kind,state,date].filter(Boolean).join(' · ');
}

export function firstSpeechNote(view){
  if(view.rehearsal||!Number.isFinite(view.firstSpokenMs)||view.firstSpokenMs<0)return null;
  const seconds=Math.ceil(view.firstSpokenMs/1000);
  const time=seconds<60?`${seconds} 秒`:`${Math.floor(seconds/60)} 分 ${seconds%60} 秒`;
  return `本次从开始练习到首次有效语音提交用时 ${time}，可能含听对话和暂离时间，仅供课堂观察。`;
}
