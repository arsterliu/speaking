const labels={understand:'理解材料',generate:'生成课程',review:'检查与复核'};
export async function readAuthoringProgress(database,job){
 const calls=(await database.query('SELECT id,purpose,status,created_at,finished_at,deadline_at FROM speaking.authoring_calls WHERE job_id=$1 ORDER BY created_at DESC,id DESC LIMIT 12',[job.id])).rows;
 const current=calls.find(c=>c.id===job.active_call);
 const active=['queued','running'].includes(job.status),stage=job.stage;
 const stageLabels=job.operation==='revise'?{...labels,generate:job.requirements.targetStage?'修改所选活动':'修改课时内容',review:'检查修改内容'}:labels;
 const steps=Object.entries(stageLabels).map(([id,title])=>({id,title,state:id===stage?(active?'active':['reviewable','adopted'].includes(job.status)?'complete':'paused'):id==='understand'&&job.outputs.understand||id==='generate'&&stage==='review'&&job.outputs.generate?'complete':'pending'}));
 return{observedAt:new Date().toISOString(),steps,
  phaseStartedAt:current?.created_at??null,
  waitLimitSeconds:current?.deadline_at?Math.max(0,Math.round((new Date(current.deadline_at)-new Date(current.created_at))/1000)-60):null,
  automaticRevision:!!(job.outputs.repairReview||job.outputs.reviewVerification||job.reason?.startsWith('正在自动修正')),
  activityCount:job.outputs.generate?.activities?.length??0,
  events:calls.filter(c=>c.status!=='running').slice(0,6).reverse().map(c=>({id:c.id,at:c.finished_at??c.created_at,title:c.status==='succeeded'&&c.purpose==='review'?'本轮检查已结束':`${stageLabels[c.purpose]??'本次处理'}${c.status==='succeeded'?'已完成':c.status==='invalid'?'返回内容需要修正':'已中断'}`}))};
}
