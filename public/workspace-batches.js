import { courseStatus, courseCounts, courseAction, attentionStatuses } from './workspace-course-state.js';
import { createTokenBudgetPanel } from './workspace-token-budget.js';
import { createDesignHelpers } from './workspace-design.js';
import { authoringGuidance } from './workspace-guidance.js';
import { planWaitingState } from './workspace-plan-status.js';
import { createPlanProgress } from './workspace-plan-progress.js';
const states={queued:'排队中',running:'处理中',waiting_service:'等待模型或服务就绪',needs_input:'待补充',interrupted:'已中断',unknown:'结果待核实',failed:'制作未完成',reviewable:'可审阅',needs_revision:'有待修订',adopted:'修改已采用',canceled:'已停止',saved:'记录已保存'};
export function compactPageRange(pages=[]){const runs=[];for(let i=0;i<pages.length;i++){const start=pages[i];let end=start;while(pages[i+1]===end+1)end=pages[++i];runs.push(start===end?String(start):`${start}—${end}`);}return runs.join('、');}
export function createPlanActionSender(api){
  const requests=new Map();
  return function send(url,body){
    const key=JSON.stringify([url,body]);let request=requests.get(key);
    if(!request){request={id:crypto.randomUUID()};requests.set(key,request);}
    if(request.pending)return request.pending;
    request.pending=Promise.resolve().then(()=>api(url,{method:'POST',body:{...body,requestId:request.id}}))
      .then(result=>{requests.delete(key);return result;})
      .finally(()=>{request.pending=null;});
    return request.pending;
  };
}
export function createBatchViews(ui){
  const budgetPanel=createTokenBudgetPanel(ui);
  const {el,p,button,field,form,section,heading,api,current,render,notice,dateText}=ui,{disclosure,confirmAction,actionPanel}=createDesignHelpers({el,p});let dirty=false,poll,generation=0;
  const prefix=()=>location.pathname==='/admin'?'/api/platform':`/api/${location.pathname==='/org'?'org':'teach'}/${current().tenant.id}`;
  const guidance=()=>authoringGuidance(location.pathname==='/admin'?'platform':location.pathname==='/org'?'org':'teach',current());
  const base=()=>`${prefix()}/authoring-batches`,route=extra=>`${location.pathname}?view=authoring${extra??''}`;
  const bind=()=>{let old,id;return body=>{const s=JSON.stringify(body);if(old!==s){old=s;id=crypto.randomUUID();}return{...body,requestId:id};};};
  const words=(label,name,max=2000)=>{const id=crypto.randomUUID();return el('div',{class:'form-field'},el('label',{for:id},label),el('textarea',{id,name,rows:'3',maxlength:String(max),required:''}));};
  const check=(label,name)=>el('label',{class:'check-field'},el('input',{type:'checkbox',name}),label);
  const watch=node=>{node.addEventListener('input',()=>dirty=true);return node;};
  window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  function clear(){dirty=false;generation++;clearInterval(poll);}
  const go=url=>{dirty=false;location.assign(url);};
  async function refresh(){if(dirty&&!await confirmAction('放弃未提交的输入？','进度已保存在服务器；本页尚未提交的选择和意见会丢弃。','刷新进度'))return;dirty=false;await render();}
  function pages(value,max){if(!value.trim())return undefined;const result=new Set();for(const x of value.replaceAll('，',',').split(',')){const m=/^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/u.exec(x);if(!m)throw Error('请填写页码，例如1-6, 9。');const a=Number(m[1]),b=Number(m[2]??m[1]);if(a<1||b<a||b>max)throw Error(`页码应在1—${max}之间。`);for(let n=a;n<=b;n++)result.add(n);}return [...result].sort((a,b)=>a-b);}
  function modelNotice(state){if(!state)return[];const names={understand:'材料理解',generate:'课程生成',review:'内容复核'},items=[];
    if(!state.enabled)items.push(p(`课程制作尚未开放。${guidance().modelSetup}`,'step-note'));
    if(state.missing.length)items.push(p(`尚未测试并启用：${state.missing.map(x=>names[x]).join('、')}。仅保存模型配置还不能使用。`,'step-note'));
    if(!state.currentAvailable&&location.pathname==='/admin')items.push(el('a',{href:'/admin?view=models'},'检查课程制作设置与模型服务'));
    return items;
  }
  async function start(main,materialId){const s=await api(`${prefix()}/materials/${materialId}`);main.append(heading('新建课程','设置课程','为本次课程命名并确认材料范围。提交后创建独立课程，由模型提出小节建议。'),el('a',{href:`${location.pathname}?view=materials&intent=create-course&material=${materialId}`},'← 返回所选材料'),section(s.title,p(`来源修订 ${s.revision} · ${s.pageCount} 页`),p('留空使用全部已准备的页面，也可填写本次需要的范围。提交后开始模型分析并使用 token 预算。','form-note')));
    if(!s.writable||s.state!=='active'||!s.allowAdapt){main.append(p('这份材料当前不能用于课程制作，请返回选择其他材料。','step-note'));return;}
    const send=bind();main.append(watch(form('创建课程并分析材料',[field('课程名称','title',{maxlength:'160',value:s.title,hint:'可复用同一份材料，课程名称、教学要求、小节与制作进度独立保存。'}),field('本次准备哪些页','pages',{required:undefined,maxlength:'500',placeholder:'留空使用全部页码；例如1-12, 16'}),field('学生年龄或年级（选填）','ageNotes',{required:undefined,maxlength:'300'}),field('学生已有基础（选填）','abilityNotes',{required:undefined,maxlength:'500'}),field('课程教学重点（选填）','goal',{required:undefined,maxlength:'500'}),field('每小节建议时长（分钟）','minutes',{type:'number',min:'3',max:'30',value:'10'})],async data=>{const result=await api(`${base()}/plans`,{method:'POST',body:send({materialId,title:data.title,revision:s.revision,pages:pages(data.pages,s.pageCount),ageNotes:data.ageNotes,abilityNotes:data.abilityNotes,goal:data.goal,minutes:Number(data.minutes)})});go(route(`&batchPlan=${result.id}`));})));}
  function lesson(l){return el('article',{class:'member'},el('h3',{},l.title),l.unit?p(l.unit,'eyebrow'):null,p(`第 ${l.pages.join('、')} 页`,'form-note'),el('ul',{},...l.goals.map(g=>el('li',{},g))),l.reuseNote?p(`共用材料：${l.reuseNote}`,'form-note'):null,!l.dialogueSuitable?p(`暂不制作对话：${l.reason}`,'step-note'):null,...l.questions.map(q=>p(`待确认：${q}`,'step-note')));}
  async function planView(main,id){
    const mark=generation;let d=await api(`${base()}/plans/${id}`),loading=false,lastResult='',lastBudget='',lastBatches='';
    const sourceRevision=p('','form-note');
    document.title=`${d.title} · 课程小节`;
    main.append(el('a',{href:route()},'← 返回课程管理'),heading('课程详情',d.title,'选择小节查看内容、继续制作或预演审核；尚未制作的小节可分批选择。'),disclosure('关联材料',sourceRevision,d.source.bookTitle?p(d.source.bookTitle):null,el('a',{href:`${location.pathname}?view=materials&material=${d.source.materialId}`},'查看课程材料'),d.sourceChanged?p('来源已有新修订，本方案保留原选用版本供核对。','step-note'):null,...d.source.unready.map(x=>p(`第 ${x.page} 页：${x.reason}，尚未纳入本次理解。`,'form-note'))));

    const batchHost=el('div',{class:'course-batches'});main.append(batchHost);
    const budgetHost=el('div',{}),results=el('div',{}),newResult=button('查看更新后的小节建议',revealResult,'secondary');newResult.hidden=true;
    async function revealResult(){
      if(!newResult.hidden){
        if(dirty&&!await confirmAction('查看新的小节建议？','当前尚未提交的输入会被替换。','查看新建议'))return;
        dirty=false;paintResult(true);
      }
      const target=results.querySelector('.plan-result-target');
      target?.scrollIntoView?.({block:'start'});target?.focus?.({preventScroll:true});
    }
    const sendAction=createPlanActionSender(api);
    const progress=createPlanProgress(ui,{refresh:()=>refreshProgress(),showResult:revealResult,actions:plan=>{
      const job=plan.jobs[0],items=[],waiting=planWaitingState(plan);
      if(waiting?.needsModelSetup&&location.pathname==='/admin')items.push(el('a',{href:'/admin?view=models'},'检查模型服务与课程制作开关'));
      if(!plan.writable||!plan.sourceAvailable)return items;
      if(['queued','running'].includes(job.status))items.push(button('停止拆课',async()=>{
        if(!await confirmAction('停止这次拆课？','已完成片段保留，已发请求结果可能未知。','停止拆课'))return;
        await sendAction(`${base()}/plans/${id}/jobs/${job.id}/cancel`,{});await refreshProgress();
      },'secondary'));
      if(['waiting_service','interrupted','unknown','failed'].includes(job.status)){
        items.push(...modelNotice(plan.models));
        if(plan.budget&&(plan.budget.remaining<=0||plan.budget.unresolved||plan.budget.running)){
          items.push(p(plan.budget.unresolved?'有调用用量待核实，请先在制作模型的调用记录中核实用量，再继续分析。':plan.budget.running?'还有调用正在处理，请稍后更新进度。':'拆课分析 token 预算已用完，请先调整上方预算再继续。','form-note'));return items;
        }
        const resume=async useCurrentModels=>{
          if(job.retryMayInvoke&&!await confirmAction('重新运行当前步骤？',`继续时先检查已有结果，必要时会新增调用并消耗 token；已完成片段不重跑。${guidance().retry}`,'继续当前步骤'))return;
          await sendAction(`${base()}/plans/${id}/jobs/${job.id}/resume`,{retryConfirmed:job.retryMayInvoke,useCurrentModels});await refreshProgress();
        };
        if(plan.models?.savedAvailable||!job.completedSegments&&plan.models?.currentAvailable&&!plan.models.changed)items.push(button(plan.models?.changed?'按原模型继续':job.guidance?.retryLabel??'继续拆课',()=>resume(false),'secondary'));
        if(plan.models?.currentAvailable&&plan.models.changed)items.push(p('可使用当前模型继续，已完成片段和用量保留。','form-note'),button('使用当前模型继续',()=>resume(true),'secondary'));
      }
      return items;
    }});
    const processDetails=disclosure('材料分析与制作记录',progress.root,budgetHost);main.append(results,newResult,processDetails);
    function paintResult(force=false){
      const key=JSON.stringify([d.revision,d.jobs[0]?.id,d.jobs[0]?.status==='reviewable',d.sourceAvailable,d.writable,d.canCreateBatch,d.courseProgress,d.otherLessons]);
      if(!force&&key===lastResult)return;
      if(dirty&&!force&&d.writable){newResult.hidden=false;return;}
      results.replaceChildren();renderPlanResult(results,id,d,refreshProgress);
      if(d.otherLessons?.length)results.append(section('其他已制作小节',p('这些小节来自此前的规划或单独制作，现有内容和进度仍然保留。','form-note'),...d.otherLessons.map(c=>el('article',{class:'course-row'},el('div',{},el('h3',{},c.title),p(c.label,'form-note')),el('a',{class:'button-link secondary',href:route(`&course=${c.id}`)},c.action)))));
      lastResult=key;newResult.hidden=true;
      const target=results.querySelector('.course-selection')??results.querySelector('section');target?.classList.add('plan-result-target');target?.setAttribute('tabindex','-1');
    }
    function paint(){
      sourceRevision.textContent=`来源修订 ${d.source.revision} · ${d.revision?`拆课修订 ${d.revision}`:'尚未生成拆课方案'}`;
      if(!d.sourceAvailable){results.replaceChildren(p(`来源暂不可用，记录仍保留。${guidance().source}`));progress.root.hidden=true;budgetHost.hidden=true;newResult.hidden=true;clearInterval(poll);return;}
      paintBatches();
      progress.root.hidden=false;budgetHost.hidden=false;progress.update(d);paintResult();processDetails.open=!d.proposal||['queued','running','failed','waiting_service','needs_input','interrupted','unknown'].includes(d.jobs[0]?.status);
      const key=JSON.stringify(d.budget);
      if(key!==lastBudget&&!dirty&&!budgetHost.contains?.(document.activeElement)){
        budgetHost.replaceChildren(watch(budgetPanel(d.budget,{url:`${base()}/plans/${id}/budget`,canManage:d.canManageBudget&&d.writable,title:'拆课分析 token 预算'})??el('div',{})));lastBudget=key;
      }
      clearInterval(poll);
      if(d.productionHistory?.some(b=>b.working)||['queued','running'].includes(d.jobs[0]?.status)||d.courseProgress?.some(c=>['queued','running'].includes(c.currentState??c.status)))poll=setInterval(()=>{void refreshProgress();},2500);
    }
    async function refreshProgress(){
      if(loading||generation!==mark)return;loading=true;
      try{const next=await api(`${base()}/plans/${id}`);if(generation!==mark)return;d=next;progress.error('');paint();}
      catch{if(generation===mark)progress.error('进度暂未更新，已有记录保留。可点击“更新进度”重试。');}
      finally{loading=false;}
    }
    if(d.currentPlan)main.append(section('历史方案',p('本记录保留原分析范围。'),el('a',{href:route(`&batchPlan=${d.currentPlan.id}`)},'打开当前方案')));
    if(d.planHistory?.length)main.append(disclosure('历史小节规划',...d.planHistory.map(x=>el('article',{class:'member'},p(`规划修订 ${x.revision} · ${dateText(x.updatedAt)}`,'form-note'),el('a',{href:route(`&batchPlan=${x.id}`)},'查看规划记录')))));
    function paintBatches(){
      const key=JSON.stringify(d.productionHistory);if(key===lastBatches)return;lastBatches=key;
      const rows=d.productionHistory??[],active=rows.filter(x=>['working','needs_attention','saved'].includes(x.status)),past=rows.filter(x=>!active.includes(x));
      const card=x=>el('article',{class:'course-row'},el('div',{},el('h3',{},`小节批次 · ${dateText(x.createdAt)}`),p(`${x.total??0} 个小节 · ${{working:'正在制作',needs_attention:'需要处理',ready:'草稿已准备',canceled:'已停止',saved:'进度已保存'}[x.status]??'进度已保存'}${x.working?' · '+x.working+' 节制作中':''}${x.needsAttention?' · '+x.needsAttention+' 节需处理':''}`,'form-note')),el('a',{class:'button-link secondary',href:route(`&batch=${x.id}`)},'查看批次进度'));
      batchHost.replaceChildren(...(active.length?[section('当前小节批次',p('查看本课程正在制作或尚需处理的批次，直接进入对应小节继续。','form-note'),...active.map(card))]:[]),...(past.length?[disclosure(`已完成与已停止批次 · ${past.length}`,...past.map(card))]:[]));
    }

    paint();
  }
  function renderPlanResult(main,id,d,reload){
    const j=d.jobs[0];
    if(j){const send=bind();
      if(j.baseRevision&&j.candidate&&j.status==='reviewable'){main.append(section('拆课修改候选',p(d.writable?'当前方案仍保留原样。查看差异后再决定是否采用。':'当前方案与修改候选保留；机构服务恢复后可决定是否采用。'),...j.diff.map(x=>disclosure(x.after?.title??x.before.title,el('div',{class:'split'},el('div',{},p('原方案','eyebrow'),x.before?lesson(x.before):p('原来没有此课')),el('div',{},p('修改候选','eyebrow'),x.after?lesson(x.after):p('候选中已合并或移除'))))),d.writable?button('采用拆课修改',async()=>{if(!await confirmAction('采用新的拆课方案？','只影响之后选择的新批次，原草稿、发布版和任务保持原版本。','采用拆课修改'))return;await api(`${base()}/plans/${id}/adopt`,{method:'POST',body:send({revision:d.revision,jobId:j.id,confirmed:true})});dirty=false;await reload();}):null));}
    }
    const v=d.proposal;if(!v)return;main.append(section('课程概览',p(`共 ${v.lessons.length} 个小节 · ${v.lessons.filter(l=>!(d.courseProgress??[]).some(c=>c.lessonId===l.id)).length} 节尚未开始${d.courseProgress?.length?' · '+courseCounts(d.courseProgress):''}`,'step-note'),disclosure('小节划分依据与未选页面',p(v.basis==='source_directory'?`模型引用第 ${v.directoryPages.join('、')} 页目录作为依据，请核对原文。`:'按内容推断的小节建议，并非原材料目录。','form-note'),...v.notes.map(p=>el('p',{},p)),...v.unassigned.map(x=>p(`第 ${x.page} 页暂不成课：${x.reason}`,'form-note')))));
    const revise=bind();if(d.writable&&!['queued','running'].includes(j?.status))main.append(actionPanel({label:'调整小节划分',title:'调整小节划分',description:'修改小节数量、页码和目标；不会改动已经开始制作的小节。',content:watch(form('生成拆课修改候选',[words('希望怎样合并、拆分或补充？','feedback'),p('例如：把前两页合成一课，其余课程保留；或补充第三课人物关系。无需手动编辑规则。','form-note')],async data=>{await api(`${base()}/plans/${id}/revise`,{method:'POST',body:revise({revision:d.revision,feedback:data.feedback})});dirty=false;await reload();}))}));
    if(v.questionResolutions?.length)main.append(disclosure('已处理的材料疑点',...v.questionResolutions.map(r=>el('article',{class:'member'},p(r.lessonIds.map(id=>v.lessons.find(l=>l.id===id)?.title??id).join('、'),'eyebrow'),p(r.handling==='resolved'?'已结合完整材料解释':'已在课程范围中避开'),p(r.reason),p(`依据第 ${compactPageRange(r.sourcePages)} 页`,'form-note')))));
    if(!d.canCreateBatch){main.append(section('小节建议',...v.lessons.map(lesson)),p(`当前暂不可创建新的制作批次，已有方案和制作记录仍已保留。${guidance().blocked}`,'step-note'));return;}
    const progress=new Map((d.courseProgress??[]).map(c=>[c.lessonId,c]));
    const boxes=[],eligible=v.lessons.map(l=>d.writable&&l.dialogueSuitable&&!l.questions.length&&!progress.has(l.id));
    const count=()=>boxes.filter((b,i)=>eligible[i]&&b.checked).length;
    const summary=p('','batch-selection-count'),remaining=p('','form-note'),feedback=p('','form-note');
    summary.setAttribute('role','status');summary.setAttribute('aria-live','polite');
    feedback.setAttribute('role','status');feedback.hidden=true;
    let submit,selectAll,clearSelection;const unitButtons=[];
    function updateSelection(message=''){
      boxes.forEach((b,i)=>{if(!eligible[i])b.checked=false;});
      const selected=count();summary.textContent=`已选 ${selected} 节 / 本批最多 ${d.maxCourses} 节`;
      const rest=eligible.filter(Boolean).length-selected;
      remaining.textContent=rest?`另有 ${rest} 节可制作小节未选，可稍后回来分批制作。`:selected?'本次已选中全部可制作小节。':'没有尚未制作且可选的小节；已有小节请从列表继续。';
      feedback.textContent=message;feedback.hidden=!message;
      if(selectAll)selectAll.disabled=!rest||selected>=d.maxCourses;
      if(clearSelection)clearSelection.disabled=!selected;
      for(const {unit,control} of unitButtons){
        const indices=v.lessons.map((l,i)=>l.unit===unit?i:-1).filter(i=>i>=0);
        const available=indices.filter(i=>eligible[i]),unselected=available.filter(i=>!boxes[i].checked).length;
        control.textContent=!available.length?`${unit} · ${indices.every(i=>progress.has(v.lessons[i].id))?'已进入批次':'暂无可选小节'}`:!unselected?`${unit} · 已选完`:`选入 ${unit}（${unselected} 节可选）`;
        control.disabled=!unselected||selected>=d.maxCourses;
      }
      if(submit){submit.textContent=selected?`开始制作所选 ${selected} 个小节`:'请先选择小节';submit.disabled=!selected;}
    }
    function selectGroup(unit){
      let room=d.maxCourses-count(),omitted=0;
      boxes.forEach((b,i)=>{if(!eligible[i]||b.checked||(unit&&v.lessons[i].unit!==unit))return;if(room>0){b.checked=true;room--;}else omitted++;});
      dirty=true;updateSelection(omitted?`本批已选满 ${d.maxCourses} 节${unit?`，该单元另有 ${omitted} 节未选`:''}。可取消部分选择后再调整，剩余小节也可稍后制作。`:'');
    }
    const rows=v.lessons.map((l,i)=>{
      const input=el('input',{type:'checkbox',name:'lesson',value:l.id,disabled:eligible[i]?undefined:''});boxes.push(input);
      input.addEventListener('change',()=>{
        if(count()>d.maxCourses){input.checked=false;updateSelection(`每批最多 ${d.maxCourses} 节。请先取消一节，再选择这节课。`);}
        else updateSelection();dirty=true;
      });
      const existing=progress.get(l.id),state=existing?(courseStatus[existing.currentState??existing.approval??existing.status]??'已有制作记录'):l.dialogueSuitable&&!l.questions.length?'尚未制作':'待确认范围';
      return el('article',{class:'course-selection-row'},el('div',{class:'course-selection-main'},el('label',{class:'check-field'},input,l.title),p(`${l.unit?l.unit+' · ':''}第 ${compactPageRange(l.pages)} 页 · ${state}`,'form-note')),el('div',{class:'actions'},actionPanel({label:'小节详情',title:l.title,description:'核对本课目标与来源范围。',content:lesson(l)}),existing?el('a',{class:'button-link secondary',href:route(`&course=${existing.courseId??existing.jobId}`)},existing.currentAction??'查看小节'):null));
    });
    const send=bind(),units=[...new Set(v.lessons.map(l=>l.unit).filter(Boolean))];
    // Selection is synchronous; the shared async action wrapper resets disabled
    // after completion, overriding the state calculated by updateSelection.
    const selectionButton=(label,onclick)=>el('button',{type:'button',class:'secondary',onclick},label);
    selectAll=selectionButton(`选满本批（最多 ${d.maxCourses} 节）`,()=>selectGroup());
    clearSelection=selectionButton('清空选择',()=>{for(const b of boxes)b.checked=false;dirty=true;updateSelection();});
    for(const unit of units)unitButtons.push({unit,control:selectionButton(`选入 ${unit}`,()=>selectGroup(unit))});
    const generate=form(()=>count()?`开始制作所选 ${count()} 个小节`:'请先选择小节',[
      p(`先选择本次要制作的小节，每批最多 ${d.maxCourses} 节。未选小节会保留，之后仍可回来选择。`),
      p('已进入批次的小节不可重复选择；请从上方“当前小节批次”或小节右侧入口继续。单元按钮只选择该单元尚未制作的小节。','form-note'),
      p('点击开始制作后，将自动完成材料理解、课程生成和内容复核；草稿准备好后，再预演、审核与发布。','form-note'),
      el('div',{class:'actions'},selectAll,clearSelection,...unitButtons.map(x=>x.control)),
      disclosure('本次制作要求（选填）',p('仅用于本次选中的小节，例如词汇难度、对话长度。若要合并小节或修改页码，请使用上方“调整小节划分”。','form-note'),field('教学要求','goal',{required:undefined,maxlength:'500',value:d.requirements.goal,placeholder:'例如：适合四年级，使用短句，每个活动练习主动提问'})),
      ...rows,

    ],async data=>{
      const lessonIds=boxes.filter((x,i)=>eligible[i]&&x.checked).map(x=>x.value);
      if(!lessonIds.length)throw Error('请先选择至少一个可制作小节。');
      if(lessonIds.length>d.maxCourses)throw Error(`每批最多选择${d.maxCourses}课。`);
      const result=await api(`${base()}/plans/${id}/batches`,{method:'POST',body:send({revision:d.revision,lessonIds,goal:data.goal,regenerateConfirmed:false})});go(route(`&batchPlan=${id}`));
    },{canSubmit:()=>count()>0});
    submit=generate.querySelector('button[type=submit]');submit.remove();
    const error=generate.querySelector('.error');error?.remove();
    const bar=el('div',{class:'batch-selection-bar','aria-label':'本批制作操作'},el('div',{},summary,remaining),submit,feedback,...(error?[error]:[]));
    generate.append(bar);updateSelection();
    const selection=section('课程小节',watch(generate));selection.classList.add('course-selection');main.append(selection);

  }
  async function batchView(main,id){
    const mark=generation,host=el('div',{class:'course-detail'});main.append(host);let loading=false;
    async function update(){if(loading)return;loading=true;try{const d=await api(`${base()}/batches/${id}`);if(mark!==generation)return;paint(d);clearInterval(poll);if(d.courses.some(c=>['queued','running'].includes(c.status)))poll=setInterval(()=>{void update().catch(()=>{});},2500);}finally{loading=false;}}
    function paint(d){
      const pending=d.courses.filter(c=>attentionStatuses.includes(c.currentState??c.approval??c.status)).length;
      host.replaceChildren(el('a',{href:route(`&batchPlan=${d.planId}`)},'← 返回课程小节'),heading('本批小节',d.title,`本次选择 ${d.total} 节 · ${courseCounts(d.courses)}`));
      const list=section('逐课进度',p(d.state==='canceled'?'本批已停止，已有课程保留。':d.status==='working'?'正在制作。进度会自动更新，可以先打开已完成的课程。':pending?'打开待处理课程查看原因并继续，已完成的其他课程不会重做。':'工作稿已准备好，逐课预演后提交审核。','form-note'));
      for(const c of d.courses){const state=c.currentState??c.approval??c.status;list.append(el('article',{class:'course-row'},el('div',{},el('h3',{},c.title),p(`第 ${compactPageRange(c.pages)} 页${c.draftRevision?` · 工作稿修订 ${c.draftRevision}`:''}`,'form-note'),c.disposition==='kept'?p('本次要求有变化，已保留现有工作稿；请在稿内提出修改意见。','form-note'):null),el('span',{class:`status-chip${attentionStatuses.includes(state)?' needs-attention':''}`},courseStatus[state]??'进度已保存'),d.sourceAvailable?el('a',{class:'button-link secondary',href:route(`&course=${c.courseId??c.jobId}`)},c.currentAction??courseAction(state)):p('来源暂不可用','form-note')));}
      host.append(list,button('更新进度',update,'secondary'));
      if(d.sourceChanged)host.append(p(`材料已有更新，本批保留来源修订 ${d.sourceRevision}。`,'form-note'));
      if(!d.sourceAvailable)host.append(p(`来源暂不可用，已有记录保留。${guidance().source}`,'step-note'));
      if(d.warnings.length)host.append(disclosure('跨课教学提示',...d.warnings.map(w=>p(w.text))));
      const send=bind();if(d.state==='active'&&d.status!=='drafts_ready')host.append(disclosure('其他操作',button('停止本批未完成制作',async()=>{if(!await confirmAction('停止本批未完成制作？','已完成草稿保留，未完成的结果可能仍需核对。','停止本批'))return;await api(`${base()}/batches/${id}/cancel`,{method:'POST',body:send({confirmed:true})});await update();},'secondary')));
    }
    await update();
  }
  async function view(main){document.title='课程建议与制作 · 开口小伙伴';const q=new URLSearchParams(location.search);if(q.get('batchStart'))await start(main,q.get('batchStart'));else if(q.get('batchPlan'))await planView(main,q.get('batchPlan'));else await batchView(main,q.get('batch'));}
  return{view,plan:planView,clear};
}
