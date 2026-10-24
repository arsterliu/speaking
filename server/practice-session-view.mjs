// Shared, explicit public contract for student practice and draft simulation.
export function practiceSessionView(view,row) {
  const attempts=view.attempts??[];
  return {id:row.id,taskId:row.task_id,title:row.title,courseTitle:view.courseTitle,versionId:row.version_id,
    activityId:row.activity_id,activityTitle:row.activity_title,status:view.status,revision:view.revision,
    expiresAt:view.expiresAt,step:view.step,instruction:view.instruction,progress:view.rehearsal?{current:1,total:1}:view.progress,
    needsHelp:view.needsHelp,rehearsal:view.rehearsal??null,
    taskView:view.taskView?Object.fromEntries(['titleZh','contextZh','learnerRoleZh','partnerRoleZh','helpGoals','pendingGoals','learnerRoleId','partnerRoleId','roleTransitionZh'].map(k=>[k,view.taskView[k]])):null,
    response:{text:view.response?.text??'',audioUrl:null,...(view.response?.dialogue?{dialogue:view.response.dialogue}:{}),...(view.response?.speaker?{speaker:view.response.speaker}:{})},
    conversation:(view.conversation??[]).map(m=>({id:m.id,role:m.role,text:m.text,inputMode:m.inputMode,...(m.dialogue?{dialogue:m.dialogue}:{})})),
    outcome:{spoken:attempts.filter(a=>a.inputMode==='audio'&&!a.technicalError).length,written:attempts.filter(a=>a.inputMode==='text').length,
      achieved:attempts.filter(a=>a.informationComplete).length,help:(view.helpHistory??[]).length,skipped:(view.skipped??[]).length}};
}
