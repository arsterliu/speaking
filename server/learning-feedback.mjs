import {learningTaskComplete} from './learning-completion.mjs';
import {delayedPractice} from './delayed-review.mjs';
export function feedbackDto(row,now=Date.now()) {
  const status=row.status==='pending'&&new Date(row.expires_at).getTime()<=now?'unknown':row.status;
  return {id:row.id,attemptId:row.attempt_id,referenceText:row.reference_text,originalText:row.original_text,
    status,createdAt:row.created_at,scoreVersion:row.score_version,
    ...(status==='succeeded'?{accuracy:row.result.accuracy,fluency:row.result.fluency,words:row.result.words}:{}),
    message:status==='succeeded'?'分数供练习参考，不能判断具体哪个音读错了，可以和老师一起再练练。':status==='pending'?'发音反馈还在准备中，你可以继续练习。':'这次没能生成发音反馈，刚才的练习记录已保存。'};
}
export async function readFeedback(tx,tenantId,sessionId,now=Date.now()) {
  return (await tx.query('SELECT * FROM speaking.learning_assessments WHERE tenant_id=$1 AND session_id=$2 ORDER BY created_at',[tenantId,sessionId])).rows.map(row=>feedbackDto(row,now));
}

// The student projection gets one learner's history at a time. Split the
// class by membership id first, preserving the same newest-first ordering.
// Only the interval and outcome belong in the report, not the source link.
export function attachDelayedReviews(rows,now) {
  const histories=new Map();
  for(const row of rows){
    // This field is derived from the retained history, never from a saved
    // snapshot that may outlive a cleared source or an intervening attempt.
    if(row.result?.delayedReview)delete row.result.delayedReview;
    if(!row.id||!row.studentId||!row.result?.learnerRoleId)continue;
    if(!histories.has(row.studentId))histories.set(row.studentId,[]);
    histories.get(row.studentId).push({
      id:row.id,activity_id:row.activity_id,status:row.status,startedAt:row.startedAt,
      updatedAt:row.review_updated_at,public_view:row.result,
      attempts:Array.isArray(row.review_state?.attempts)?row.review_state.attempts:[]
    });
  }
  for(const records of histories.values()){
    if(!records.some(r=>r.public_view.rehearsal?.kind==='goal'))continue;
    const {results}=delayedPractice(records,now);
    for(const record of records){
      const delayed=results.get(record.id);
      if(delayed)record.public_view.delayedReview={days:delayed.days,result:delayed.result};
    }
  }
}

// Project the saved lesson review, never pronunciation marks or transcript text.
// A goal listed in the course but not reached by this learner is not a failure.
function goalObservation(goal,sentences,rehearsal) {
  if(goal.completed&&['independent','assisted'].includes(goal.category)&&
    sentences.some(s=>s.id===goal.basisAttemptId&&s.inputMode==='audio'&&!s.technicalFailure))return goal.category;
  if(goal.completed&&goal.category==='unverified'&&goal.evidence?.some(e=>e.priorAttemptId))return 'unverified';
  if(!rehearsal&&goal.category==='skipped')return 'skipped';
  const attempts=sentences.filter(s=>s.targetId===goal.id);
  if(!goal.completed&&!attempts.length)return null;
  if(attempts.some(s=>s.inputMode==='audio'&&!s.technicalFailure&&s.communication==='not_confirmed'))return 'incomplete';
  if(goal.category==='typed'||attempts.some(s=>s.inputMode==='text'&&!s.technicalFailure))return 'typed';
  if(attempts.length&&attempts.every(s=>s.technicalFailure))return 'technical';
  return 'unverified';
}

const needsSupport=result=>['assisted','skipped','incomplete'].includes(result);
function summarizeGoals(rows,students) {
  const groups=new Map(),observed=new Set(),followUp=new Set(),targets=new Map();
  // Imported legacy sessions may have equal start times. Process the original
  // conversation before a targeted retry even when the test clock is fixed.
  const ordered=rows.filter(row=>row.result?.learningReview&&(!row.result.rehearsal||row.result.rehearsal.kind==='goal'))
    .sort((a,b)=>new Date(a.startedAt)-new Date(b.startedAt)||Number(!!a.result.rehearsal)-Number(!!b.result.rehearsal));
  for(const {studentId,result:view,status,goalTargets} of ordered) {
    const {learningReview:review,rehearsal,activityId,versionId,taskId}=view;
    const roleId=view.learnerRoleId??view.roleCast?.learner?.id??null;
    const keyFor=id=>JSON.stringify([taskId,activityId,versionId,roleId,id]);
    // Assignment availability belongs to the eligible original. A later
    // drill can change the observed outcome without replacing that source.
    if(!rehearsal)for(const target of goalTargets??[]){
      const key=keyFor(target.goalId);
      if(!targets.has(key))targets.set(key,new Map());
      targets.get(key).set(studentId,target);
    }
    for(const goal of review.goals){
      if(!goal.id||rehearsal&&rehearsal.goalId!==goal.id)continue;
      const category=goalObservation(goal,review.sentences,rehearsal);
      if(!category||rehearsal&&status!=='completed'&&['independent','assisted'].includes(category))continue;
      const key=keyFor(goal.id);
      if(!groups.has(key))groups.set(key,{
        activityId,versionId,roleId,goalId:goal.id,title:goal.title,
        activityTitle:view.activityTitle,roleTitle:view.roleCast?.learner?.nameZh,
        stageTitle:view.teachingActivities?.find(a=>a.goals.some(g=>g.id===goal.id))?.title,
        members:new Map()
      });
      const {members}=groups.get(key);
      const entry=members.get(studentId)??{id:studentId,first:null,latest:null,variantIndependent:false};
      if(rehearsal?.kind==='goal'&&view.delayedReview){
        const {days,result}=view.delayedReview;
        entry.delayedReview={days,result};
      }
      // Typing, connection errors and unverifiable old records are visible, but
      // cannot replace an earlier communication result or prove progress.
      entry.lastObservation=category;
      if(needsSupport(category)||category==='independent'){
        entry.first??=category;
        entry.latest=category;
        if(rehearsal?.variant&&category==='independent')entry.variantIndependent=true;
      }
      members.set(studentId,entry);
    }
  }
  const progress=[];
  for(const [key,{members,...goal}] of groups){
    const counts={independent:0,assisted:0,incomplete:0,skipped:0,typed:0,technical:0,unverified:0};
    let improved=0,variantIndependent=0;
    for(const entry of members.values()){
      const target=targets.get(key)?.get(entry.id);
      if(target){
        entry.assignable=target.assignable;
        if(target.variant)goal.variant={id:target.variant.id,titleZh:target.variant.titleZh};
        if(target.goalAssignment){
          const {status,variantId}=target.goalAssignment;
          entry.goalAssignment={status,...(variantId?{variantId}:{})};
        }
      }
      entry.latest??=entry.lastObservation;
      entry.first??=entry.latest;
      counts[entry.latest]++;
      entry.improved=needsSupport(entry.first)&&entry.latest==='independent';
      if(entry.improved)improved++;
      if(entry.variantIndependent)variantIndependent++;
      if(needsSupport(entry.latest)||entry.latest==='typed')followUp.add(entry.id);
      if(needsSupport(entry.latest)||entry.latest==='independent')observed.add(entry.id);
    }
    progress.push({...goal,counts,improved,variantIndependent,students:[...members.values()]});
  }
  for(const student of students){
    // Keep historical usage visible without continually assigning a whole
    // lesson for a previously resolved hint or an isolated pronunciation mark.
    student.needsPractice=!student.completed||!student.spoken||followUp.has(student.id)||
      (!observed.has(student.id)&&(student.help||student.skipped||student.review));
  }
  return progress;
}
export function summarizeLearningReport(rows) {
  const students=new Map(),versions=new Map();let assessed=0,unavailable=0;
  for(const row of rows) {
    const student=students.get(row.studentId)??{id:row.studentId,name:row.studentName,started:false,completed:false,spoken:false,help:false,skipped:false,review:false};students.set(row.studentId,student);
    student.started||=!!row.result;student.completed||=row.taskProgress?row.taskProgress.completed:learningTaskComplete(row.result,row.status);student.spoken||=(row.result?.outcome?.spoken??0)>0;
    if(row.taskProgress)student.activities=row.taskProgress.activities;
    student.help||=(row.result?.outcome?.help??0)>0;student.skipped||=(row.result?.outcome?.skipped??0)>0;
    for(const feedback of row.feedback??[]) {
      if(feedback.status!=='succeeded'){unavailable++;continue;}assessed++;
      const group=versions.get(feedback.scoreVersion)??{version:feedback.scoreVersion,count:0,words:new Map()};versions.set(group.version,group);group.count++;
      for(const word of feedback.words.filter(w=>w.review)) {
        student.review=true;const key=word.word.toLowerCase(),members=group.words.get(key)??new Set();members.add(row.studentId);group.words.set(key,members);
      }
    }
  }
  const all=[...students.values()];
  return {goalProgress:summarizeGoals(rows,all),assigned:all.length,started:all.filter(s=>s.started).length,completed:all.filter(s=>s.completed).length,spoken:all.filter(s=>s.spoken).length,
    assessed,unavailable,coverage:{spoken:rows.reduce((n,r)=>n+(r.result?.outcome?.spoken??0),0),obtained:assessed,pending:rows.flatMap(r=>r.feedback??[]).filter(f=>f.status==='pending').length,unavailable,
      notSent:Math.max(0,rows.reduce((n,r)=>n+(r.result?.outcome?.spoken??0),0)-rows.reduce((n,r)=>n+(r.feedback??[]).length,0))},students:all,groups:[...versions.values()].map(g=>({version:g.version,count:g.count,words:[...g.words].map(([word,members])=>({word,students:members.size})).sort((a,b)=>b.students-a.students)}))};
}
