import { randomUUID } from 'node:crypto';

// User-facing milestones come only from saved, validated artifacts. Operational
// calls and diagnostics remain in the separate timeline for backend inspection.
export function planProgressMilestones(jobs, totalSegments) {
  const events=[];
  const eligible=lessons=>lessons.filter(l=>l.dialogueSuitable&&!l.questions.length).length;
  for(const job of [...jobs].reverse()){
    const out=job.outputs??{},saved=out.progressEvents??[],scans=out.scans??[];
    if(!job.base_revision&&scans.length){
      const last=saved.filter(e=>e.kind==='completed'&&e.stage==='scan').at(-1);
      events.push({id:`${job.id}:materials`,at:last?.at??job.updated_at,kind:'completed',title:scans.length===totalSegments?'材料理解完成':`已理解 ${scans.length} / ${totalSegments} 段材料`,detail:`已保存 ${scans.length} 段材料的分析结果。`,changes:[]});
    }
    const candidate=out.candidate;
    if(candidate?.lessons){
      const last=saved.filter(e=>(e.kind==='completed'&&e.stage==='synthesize')||e.kind==='revalidated').at(-1);
      const changes=(out.diff??[]).map(d=>{
        if(!d.before)return `新增课程：${d.after.title}`;
        if(!d.after)return `移除课程：${d.before.title}`;
        const parts=[];
        if(d.before.title!==d.after.title)parts.push(`名称改为“${d.after.title}”`);
        if(JSON.stringify(d.before.pages)!==JSON.stringify(d.after.pages))parts.push(`页码由 ${d.before.pages.join('、')} 调整为 ${d.after.pages.join('、')}`);
        if(d.before.questions.length!==d.after.questions.length)parts.push(`待核对疑点由 ${d.before.questions.length} 项变为 ${d.after.questions.length} 项`);
        if(d.before.dialogueSuitable!==d.after.dialogueSuitable)parts.push(d.after.dialogueSuitable?'已适合对话练习':'暂不适合对话练习');
        return `${d.after.title}：${parts.length?parts.join('；'):'教学内容已调整'}`;
      });
      const before=out.existing?.lessons,ready=eligible(candidate.lessons);
      events.push({id:`${job.id}:result`,at:last?.at??job.updated_at,kind:'completed',title:job.base_revision?(job.status==='adopted'?'拆课修改已采用':'拆课修改待确认'):'课程建议已生成',detail:`共 ${candidate.lessons.length} 节课程建议，${ready} 节可进入制作。${before?`调整前可制作 ${eligible(before)} 节。`:''}`,changes});
    }
    if(['failed','unknown','interrupted','waiting_service','canceled'].includes(job.status)){
      events.push({id:`${job.id}:paused`,at:job.updated_at,kind:job.status,title:job.status==='canceled'?'分析已停止':job.status==='unknown'?'分析结果待核实':'分析暂停',detail:`已保存 ${scans.length} / ${totalSegments} 段材料的分析结果。`,changes:[]});
    }
  }
  return events.sort((a,b)=>new Date(a.at)-new Date(b.at));
}

export function planProgressEvent(kind, job, callId) {
  return {id:randomUUID(),kind,at:new Date().toISOString(),stage:job.stage,segment:job.cursor+1,...(callId?{callId}:{})};
}

export async function appendPlanProgress(tx, job, kind, callId) {
  const event=planProgressEvent(kind,job,callId);
  const legacy=kind==='resumed'&&!job.outputs?.progressEvents?.length&&job.updated_at
    ?[{...planProgressEvent(job.status,job),id:`${job.id}:legacy-state`,at:job.updated_at}]:[];
  await tx.query("UPDATE speaking.authoring_plan_jobs SET outputs=jsonb_set(outputs,'{progressEvents}',coalesce(outputs->'progressEvents','[]'::jsonb)||$2::jsonb) WHERE id=$1",[job.id,JSON.stringify([...legacy,event])]);
}

// Only fixed operational labels leave this boundary, never model output or
// diagnostic text. Legacy calls remain visible without inventing segment data.
export function planProgressTimeline(jobs,calls) {
  const events=[];
  for(const job of [...jobs].reverse()){
    events.push({id:`${job.id}:created`,at:job.created_at,kind:'queued',title:job.base_revision?'已提交拆课调整':'已创建材料分析任务'});
    const saved=job.outputs.progressEvents??[],knownCalls=new Set(saved.map(e=>e.callId).filter(Boolean));
    for(const call of calls.filter(c=>c.plan_job_id===job.id&&!knownCalls.has(c.id))){
      events.push({id:`${call.id}:start`,at:call.created_at,kind:'started',title:'开始模型分析（历史记录）'});
      if(call.finished_at)events.push({id:`${call.id}:end`,at:call.finished_at,kind:call.status==='succeeded'?'completed':'failed',title:call.status==='succeeded'?'模型分析完成（历史记录）':'模型分析未完成（历史记录）'});
    }
    for(const e of saved){
      const stage=e.stage==='synthesize'?'汇总拆课方案':`理解第 ${e.segment} 段材料`;
      const title={started:`开始${stage}`,completed:`${stage}完成`,revalidated:'已重新校验保存的汇总结果',resumed:'已继续分析',canceled:'已停止分析',waiting_service:'分析暂停，等待继续',failed:'本步骤未完成，进度已保留',unknown:'本步骤结果待核实',interrupted:'分析已中断，进度已保留'}[e.kind];
      if(title)events.push({id:e.id,at:e.at,kind:e.kind,title});
    }
    if(!saved.length&&job.status!=='queued')events.push({id:`${job.id}:legacy-state`,at:job.updated_at,kind:job.status,title:({running:'正在分析',waiting_service:'分析已暂停',failed:'分析需要检查',unknown:'分析结果待核实',interrupted:'分析已中断',canceled:'分析已停止',reviewable:'拆课方案已准备好',adopted:'已采用拆课方案'})[job.status]??'进度已保存'});
  }
  return events.sort((a,b)=>new Date(a.at)-new Date(b.at));
}
