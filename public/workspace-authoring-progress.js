import {productionHint} from './workspace-course-state.js';
import {jobRevisionScope} from './course-revision.js';

const labels={understand:'理解材料',generate:'生成课程',review:'检查与复核'};
const elapsed=seconds=>seconds<60?`${seconds} 秒`:`${Math.floor(seconds/60)} 分 ${seconds%60} 秒`;
export function createAuthoringProgress({el,p},initial){
 const title=el('h2',{'aria-live':'polite'}),detail=p(''),steps=el('ol',{class:'authoring-progress-steps','aria-label':'自动制作步骤'});
 const waiting=p('','authoring-progress-wait'),connection=p('','form-note'),output=p('','form-note'),history=el('ol',{class:'authoring-progress-history'});
 const scope=p('','revision-scope-status');scope.setAttribute('role','status');
 const root=el('section',{class:'section authoring-progress'},p('课程制作进度','eyebrow'),scope,title,steps,detail,waiting,output,connection,el('h3',{},'已完成与最近动态'),history);
 let last=initial;
 function update(job,{connected=true}={}){
  last=job;const active=['queued','running'].includes(job.status),progress=job.progress??{},revising=job.operation==='revise',selected=revising?jobRevisionScope(job):null;
  scope.hidden=!revising;scope.textContent=revising?`本次修改范围：${selected.label}`:'';
  const stepLabels=revising?{...labels,generate:selected.kind==='stage'?'修改所选活动':'修改课时内容',review:'检查修改内容'}:labels;
  const items=(progress.steps??Object.entries(labels).map(([id,title])=>({id,title,state:id===job.stage?'active':id==='understand'&&job.understanding||id==='generate'&&job.stage==='review'&&job.candidate?'complete':'pending'}))).map(item=>({...item,title:stepLabels[item.id]??item.title}));
  title.textContent=revising?(active?job.status==='queued'?'修改任务已排队':job.stage==='review'?'正在检查修改内容':`正在修改${selected.label}`:job.status==='reviewable'?(Array.isArray(job.diff)&&!job.diff.length?'本次没有内容变化':'修改候选已准备好'):job.status==='adopted'?'本次修改已采用':'本轮修改已暂停或结束'):active?(progress.automaticRevision?'正在根据检查结果完善课程':job.status==='queued'?'等待开始下一步':`正在${labels[job.stage]??'准备课程'}`):'本轮制作已暂停或结束';
  steps.replaceChildren(...items.map((item,index)=>el('li',{class:`authoring-progress-step is-${item.state}`,...(item.state==='active'?{'aria-current':'step'}:{})},el('span',{class:'authoring-progress-number','aria-hidden':'true'},item.state==='complete'?'✓':String(index+1)),el('strong',{},item.title),el('span',{class:'form-note'},({complete:'已完成',active:job.status==='queued'?'等待开始':'进行中',paused:'已暂停',pending:'待开始'})[item.state]))));
  detail.textContent=revising?(selected.kind==='stage'?'只更新所选教学活动；保留其他活动，同时检查前后对话衔接。':'按所选范围修改，并检查课时的完整教学流程。'):productionHint(job)||'已完成的内容已保存。请在制作助手中查看下一步。';
  const start=Date.parse(progress.phaseStartedAt),observed=Date.parse(progress.observedAt),seconds=Number.isFinite(start)&&Number.isFinite(observed)?Math.max(0,Math.floor((observed-start)/1000)):null;
  waiting.textContent=active&&seconds!==null?`本次处理已等待 ${elapsed(seconds)}${progress.waitLimitSeconds?` · 等待上限 ${elapsed(progress.waitLimitSeconds)}`:''}`:active?'正在准备本步骤，开始处理后会显示等待时间。':'';
  output.textContent=revising?(job.candidate?job.status==='adopted'?'修改已采用，可在工作稿中查看本次更新标记。':'已保存修改候选；检查完成后先对照改动，再确认采用。':'修改结果返回后会展示实际改动和原稿对照。'):progress.activityCount?`已保存 ${progress.activityCount} 个完整情境的课程候选，正在继续检查和完善。`:active?'完整内容返回后会自动进入下一步。你可以先离开页面，稍后回来查看。':'';
  connection.textContent=connected?`进度自动更新${Number.isFinite(observed)?` · 最近确认 ${new Date(observed).toLocaleTimeString('zh-CN',{hour12:false})}`:''}`:'暂时无法连接，以下是最近确认的进度；正在重新检查。';
  history.replaceChildren(...(progress.events?.length?progress.events.map(event=>el('li',{},p(event.title),p(new Date(event.at).toLocaleTimeString('zh-CN',{hour12:false}),'form-note'))):[el('li',{},p(job.understanding?'材料理解结果已保存，将继续制作课程。':'任务已保存，正在准备制作。','form-note'))]));
 }
 update(initial);return{root,update,disconnected:()=>update(last,{connected:false})};
}
