import {createOralCourse} from './oral-course.mjs';

const normalize=value=>typeof value==='string'?value.normalize('NFKC').replaceAll('’',"'").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/gu)?.join(' ')??'':'';
// Reciprocal social formulas can legitimately be said by both participants.
const reciprocal=/^(?:hi|hello|hey|good (?:morning|afternoon|evening|night)|nice to meet you(?: too)?|thank you(?: very much)?|thanks(?: a lot)?|you'?re welcome|goodbye|bye|see you(?: later)?)$/u;

export function courseDialogueIssues(proposal){
  const issues=[];
  for(const [ai,activity]of (proposal?.activities??[]).entries())for(const [ti,task]of (activity.package?.tasks??[]).entries()){
    const fields=[['entryText',task.entryText],['continueText',task.continueText],...(task.goals??[]).flatMap((goal,gi)=>[[`goals.${gi}.partnerReply`,goal.partnerReply],[`goals.${gi}.clarification.prompt`,goal.clarification?.prompt]])];
    for(const [field,line]of fields){
      const value=normalize(line);if(!value||reciprocal.test(value))continue;
      const goal=(task.goals??[]).find(g=>normalize(g.help?.example)===value);if(!goal)continue;
      issues.push({category:'role',severity:'blocking',path:`activities.${ai}.package.tasks.${ti}.${field}`,quote:line,
        problem:`「${task.titleZh}」把学生（${task.learnerRoleZh}）的目标表达同时配置成了伙伴（${task.partnerRoleZh}）台词。`,
        impact:'预演和学生练习会按该字段直接播放，伙伴将代说学生本应完成的表达。',
        suggestion:`保留学生表达范本「${goal.help.example}」，将此字段改为${task.partnerRoleZh}在当前情境中对${task.learnerRoleZh}的回应或自然引导，不代替学生完成目标。`});
    }
  }
  return issues;
}

// These are dry runs of the same deterministic adapter used in preview and
// student practice. No model, speech provider, database write or goal credit.
export function courseDialogueTraces(proposal,{reverseGoals=false}={}){
  return (proposal?.activities??[]).flatMap(activity=>{
    if(activity.package.schemaVersion==='oral-scene-package-v1'){
      const adapter=createOralCourse(activity.package);
      return adapter.availableRoles.map(role=>({activityId:activity.id,activityTitle:activity.title,learnerRoleId:role.id,learnerRoleZh:role.nameZh,
        turns:activity.package.turns.map((t,index)=>({speaker:activity.package.roles.find(r=>r.id===t.speakerRoleId).nameZh,addressee:activity.package.roles.find(r=>r.id===t.addresseeRoleId).nameZh,text:t.text,path:`turns.${index}.text`,performedBy:t.speakerRoleId===role.id?'student':'AI'}))}));
    }
    const adapter=createOralCourse(activity.package),tasks=activity.package.tasks;
    let state=adapter.initialState();const turns=[];
    const add=(speaker,text,path,to)=>turns.push({speaker,addressee:to,text,path});
    add(tasks[0].partnerRoleZh,adapter.start,`tasks.0.entryText`,tasks[0].learnerRoleZh);
    for(let count=0;state.step!=='done'&&count<20;count++){
      const ti=tasks.findIndex(t=>t.goals.some(g=>g.id===state.step)),task=tasks[ti];
      const pending=task.goals.filter(g=>![...state.completedGoals,...state.skipped].includes(g.id)),goal=reverseGoals?pending.at(-1):pending[0],gi=task.goals.indexOf(goal);
      add(task.learnerRoleZh,goal.help.example,`tasks.${ti}.goals.${gi}.help.example`,task.partnerRoleZh);
      const decision=adapter.actionFor({intent:goal.expectedIntent,goalIds:[goal.id],targetExpression:true},state),nextIndex=tasks.findIndex(t=>t.goals.some(g=>g.id===decision.next.step));
      const reply=Boolean(goal.partnerReply),finished=nextIndex<0&&!reply,from=reply?task:tasks[nextIndex];
      const path=reply?`tasks.${ti}.goals.${gi}.partnerReply`:finished?'fixed.complete':nextIndex===ti?`tasks.${ti}.continueText`:`tasks.${nextIndex}.entryText`;
      add(finished?'练习提示':from.partnerRoleZh,decision.action.baseline,path,task.learnerRoleZh);state=decision.next;
    }
    return{activityId:activity.id,activityTitle:activity.title,turns};
  });
}
