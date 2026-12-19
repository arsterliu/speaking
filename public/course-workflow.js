// Shared presentation only. Mutation endpoints remain the authority for access and validation.
export function courseWorkflow(value={}) {
  const approval=value.approval??value.state??'unreviewed';
  const state=value.state??approval;
  const preparation=value.artPreparation??value.workflow?.preparation;
  const progress=value.previewProgress;
  const verification=progress?{
    ready:progress.length>0&&progress.every(a=>a.completed),
    completed:progress.filter(a=>a.completed).length,total:progress.length,
    rolesCompleted:progress.flatMap(a=>a.roles??[]).filter(r=>r.completed).length,
    rolesTotal:progress.flatMap(a=>a.roles??[]).length
  }:value.workflow?.verification??{ready:false,completed:0,total:0,rolesCompleted:0,rolesTotal:0};
  const machineReady=value.machineReady??value.review?.ready??!['needs_revision'].includes(state);
  const pendingRevision=value.revisionStatus&&value.baseRevision===value.revision&&!['adopted','canceled'].includes(value.revisionStatus)
    &&approval!=='pending'&&(approval!=='published'||value.revisionMode==='fill');
  const taskState=pendingRevision?(value.revisionStatus==='reviewable'?'candidate':value.revisionStatus)
    :['pending','published'].includes(approval)?approval:state;
  let key,label,action,target,stage;
  const task=(k,l,a,t,s)=>{key=k;label=l;action=a;target=t;stage=s;};
  if(['queued','running','failed','unknown','interrupted','waiting_service','needs_input','candidate'].includes(taskState)){
    const labels={queued:'等待制作',running:'正在制作',failed:'生成未完成',unknown:'制作已中断',interrupted:'制作中断',waiting_service:'等待服务恢复',needs_input:'待补充信息',candidate:'修改待采用'};
    const actions={queued:'查看制作进度',running:'查看制作进度',failed:'查看原因并继续',unknown:'继续制作',interrupted:'继续制作',waiting_service:'查看恢复方式',needs_input:'补充所需信息',candidate:'查看修改并确认'};
    task(taskState,labels[taskState],actions[taskState],'job',0);
  }else if(pendingRevision&&value.revisionMode==='fill'&&taskState==='needs_revision')task('needs_revision','要点待核对','核对完善方案','job',0);
  else if(approval==='pending')task('pending','待审核','查看审核进度','review',3);
  else if(approval==='approved')task('approved','待发布','核对并发布','review',3);
  else if(approval==='published')task('published','已发布','查看正式版','review',3);
  else if(approval==='returned')task('returned','退回待修改','按退回意见修改','content',0);
  else if(value.importPending&&!pendingRevision)task('needs_revision','导入原稿待复核','复核原稿','content',0);
  else if(!machineReady||taskState==='needs_revision')task('needs_revision','需要核对问题','核对问题并处理','content',0);
  else if(preparation&&!preparation.ready)task('preparation','待确认配图','确认配图与声音','preparation',1);
  else if(verification.ready)task('submit','待提交审核','核对并提交审核','review',3);
  else task('preview','待预演确认','预演并确认','preview',2);
  return {key,label,action,target,stage,
    steps:[{complete:!!machineReady&&!pendingRevision},{complete:preparation?.ready===true},{complete:verification.ready},{complete:approval==='published'}],
    preparation:preparation?{ready:preparation.ready===true,resolved:preparation.resolved??0,total:preparation.total??0}:null,
    verification};
}
