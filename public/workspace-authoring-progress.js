import {productionHint, recoverySummary} from './workspace-course-state.js';
import {jobRevisionScope} from './course-revision.js';

const labels={understand:'理解材料',generate:'生成课程',review:'检查与复核'};
const elapsed=seconds=>seconds<60?`${seconds} 秒`:`${Math.floor(seconds/60)} 分 ${seconds%60} 秒`;
export function createAuthoringProgress({el,p},initial){
 const title=el('h2',{'aria-live':'polite'}),detail=p(''),steps=el('ol',{class:'authoring-progress-steps','aria-label':'自动制作步骤'});
 const waiting=p('','authoring-progress-wait'),connection=p('','form-note'),output=p('','form-note'),history=el('ol',{class:'authoring-progress-history'});
 const scope=p('','revision-scope-status');scope.setAttribute('role','status');
 const events=el('details',{class:'authoring-events'},el('summary',{},'已完成与最近动态'),history);
 const root=el('section',{class:'section authoring-progress'},p('课程制作进度','eyebrow'),scope,title,steps,detail,waiting,output,connection,events);
 let last=initial;
 function update(job,{connected=true}={}){
  last=job;const active=['queued','running'].includes(job.status),progress=job.progress??{},revising=job.operation==='revise',selected=revising?jobRevisionScope(job):null;
  scope.hidden=!revising;scope.textContent=revising?`本次修改范围：${selected.label}`:'';
  const stepLabels=revising?{...labels,generate:selected.kind==='stage'?'修改所选活动':'修改课时内容',review:'检查修改内容'}:labels;
  const items=(progress.steps??Object.entries(labels).map(([id,title])=>({id,title,state:id===job.stage?(active?'active':'paused'):id==='understand'&&job.understanding||id==='generate'&&job.stage==='review'&&job.candidate?'complete':'pending'}))).map(item=>({...item,title:stepLabels[item.id]??item.title}));
  const current=items.find(item=>item.id===job.stage)?.title??'当前步骤';
  const paused=!active&&!['reviewable','adopted'].includes(job.status);
  const message=active
    ?progress.automaticRevision?'正在根据检查结果完善课程':job.status==='queued'?`排队中 · ${current}`:revising&&job.stage==='generate'?`正在修改${selected.label}`:`正在${current}`
    :paused?recoverySummary(job).title:job.status==='adopted'?'本次修改已采用':!revising?'课程已生成，待预演确认':Array.isArray(job.diff)&&!job.diff.length?'本次没有内容变化':'修改候选已准备好';
  if(title.textContent!==message)title.textContent=message;
  title.hidden=paused;
  root.dataset.status=job.status;
  steps.replaceChildren(...items.map((item,index)=>el('li',{class:`authoring-progress-step is-${item.state}`,...(item.state==='active'?{'aria-current':'step'}:{})},el('span',{class:'authoring-progress-number','aria-hidden':'true'},item.state==='complete'?'✓':String(index+1)),el('strong',{},item.title),el('span',{class:'form-note'},({complete:'已完成',active:job.status==='queued'?'等待开始':'进行中',paused:'已暂停',pending:'待开始'})[item.state]))));
  detail.textContent=paused?'':revising?(selected.kind==='stage'?'只更新所选教学活动；保留其他活动，同时检查前后对话衔接。':'按所选范围修改，并检查课时的完整教学流程。'):productionHint(job);
  const start=Date.parse(progress.phaseStartedAt),observed=Date.parse(progress.observedAt),seconds=Number.isFinite(start)&&Number.isFinite(observed)?Math.max(0,Math.floor((observed-start)/1000)):null;
  waiting.textContent=active&&seconds!==null?`本次处理已等待 ${elapsed(seconds)}${progress.waitLimitSeconds?` · 等待上限 ${elapsed(progress.waitLimitSeconds)}`:''}`:active?'正在准备本步骤，开始处理后会显示等待时间。':'';
  output.textContent=progress.activityCount?`已保存 ${progress.activityCount} 个完整情境的课程候选。`:revising&&job.candidate?'修改候选已保留，确认采用后才会更新工作稿。':'';
  if(active)output.textContent+='可以先离开，稍后从课程制作页查看进度。';
  for(const item of [detail,output,waiting])item.hidden=!item.textContent;
  const stamp=Number.isFinite(observed)?'最近确认 '+new Date(observed).toLocaleTimeString('zh-CN',{hour12:false}):'';
  connection.textContent=connected?[active?'进度自动更新':'',stamp].filter(Boolean).join(' · '):'暂时无法连接，显示最近确认的进度。正在重新检查，无需重复提交。';
  connection.hidden=!connection.textContent;
  connection.classList.toggle('progress-offline',!connected);
  events.hidden=!progress.events?.length;
  history.replaceChildren(...(progress.events??[]).map(event=>el('li',{},p(event.title),p(new Date(event.at).toLocaleTimeString('zh-CN',{hour12:false}),'form-note'))));
 }
 update(initial);return{root,update,disconnected:()=>update(last,{connected:false})};
}
