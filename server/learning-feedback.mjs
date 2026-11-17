import {learningTaskComplete} from './learning-completion.mjs';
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
  return {assigned:all.length,started:all.filter(s=>s.started).length,completed:all.filter(s=>s.completed).length,spoken:all.filter(s=>s.spoken).length,
    assessed,unavailable,coverage:{spoken:rows.reduce((n,r)=>n+(r.result?.outcome?.spoken??0),0),obtained:assessed,pending:rows.flatMap(r=>r.feedback??[]).filter(f=>f.status==='pending').length,unavailable,
      notSent:Math.max(0,rows.reduce((n,r)=>n+(r.result?.outcome?.spoken??0),0)-rows.reduce((n,r)=>n+(r.feedback??[]).length,0))},students:all,groups:[...versions.values()].map(g=>({version:g.version,count:g.count,words:[...g.words].map(([word,members])=>({word,students:members.size})).sort((a,b)=>b.students-a.students)}))};
}
