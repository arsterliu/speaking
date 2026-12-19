import { planWaitingState } from './workspace-plan-status.js';

export function createPlanProgress(ui,{refresh,actions,showResult=()=>{},expandHistory=true}) {
  const {el,p,button,section}=ui;
  const status=p('','step-note'),summary=p('','form-note'),reason=p('','form-note');
  status.setAttribute('role','status');
  const meter=el('progress',{class:'material-progress','aria-label':'材料分析进度',max:'1',value:'0'});
  const list=el('ol',{class:'plan-timeline-list'});
  const scroller=el('div',{class:'plan-timeline',tabindex:'0',role:'region','aria-label':'拆课历史进度'},list);
  const latest=button('查看最新进度',()=>{scroller.scrollTop=scroller.scrollHeight;latest.hidden=true;},'secondary');latest.hidden=true;
  const controls=el('div',{class:'actions'}),notice=p('','form-note'),nextStep=p('','form-note');
  notice.hidden=true;
  const resultAction=button('查看并选择课程',()=>showResult(),'plan-result-action');resultAction.hidden=true;
  const refreshAction=button('更新进度',refresh,'secondary plan-refresh-action');
  const history=el('details',{class:'plan-progress-history'},el('summary',{},'查看处理过程'),scroller,latest,expandHistory?refreshAction:null);
  const root=section('拆课状态',status,summary,meter,reason,nextStep,notice,controls,resultAction,expandHistory?null:refreshAction,history);
  root.classList.add('analysis-progress');
  notice.setAttribute('role','status');
  const rows=new Map();let signature='',initial=true,previousDone=null;
  scroller.addEventListener('scroll',()=>{if(scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<40)latest.hidden=true;});
  function update(plan){
    const job=plan.jobs[0];if(!job)return;
    const done=['reviewable','adopted'].includes(job.status),candidate=done&&job.baseRevision&&job.status==='reviewable';
    const proposal=candidate?job.candidate:plan.proposal,lessons=proposal?.lessons??[],ready=lessons.filter(l=>l.dialogueSuitable&&!l.questions.length).length;
    const waiting=planWaitingState(plan),labels={queued:job.stage==='synthesize'?'等待整理课时建议':'等待分析材料',running:job.stage==='synthesize'?'正在整理课程建议':'正在理解材料',failed:'本步骤未完成',unknown:'结果待核实',interrupted:'分析已中断',canceled:'分析已停止',reviewable:candidate?'拆课修改待确认':ready?'拆课方案已就绪':'课程建议有待核对',adopted:ready?'拆课方案已就绪':'课程建议有待核对'};
    const statusText=waiting?.label??job.guidance?.title??labels[job.status]??'进度已保存';
    const needsAttention=['failed','unknown','interrupted','needs_input','waiting_service'].includes(job.status);
    root.dataset.phase=done?'ready':needsAttention?'attention':job.status;
    status.classList.toggle('error',needsAttention);status.classList.toggle('step-note',!needsAttention);
    if(status.textContent!==statusText)status.textContent=statusText;
    const existing=lessons.filter(l=>l.dialogueSuitable&&!l.questions.length&&(plan.courseProgress??[]).some(c=>c.lessonId===l.id)).length;
    const summaryText=done&&proposal?`共 ${lessons.length} 节课程建议，${ready-existing} 节${existing?'尚未制作':'可进入制作'}。${existing?`${existing} 节已有制作记录，可打开继续。`:''}${lessons.length>ready?`另有 ${lessons.length-ready} 节暂不可制作。`:''}`:`已理解 ${job.completedSegments} / ${job.totalSegments} 段材料。`;
    if(summary.textContent!==summaryText)summary.textContent=summaryText;
    meter.max=job.totalSegments||1;meter.value=job.completedSegments;
    meter.hidden=done||job.stage==='synthesize'||!job.totalSegments;
    nextStep.textContent=done?(candidate?'先查看修改差异，确认采用后再选择课程制作。':!plan.canCreateBatch?'可查看课程建议，当前暂不可创建制作批次。':ready?'核对课程和来源后，选择本批要制作的课程。':'请查看课程中的疑点或适用性说明，再调整拆课建议。'):job.stage==='synthesize'&&['queued','running'].includes(job.status)?'材料分析已保存，下一步整理课时范围和来源页码。':'';
    if(!done){
      if(['queued','running'].includes(job.status)&&!nextStep.textContent)nextStep.textContent='分析后会生成课时建议。选择课时并确认后才开始制作。';
      if(needsAttention&&job.retryMayInvoke&&plan.writable&&plan.sourceAvailable)nextStep.textContent='已完成片段保留。再次调用模型可能消耗分析额度，确认后才会继续。';
      if(job.status==='unknown')nextStep.textContent='上一次调用结果还未确认。继续时先核对已保存的结果，必要时才重新调用模型。';
    }
    nextStep.hidden=!nextStep.textContent;
    resultAction.hidden=!done||!proposal;
    resultAction.textContent=candidate?'查看修改差异':plan.canCreateBatch&&ready?'查看并选择课程':'查看课程建议';
    if(expandHistory&&(previousDone===null||previousDone!==done))history.open=!done;
    previousDone=done;
    const reasonText=waiting?.reason??job.guidance?.reason??job.reason??'';
    if(reason.textContent!==reasonText)reason.textContent=reasonText;reason.hidden=!reasonText;
    const follow=initial||scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<40;
    let added=false;
    const events=plan.milestones??(plan.timeline??[]).filter(e=>!['started','queued','resumed'].includes(e.kind));
    const currentIds=new Set(events.map(e=>e.id));
    for(const [id,entry]of rows)if(!currentIds.has(id)){entry.row.remove();rows.delete(id);}
    for(const event of events){
      const key=JSON.stringify(event),existing=rows.get(event.id);if(existing?.key===key)continue;
      const date=new Date(event.at),time=Number.isNaN(date.getTime())?'时间未记录':date.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
      const row=existing?.row??el('li',{class:`plan-timeline-event is-${event.kind}`});
      row.replaceChildren(...[p(event.title),event.detail?p(event.detail,'form-note'):null,el('time',{datetime:event.at},time),event.changes?.length?el('details',{},el('summary',{},`查看 ${event.changes.length} 节课程的变化`),el('ul',{},...event.changes.map(change=>el('li',{},change)))):null].filter(Boolean));
      rows.set(event.id,{row,key});if(!existing)list.append(row);added=true;
    }
    if(!rows.size&&!list.querySelector('.plan-timeline-empty'))list.append(el('li',{class:'plan-timeline-empty'},'分析完成后，这里会展示已保存的成果。'));
    if(rows.size)list.querySelector('.plan-timeline-empty')?.remove();
    if(added&&follow)scroller.scrollTop=scroller.scrollHeight;
    else if(added)latest.hidden=false;
    initial=false;
    const next=JSON.stringify([job.id,job.status,job.retryMayInvoke,job.guidance,plan.models,plan.writable,plan.sourceAvailable,plan.budget]);
    if(signature!==next){const items=actions(plan);controls.replaceChildren(...items);controls.hidden=!items.length;signature=next;}
  }
  function error(message){notice.textContent=message;notice.hidden=!message;notice.classList.toggle('progress-offline',Boolean(message));}
  return{root,update,error};
}
