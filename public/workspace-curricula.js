import {workspacePage} from './workspace-routes.js';
import { courseCounts, courseStatus, courseAction } from './workspace-course-state.js';

// Material reuse must not merge independently owned curricula or lessons.
export function curriculumSummaries(groups=[],lessons=[]) {
  const result=new Map(groups.map(g=>[g.curriculumId??g.materialId,{id:g.curriculumId??g.materialId,title:g.title,plan:g.current,history:g.history,lessons:[]} ]));
  for(const lesson of lessons){
    const id=lesson.curriculumId??lesson.materialId??lesson.id;
    if(!result.has(id))result.set(id,{id,title:lesson.curriculumTitle??lesson.sourceTitle??lesson.title,plan:null,history:[],lessons:[]});
    result.get(id).lessons.push(lesson);
  }
  return [...result.values()].map(c=>{
    const active=['queued','running'].includes(c.plan?.status)||c.lessons.some(l=>['queued','running'].includes(l.state));
    const attention=c.lessons.some(l=>l.needsAttention)||['failed','waiting_service','needs_input','interrupted','unknown'].includes(c.plan?.status);
    const status=attention?'有待处理课时':active?'制作中':c.lessons.length&&c.lessons.every(l=>l.state==='published')?'已制作课时均已发布':c.plan?.lessonCount||c.lessons.length?'可查看课时':'正在准备课时';
    const updatedAt=[c.plan?.updatedAt,...c.lessons.map(l=>l.updatedAt)].filter(Boolean).sort((a,b)=>new Date(b)-new Date(a))[0];
    return {...c,status,updatedAt,summary:[c.plan?.lessonCount?`${c.plan.lessonCount} 节规划`:null,`${c.lessons.length} 节已开始`,courseCounts(c.lessons)].filter(Boolean).join(' · ')};
  }).sort((a,b)=>new Date(b.updatedAt??0)-new Date(a.updatedAt??0));
}


// Presentation only. Existing APIs remain responsible for authorization and writes.
export function curriculumLessonGroup(course){
  if(!course)return 'new';
  const state=course.currentState??course.state??course.approval??course.status;
  return state==='published'?'published':['queued','running'].includes(state)?'working':'todo';
}

export function publicationMaterialMessage(info){
  if(!info)return '材料发布准备状态尚未读取。';
  if(info.code==='source_unavailable')return '引用材料暂不可用于发布，请先核对材料状态、改编权限和页面完整性。';
  if(info.code==='course_use_required')return info.draftId?`待确认：材料修订 ${info.revision} 中本课选用的内容可用于公共课程。`:`课时提交审核前，需分别确认引用材料修订 ${info.revision} 的公共课程用途；整份材料无需开放到公共材料库。`;
  return info.scope==='platform_shared'?(info.courseUseConfirmed?'已确认本课引用内容可用于公共课程。':`引用的材料修订 ${info.revision} 已获公共使用许可。`):'材料可用于本机构发布，无需开放到公共材料库。';
}

export function createPublicationPreparation(ui,info,{refresh}={}){
  if(!info)return null;
  const {el,p,section,button}=ui;
  return section(info.scope==='platform_shared'?'发布范围：公共课程':'发布范围：本机构课程',
    p(publicationMaterialMessage(info),info.ready?'form-note':'step-note'),
    p('提交审核前统一核对引用用途、配图和预演；审核通过后单独确认发布。','form-note'),
    el('div',{class:'actions'},!info.ready&&info.code==='source_unavailable'&&info.canManageMaterial?el('a',{class:'button-link secondary',href:`${workspacePage().area}?view=materials&material=${info.materialId}`},'处理材料状态'):null,refresh?button('重新检查发布准备',refresh,'secondary'):null));
}

export function createCurriculumLessons(ui,{plan,route,state,onBatch,onChange,details}){
  const {el,p,section}=ui,progress=new Map((plan.courseProgress??[]).map(c=>[c.lessonId,c]));
  const rows=(plan.proposal?.lessons??[]).map(lesson=>({lesson,course:progress.get(lesson.id)}));
  for(const course of plan.otherLessons??[])rows.push({lesson:{id:course.id,title:course.title},course});
  const groups=[['todo','待处理'],['working','制作中'],['new','未开始'],['published','已发布'],['all','全部']];
  const count=key=>key==='all'?rows.length:rows.filter(r=>curriculumLessonGroup(r.course)===key).length;
  // Follow a finished batch only when the page picked the working filter itself.
  if(!groups.some(([key])=>key===state.filter)){
    state.filter=['todo','working','new','all'].find(key=>count(key)>0)??'all';
    state.followWorking=state.filter==='working';
  }else if(state.followWorking&&state.filter==='working'&&!count('working')){
    state.filter=count('todo')?'todo':'all';state.followWorking=false;
  }
  const root=section('课程课时'),toolbar=el('div',{class:'curriculum-toolbar'}),filters=el('div',{class:'curriculum-filters',role:'group','aria-label':'课时状态'}),list=el('div',{class:'curriculum-lessons'}),status=p('','form-note');
  status.setAttribute('role','status');
  const controls=groups.map(([key,label])=>{
    const control=el('button',{type:'button',class:'secondary',onclick:()=>{state.followWorking=false;state.filter=key;paint();onChange?.();}},`${label} ${count(key)}`);filters.append(control);return {key,control};
  });
  toolbar.append(filters);
  if(plan.canCreateBatch&&plan.writable&&rows.some(r=>!r.course&&r.lesson.dialogueSuitable&&!r.lesson.questions.length))toolbar.append(el('button',{type:'button',onclick:onBatch},'批量制作'));
  root.append(p(`共 ${rows.length} 个课时 · ${count('todo')} 个待处理 · ${count('new')} 个未开始`,'curriculum-summary'),toolbar,status,list);
  function paint(){
    controls.forEach(({key,control})=>control.setAttribute('aria-pressed',String(key===state.filter)));
    const visible=rows.filter(r=>state.filter==='all'||curriculumLessonGroup(r.course)===state.filter);
    status.textContent=`显示 ${visible.length} / ${rows.length} 个课时`;
    list.replaceChildren(...visible.map(({lesson,course})=>{
      const current=course?.currentState??course?.state??course?.approval??course?.status;
      const label=course?(course.currentLabel??course.label??courseStatus[current]??'已有制作记录'):lesson.dialogueSuitable&&!lesson.questions.length?'尚未制作':'待确认范围';
      const courseId=course?.courseId??course?.jobId??course?.id;
      const action=course?(course.currentAction??course.action??courseAction(current)):null;
      return el('article',{class:'course-row curriculum-lesson',id:`lesson-${courseId??lesson.id}`},el('div',{},el('h3',{},lesson.title),p([lesson.unit,lesson.pages?.length?`第 ${lesson.pages.join('、')} 页`:null].filter(Boolean).join(' · '),'form-note'),p(label,'status-chip')),
        el('div',{class:'actions'},courseId?el('a',{class:'button-link',href:route(`&course=${courseId}&lessonStatus=${state.filter}&overview=lessons`)},action):details(lesson)));
    }));
    if(!visible.length)list.append(p(state.filter==='working'&&count('todo')?`当前没有制作中的课时。请切换至“待处理”查看 ${count('todo')} 节课时。`:'当前没有这类课时，可切换其他状态查看。','form-note'));
  }
  paint();return root;
}
