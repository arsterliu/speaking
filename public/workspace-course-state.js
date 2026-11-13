// Shared presentation vocabulary; authorization and transitions stay in the APIs.
export const courseStatus = {queued:'等待制作',running:'正在制作',needs_input:'待补充信息',waiting_service:'等待服务恢复',interrupted:'制作中断',unknown:'制作已中断',failed:'生成未完成',reviewable:'待预演确认',needs_revision:'需要核对问题',candidate:'修改待采用',adopted:'修改已采用',canceled:'已停止',unreviewed:'待预演确认',pending:'待审核',returned:'退回待修改',approved:'待发布',published:'已发布'};
export function courseAction(state){return ({queued:'查看制作进度',running:'查看制作进度',failed:'查看原因并继续',needs_revision:'核对问题并处理',needs_input:'补充所需信息',waiting_service:'查看恢复方式',interrupted:'继续制作',unknown:'继续制作',candidate:'查看修改并确认',returned:'按退回意见修改',unreviewed:'预演并确认',reviewable:'预演并确认',pending:'查看审核进度',approved:'查看并发布',published:'查看课程'})[state]??'查看课程';}
export function courseCounts(courses){const counts=new Map();for(const c of courses){const label=c.currentLabel??c.label??courseStatus[c.currentState??c.state??c.approval??c.status]??'已保存';counts.set(label,(counts.get(label)??0)+1);}return [...counts].map(([label,n])=>`${n} 节${label}`).join(' · ');}
export const attentionStatuses=['needs_input','waiting_service','interrupted','unknown','failed','needs_revision','returned','candidate'];
export function courseWaitingState(job){
  if(job.status!=='waiting_service')return null;
  const budgetReady=!job.budget||job.budget.remaining>0&&!job.budget.running;
  const modelsReady=job.models?.enabled!==false&&(job.models?.savedAvailable||job.models?.currentAvailable&&(job.models.changed||!job.understanding));
  return {ready:Boolean(job.writable!==false&&budgetReady&&modelsReady&&!job.retryMayInvoke),label:'已具备继续条件'};
}
export function productionHint(job){
  if(!['queued','running'].includes(job.status))return '';
  if(job.stage==='generate'&&(job.review?.ready===false||job.reason?.startsWith('正在自动修正')))return '正在根据检查结果修正课程，已完成的材料理解会继续沿用。暂时无需操作。';
  return {understand:'正在理解所选材料。完成后将自动生成课程。',generate:'正在生成对话活动、目标和帮助文本，完成后自动检查与复核。',review:'课程候选已生成，正在检查来源、语言和教学流程。发现可修正问题时会自动调整。'}[job.stage]??'';
}
export function courseStageIndex(state){return ['pending','approved'].includes(state)?3:state==='published'?4:state==='unreviewed'||state==='reviewable'?3:2;}
export function courseSteps(el,state){const current=courseStageIndex(state);return el('ol',{class:'course-steps','aria-label':'课程制作流程'},...['准备材料','确认课程','自动制作','预演审核','发布更新'].map((label,i)=>el('li',{'aria-current':i===current?'step':undefined,class:i<current?'is-complete':''},label)));}
export function recoverySummary(job){
  const stage={understand:'材料理解',generate:'课程生成',review:'内容复核'}[job.stage]??'当前步骤';
  const saved=job.understanding?'材料理解结果已保存，继续时从当前步骤开始。':'材料与任务已保存。';
  if(courseWaitingState(job)?.ready)return {title:'已具备继续条件',detail:`当前预算和模型已可用，请选择下方继续操作。${saved}`,action:'继续制作'};
  if(job.status==='unknown')return {title:`${stage}已中断`,detail:`${job.diagnostic?.kind==='timeout'?'模型超过等待上限，未能完成当前步骤。':job.diagnostic?.reason??'本次未取得完整结果。'} ${saved} 点击继续尝试，系统会先检查已保存结果，再处理当前步骤。`,action:'继续尝试'};
  if(job.status==='failed')return {title:`${stage}未完成`,detail:job.guidance?.detail??`${job.reason??'本次未取得可用结果。'} ${saved}`,saved:job.guidance?.saved,nextStep:job.guidance?.nextStep,notice:job.guidance?.notice,action:job.guidance?.action??({understand:'重新理解材料',generate:'重新生成课程',review:'重新复核内容'}[job.stage]??'重试当前步骤')};
  if(job.status==='interrupted')return {title:'制作已中断',detail:saved,action:'继续制作'};
  if(job.status==='needs_revision')return {title:job.review?.unverified?.length?'复核意见需要人工判断':'自动完善已暂停',detail:job.review?.unverified?.length?'部分意见的位置或证据尚未核实，后续不会直接据此改写课程。当前方案已保存。':'课程已保存，但自动修订尚未收敛，未进入最终人工确认。',nextStep:job.writable===false?'当前只读，可查看课程和复核意见；恢复编辑权限后再处理。':'在“处理意见并修改”中查看问题、对照课程并填写处理意见；提交后系统继续修改与复核，不会直接发布。',action:'处理意见并修改'};
  return {title:courseStatus[job.status]??'进度已保存',detail:job.reason??saved,action:'继续制作'};
}
