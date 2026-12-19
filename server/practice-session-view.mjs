// Shared, explicit public contract for student practice and draft simulation.
import {teachingProgress} from '../public/course-structure.js';
export function practiceRoleCast(pkg,roleId) {
  if(!pkg)return null;
  if(pkg.schemaVersion==='oral-scene-package-v1'){
    const learner=pkg.roles.find(r=>r.id===roleId&&r.playable);
    return learner?{learner:{id:learner.id,nameZh:learner.nameZh},partners:pkg.roles.filter(r=>r.id!==roleId).map(r=>({id:r.id,nameZh:r.nameZh}))}:null;
  }
  if(pkg.rolePlan){
    const learner=pkg.rolePlan.roles.find(r=>r.id===pkg.rolePlan.learnerRoleId);
    return learner?{learner:{id:learner.id,nameZh:learner.nameZh},partners:pkg.rolePlan.roles.filter(r=>r.kind==='partner').map(r=>({id:r.id,nameZh:r.nameZh}))}:null;
  }
  const tasks=pkg.tasks??[],learners=new Set(tasks.map(t=>t.learnerRoleZh));
  if(learners.size!==1||!tasks[0]?.learnerRoleZh)return null;
  const partners=new Map(tasks.filter(t=>t.partnerRoleZh).map(t=>[t.partnerRoleId??t.partnerRoleZh,{id:t.partnerRoleId??null,nameZh:t.partnerRoleZh}]));
  return {learner:{id:null,nameZh:tasks[0].learnerRoleZh},partners:[...partners.values()]};
}

export function practiceSessionView(view,row,pkg) {
  const attempts=view.attempts??[];
  return {id:row.id,taskId:row.task_id,...(view.resultVersion===1?{resultVersion:1}:{}),title:row.title,courseTitle:view.courseTitle,versionId:row.version_id,
    ...teachingProgress(pkg,view),
    activityId:row.activity_id,activityTitle:row.activity_title,status:view.status,revision:view.revision,...(row.definition?.art?{art:row.definition.art}:{}),
    expiresAt:view.expiresAt,step:view.step,instruction:view.instruction,progress:view.rehearsal?{current:1,total:1}:view.progress,
    needsHelp:view.needsHelp,...(view.canFocusHint?{canFocusHint:true}:{}),...(view.focusHintShown?{focusHintShown:true}:{}),
    ...(view.status==='active'&&view.canContinueAnswer===true?{canContinueAnswer:true}:{}),
    ...(view.redundantHints?{redundantHints:view.redundantHints}:{}),
    rehearsal:view.rehearsal??null,learnerRoleId:view.learnerRoleId,...(pkg?{roleCast:practiceRoleCast(pkg,view.learnerRoleId)}:{}),
    taskView:view.taskView?Object.fromEntries(['titleZh','contextZh','learnerRoleZh','partnerRoleZh','helpGoals','pendingGoals','learnerRoleId','partnerRoleId','roleTransitionZh'].map(k=>[k,view.taskView[k]])):null,
    response:{text:view.response?.text??'',audioUrl:null,...(view.response?.dialogue?{dialogue:view.response.dialogue}:{}),...(view.response?.dialogueTurns?{dialogueTurns:view.response.dialogueTurns}:{}),...(view.response?.speaker?{speaker:view.response.speaker}:{})},
    ...(view.response?.audioSegments?{responseTiming:view.response.audioSegments}:{}),
    languageReview:view.languageReview??null,
    tutoring:view.response?.tutoring===true,
    practiceResponse:view.practiceResponse?{text:view.practiceResponse.text,dialogue:view.practiceResponse.dialogue,audioUrl:null}:null,
    conversation:(view.conversation??[]).map(m=>({id:m.id,role:m.role,kind:m.kind,text:m.text,inputMode:m.inputMode,...(m.dialogue?{dialogue:m.dialogue}:{})})),
    outcome:{spoken:attempts.filter(a=>a.inputMode==='audio'&&!a.technicalError).length,written:attempts.filter(a=>a.inputMode==='text').length,
      achieved:attempts.filter(a=>a.informationComplete&&!a.technicalError).length,help:(view.helpHistory??[]).length,skipped:(view.skipped??[]).length}};
}
