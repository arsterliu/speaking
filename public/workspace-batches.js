import {exportPanel} from './workspace-course-packages.js';
import {workspacePage,navigateWorkspace,replaceWorkspaceState} from './workspace-routes.js';
import { courseStatus, courseCounts, courseAction, attentionStatuses } from './workspace-course-state.js';
import { createTokenBudgetPanel,budgetRecoveryMessage } from './workspace-token-budget.js';
import { createDesignHelpers } from './workspace-design.js';
import { authoringGuidance } from './workspace-guidance.js';
import { planWaitingState } from './workspace-plan-status.js';
import { createPlanProgress } from './workspace-plan-progress.js';
import { courseMaterialState, createCourseMaterialPreview } from './workspace-materials.js';
import {createCurriculumArtFields,artSettingsSavedMessage} from './curriculum-art-settings.js';
import {createCurriculumLessons,createPublicationPreparation} from './workspace-curricula.js';
const states={queued:'排队中',running:'处理中',waiting_service:'等待模型或服务就绪',needs_input:'待补充',interrupted:'已中断',unknown:'结果待核实',failed:'制作未完成',reviewable:'可审阅',needs_revision:'有待修订',adopted:'修改已采用',canceled:'已停止',saved:'记录已保存'};
export function compactPageRange(pages=[]){const runs=[];for(let i=0;i<pages.length;i++){const start=pages[i];let end=start;while(pages[i+1]===end+1)end=pages[++i];runs.push(start===end?String(start):`${start}—${end}`);}return runs.join('、');}
export function analysisPageSelection(source,requested){
  const numbers=requested??Array.from({length:source.pageCount},(_,i)=>i+1),pages=new Map((source.pages??[]).map(page=>[page.number,page]));
  const ready=[],omitted=[];
  for(const number of numbers){
    const page=pages.get(number);
    if(page?.state==='ready'&&!page.excluded&&!Object.hasOwn(page,'candidateText'))ready.push(number);
    else omitted.push(number);
  }
  return {requested:numbers,ready,omitted};
}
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
  const prefix=()=>workspacePage().area==='/admin'?'/api/platform':`/api/${workspacePage().area==='/org'?'org':'teach'}/${current().tenant.id}`;
  const guidance=()=>authoringGuidance(workspacePage().area==='/admin'?'platform':workspacePage().area==='/org'?'org':'teach',current());
  const base=()=>`${prefix()}/authoring-batches`,route=extra=>`${workspacePage().area}?view=authoring${extra??''}`;
  const bind=()=>{let old,id;return body=>{const s=JSON.stringify(body);if(old!==s){old=s;id=crypto.randomUUID();}return{...body,requestId:id};};};
  const words=(label,name,max=2000)=>{const id=crypto.randomUUID();return el('div',{class:'form-field'},el('label',{for:id},label),el('textarea',{id,name,rows:'3',maxlength:String(max),required:''}));};
  const check=(label,name)=>el('label',{class:'check-field'},el('input',{type:'checkbox',name}),label);
  const watch=node=>{node.addEventListener('input',()=>dirty=true);return node;};
  window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  function clear(){dirty=false;generation++;clearInterval(poll);poll=null;}
  const go=url=>{dirty=false;navigateWorkspace(url);};
  async function refresh(){if(dirty&&!await confirmAction('放弃未提交的输入？','进度已保存在服务器；本页尚未提交的选择和意见会丢弃。','刷新进度'))return;dirty=false;await render();}
  function pages(value,max){if(!value.trim())return undefined;const result=new Set();for(const x of value.replaceAll('，',',').split(',')){const m=/^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/u.exec(x);if(!m)throw Error('请填写页码，例如1-6, 9。');const a=Number(m[1]),b=Number(m[2]??m[1]);if(a<1||b<a||b>max)throw Error(`页码应在1—${max}之间。`);for(let n=a;n<=b;n++)result.add(n);}return [...result].sort((a,b)=>a-b);}
  function modelNotice(state){if(!state)return[];const names={understand:'材料理解',generate:'课程生成',review:'内容复核'},items=[];
    if(!state.enabled)items.push(p(`课程制作尚未开放。${guidance().modelSetup}`,'step-note'));
    if(state.missing.length)items.push(p(`尚未测试并启用：${state.missing.map(x=>names[x]).join('、')}。仅保存模型配置还不能使用。`,'step-note'));
    if(!state.currentAvailable&&workspacePage().area==='/admin')items.push(el('a',{href:'/admin?view=models'},'检查课程制作设置与模型服务'));
    return items;
  }
  async function start(main,materialId){
    const mark=generation,url=`${prefix()}/materials/${materialId}`;let s=await api(url),state=courseMaterialState(s),reading=false,setup,updateRange=()=>{},confirmation,confirmedRequest,starting=false;
    if(generation!==mark)return;
    const preparation=s.preparation?.status==='awaiting_pages'?s.preparation:null,requestedPreparation=new URLSearchParams(workspacePage().query).get('preparation');
    document.title='设置课程 · 开口小伙伴';
    main.classList.add('course-setup');
    const setupHeading=heading('新建课程 · 第 2 步，共 3 步','设置课程');
    main.append(el('a',{href:`${workspacePage().area}?view=materials&intent=create-course`},'← 重新选择材料'),setupHeading);
    const materialTitle=el('strong',{},s.title),metadata=p('','form-note'),status=p(state.message,'form-note'),reason=p('','form-note');status.setAttribute('role','status');
    const manage=el('a',{href:`${workspacePage().area}?view=materials&material=${materialId}`},s.canEdit?'前往材料管理':'查看材料详情');
    const updateButton=button('更新材料状态',()=>updateMaterial());
    const sourceActions=el('div',{class:'actions'},manage,updateButton),sourceSummary=el('div',{class:'course-material-summary'},materialTitle,metadata,status,reason,sourceActions);main.append(sourceSummary);
    const preview=createCourseMaterialPreview(ui,s,{url,isCurrent:()=>generation===mark});
    sourceSummary.append(preview.root);
    function paintMaterial(){
      materialTitle.textContent=s.title;
      metadata.textContent=`来源修订 ${s.revision} · ${s.pageCount?`共 ${s.pageCount} 页`:'正在读取页数'}`;
      status.textContent=state.message;reason.textContent=s.job?.reason??'';reason.hidden=!s.job?.reason;
      manage.hidden=state.ready||state.processing;updateButton.hidden=state.ready;updateButton.disabled=reading;sourceActions.hidden=manage.hidden&&updateButton.hidden;
      const submit=setup?.querySelector('button[type=submit]');if(submit&&setup.getAttribute('aria-busy')!=='true')submit.disabled=!state.ready||reading;
      preview.update(s);
      updateRange();
    }
    async function updateMaterial(){
      if(reading||generation!==mark)return;reading=true;paintMaterial();
      try{const next=await api(url);if(generation!==mark)return;s=next;state=courseMaterialState(s);}
      catch{if(generation!==mark)return;state={...state,ready:false,message:'暂时无法获取材料状态，请更新状态后再开始分析。'};}
      finally{reading=false;if(generation===mark){paintMaterial();watchMaterial();}}
    }
    function watchMaterial(){if(state.processing&&!poll)poll=setInterval(updateMaterial,2200);else if(!state.processing){clearInterval(poll);poll=null;}}
    paintMaterial();
    if(!s.writable||s.state!=='active'||!s.allowAdapt){main.append(p('这份材料当前不能用于课程制作，请返回选择其他材料。','step-note'));return;}
    if(requestedPreparation===s.preparation?.id&&s.preparation?.planId){main.append(p('本次课程设置已提交，分析进度已保存。'),el('a',{class:'button-link',href:route(`&batchPlan=${s.preparation.planId}`)},'查看本次课程分析'));return;}
    if(requestedPreparation&&requestedPreparation!==preparation?.id){main.append(p('材料范围或准备进度已变化，请重新选择材料。','step-note'));return;}
    const selected=preparation?Array.from({length:s.pageCount},(_,i)=>i+1).filter(n=>!preparation.excludedPages.includes(n)&&!s.pages?.find(p=>p.number===n)?.excluded):[];
    const selectedText=preparation?compactPageRange(selected).replaceAll('—','-').replaceAll('、',', '):'';
    const scopeField=field('分析范围','pageScope',{choices:[['all','全部可用页'],['custom','指定页码']]}),scopeInput=scopeField.querySelector('select');scopeInput.value=preparation?'custom':'all';
    const pageField=field('本次准备哪些页','pages',{required:preparation?'':undefined,maxlength:'500',value:selectedText,placeholder:'例如 1-12, 16',hint:preparation?'已带入上一步保留的范围，可在开始分析前调整。':'指定范围中的未就绪、已排除或待核对页面不会参与分析。'}),rangeSummary=p('','form-note');rangeSummary.setAttribute('aria-live','polite');
    const pageInput=pageField.querySelector('input');
    rangeSummary.classList.add('analysis-range');
    updateRange=()=>{
      const custom=scopeInput.value==='custom';
      pageField.hidden=!custom;pageInput.required=custom;
      const raw=pageInput.value??'';
      rangeSummary.classList.toggle('is-invalid',false);
      rangeSummary.hidden=false;
      pageInput.removeAttribute('aria-invalid');
      if(custom&&!raw.trim()){rangeSummary.textContent=`共 ${s.pageCount} 页，请填写要分析的页码。`;return;}
      try{
        const range=analysisPageSelection(s,custom?pages(raw,s.pageCount):undefined);
        rangeSummary.hidden=!custom&&range.ready.length>0&&!range.omitted.length;
        const omitted=range.omitted.length?`，其中 ${range.omitted.length} 页已排除或未就绪`:'';
        const count=custom?`已选 ${range.requested.length} 页`:`材料共 ${s.pageCount} 页`;
        rangeSummary.textContent=`${count}${omitted}。可分析 ${range.ready.length} 页${range.ready.length&&custom?' · 第 '+compactPageRange(range.ready)+' 页':''}`;
        if(!range.ready.length||preparation&&range.omitted.length&&custom){
          rangeSummary.classList.add('is-invalid');
          if(custom)rangeSummary.textContent+='，请调整范围。';
        }
      }catch(error){
        pageInput.setAttribute('aria-invalid','true');rangeSummary.classList.add('is-invalid');rangeSummary.textContent=error.message;
      }
    };
    scopeInput.addEventListener('change',updateRange);pageInput.addEventListener('input',updateRange);
    const teaching=disclosure('学生情况与教学重点（选填）',
      field('学生年龄或年级','ageNotes',{required:undefined,maxlength:'300'}),
      field('学生已有基础','abilityNotes',{required:undefined,maxlength:'500'}),
      field('课程教学重点','goal',{required:undefined,maxlength:'500'}));
    const artFields=createCurriculumArtFields(ui,{}, {creating:true});
    const artOptions=disclosure('画风与图片大小（手动生成）',artFields.root);
    const send=bind();setup=watch(form('核对分析范围与预算',[
      field('课程名称','title',{required:'',maxlength:'160',value:'',placeholder:'例如：四年级做客口语课'}),
      scopeField,pageField,rangeSummary,
      field('每课时建议时长（分钟）','minutes',{type:'number',min:'3',max:'30',value:'10'}),
      teaching,artOptions,p('下一步可返回修改，确认后才开始分析。','form-note')
    ],async data=>{
      if(!data.title?.trim())throw Error('请先填写课程名称，再开始分析。');
      if(!state.ready||reading)throw Error('请等待材料就绪后再开始分析。');
      const custom=data.pageScope==='custom'||data.pageScope===undefined&&Boolean(data.pages?.trim());
      const selectedPages=custom?pages(data.pages??'',s.pageCount):undefined;if(custom&&!selectedPages?.length)throw Error('请填写本次分析的页码范围。');
      const [source,config]=await Promise.all([api(url),api(`${base()}/setup`)]);if(generation!==mark)return;
      s=source;state=courseMaterialState(s);paintMaterial();
      if(!state.ready||!config.writable)throw Error('材料或制作权限已变化，请更新状态后重新核对。');
      if(!Number.isSafeInteger(config.analysisTokenBudget)||config.analysisTokenBudget<1)throw Error('暂时无法读取分析预算，请稍后重试。');
      if(selectedPages?.some(page=>page>s.pageCount))throw Error('材料页数已变化，请重新填写分析范围。');
      const range=analysisPageSelection(s,selectedPages);if(!range.ready.length)throw Error('本次范围没有可分析的页面，请调整范围。');
      if(preparation&&custom&&range.omitted.length)throw Error('所选页面尚未准备好或有待核对文字，请调整范围。');
      const artSettings=artFields.read(data);
      confirmedRequest=send({materialId,title:data.title.trim(),revision:s.revision,pages:range.ready,ageNotes:data.ageNotes,abilityNotes:data.abilityNotes,goal:data.goal,minutes:Number(data.minutes),artSettings,confirmedTokenBudget:config.analysisTokenBudget,...(preparation?{preparationId:preparation.id}:{})});
      const heading=el('h1',{tabindex:'-1'},'核对本次分析'),details=el('dl',{class:'analysis-summary'});
      for(const [label,value]of [['课程名称',confirmedRequest.title],['引用材料',`${s.title} · 修订 ${s.revision}`],['实际分析',`${range.ready.length} 页 · 第 ${compactPageRange(range.ready)} 页`],['本次分析预算',`${config.analysisTokenBudget.toLocaleString('zh-CN')} token`],['教学要求',[data.ageNotes,data.abilityNotes,data.goal,`每课时约 ${data.minutes} 分钟`].filter(Boolean).join(' · ')],['课时配图',`手动生成 · ${artFields.styleName(artSettings.styleId)} · 头像 ${artSettings.limits.avatarKB} KB / 背景 ${artSettings.limits.backgroundKB} KB`]])details.append(el('dt',{},label),el('dd',{},value));
      const back=button('返回修改',()=>{
        confirmation.hidden=true;setup.hidden=false;sourceSummary.hidden=false;setupHeading.hidden=false;
        document.title='设置课程 · 开口小伙伴';
        setup.querySelector('[name=title]')?.focus();
      },'secondary');
      const confirmForm=form('确认并开始分析',[p('确认后只分析材料并规划课时，选定课时后再制作内容。','form-note')],async()=>{
        if(starting||generation!==mark)return;starting=true;back.disabled=true;
        try{const result=await api(`${base()}/plans`,{method:'POST',body:confirmedRequest});if(generation===mark)go(route(`&batchPlan=${result.id}`));}
        finally{starting=false;back.disabled=false;}
      },{canSubmit:()=>!starting&&generation===mark});
      confirmation.replaceChildren(heading,details,...(range.omitted.length?[p(`本次不分析第 ${compactPageRange(range.omitted)} 页：这些页已排除、尚未就绪或文字候选待核对。`,'step-note')]:[]),p('预算是用量上限，实际用量按调用记录。课时制作和学生练习额度各自独立。','form-note'),confirmForm,back);
      confirmation.prepend(p('新建课程 · 第 3 步，共 3 步','eyebrow'));
      setupHeading.hidden=true;sourceSummary.hidden=true;document.title='核对本次分析 · 开口小伙伴';
      setup.hidden=true;confirmation.hidden=false;dirty=true;confirmation.scrollIntoView?.({block:'start'});heading.focus({preventScroll:true});
    },{canSubmit:()=>state.ready&&!reading}));
    setup.classList.add('analysis-setup');
    setup.addEventListener('invalid',event=>{
      for(let parent=event.target.parentElement;parent&&parent!==setup;parent=parent.parentElement){
        if(parent.tagName==='DETAILS')parent.open=true;
      }
    },true);
    confirmation=el('section',{class:'section analysis-confirmation',hidden:''});main.append(setup,confirmation);paintMaterial();
    watchMaterial();
  }
  function lesson(l){return el('article',{class:'member'},el('h3',{},l.title),l.unit?p(l.unit,'eyebrow'):null,p(`第 ${l.pages.join('、')} 页`,'form-note'),el('ul',{},...l.goals.map(g=>el('li',{},g))),l.reuseNote?p(`共用材料：${l.reuseNote}`,'form-note'):null,!l.dialogueSuitable?p(`暂不制作对话：${l.reason}`,'step-note'):null,...l.questions.map(q=>p(`待确认：${q}`,'step-note')));}
  async function planView(main,id){
    const mark=generation;let d=await api(`${base()}/plans/${id}`),loading=false,lastResult='',lastBudget='',lastBatches='';
    const query=new URLSearchParams(workspacePage().query),viewState={page:query.get('settings')==='images'?'settings':query.get('overview')??'lessons',filter:query.get('lessonStatus')??(location.hash?.startsWith('#lesson-')?'all':null),batch:false};
    const panels={lessons:el('div',{class:'curriculum-panel'}),records:el('div',{class:'curriculum-panel'}),settings:el('div',{class:'curriculum-panel'})};
    const tabs=el('div',{class:'curriculum-tabs',role:'group','aria-label':'课程页面'}),buttons=[];
    function saveView(){if(!window.history?.replaceState)return;const params=new URLSearchParams(workspacePage().query);params.set('overview',viewState.page);if(viewState.filter)params.set('lessonStatus',viewState.filter);replaceWorkspaceState(null,'',`${workspacePage().area}?${params}${location.hash??''}`);}
    function showPage(page){viewState.page=panels[page]?page:'lessons';for(const [key,panel]of Object.entries(panels))panel.hidden=key!==viewState.page;for(const [key,control]of buttons)control.setAttribute('aria-pressed',String(key===viewState.page));saveView();}
    for(const [key,label]of [['lessons','课时'],['records','制作记录'],['settings','课程设置']]){const control=el('button',{type:'button',class:'secondary',onclick:()=>showPage(key)},label);buttons.push([key,control]);tabs.append(control);}
    const sourceRevision=p('','form-note'),analysisProgress=el('div',{class:'curriculum-analysis-progress',hidden:''});
    document.title=`${d.title} · 课程课时`;
    main.append(el('a',{href:route()},'← 返回课程管理'),heading('课程详情',d.title),analysisProgress,tabs,...Object.values(panels));
    panels.settings.append(section('关联材料',sourceRevision,d.source.bookTitle?p(d.source.bookTitle):null,el('a',{href:`${workspacePage().area}?view=materials&material=${d.source.materialId}`},'查看课程材料'),d.sourceChanged?p('来源已有新修订，本方案保留原选用版本供核对。','step-note'):null,...d.source.unready.map(x=>p(`第 ${x.page} 页：${x.reason}，尚未纳入本次理解。`,'form-note'))));

    panels.records.append(el('a',{class:'button-link secondary',href:route(`&curriculum=${d.curriculumId??id}&section=production`)},'课程制作信息与预算'));
    const settingsHost=el('div',{class:'curriculum-settings'}),publicationHost=el('div',{class:'curriculum-publication-preparation'}),publicationNotice=el('div',{class:'curriculum-process-notice'}),planSettings=el('div',{}),batchHost=el('div',{class:'course-batches'});panels.settings.append(publicationHost,settingsHost,planSettings);panels.lessons.append(publicationNotice);panels.records.append(batchHost);let lastArtSettings='',settingsOpened=false;
    function paintArtSettings(){
      const settings=d.artSettings;if(!settings){settingsHost.replaceChildren();return;}
      const key=JSON.stringify([settings,d.writable]);if(key===lastArtSettings||dirty)return;lastArtSettings=key;
      const fields=createCurriculumArtFields(ui,settings),summary=p(`手动生成图片 · ${settings.style}`,'form-note');
      const editor=watch(form('保存课程图片设置',[fields.root],async data=>{
        d.artSettings=await api(`${base()}/plans/${id}/art-settings`,{method:'PUT',body:{requestId:crypto.randomUUID(),version:settings.version,...fields.read(data)}});dirty=false;lastArtSettings='';paintArtSettings();notice(artSettingsSavedMessage(d.artSettings.enabled));await refreshProgress();
      }));
      const launcher=d.writable&&d.sourceAvailable?actionPanel({label:'课程图片设置',title:'课程图片设置',description:'整门课程统一设置，所有课时继承。审核中和已发布版本保留原设置。',content:editor}):null;
      settingsHost.replaceChildren(el('article',{class:'config-summary'},el('div',{},el('h2',{},'课程设置'),summary),launcher));
      if(launcher&&!settingsOpened&&new URLSearchParams(workspacePage().query).get('settings')==='images'){settingsOpened=true;launcher.querySelector('button')?.click();}
    }
    const budgetHost=el('div',{}),results=el('div',{}),newResult=button('查看更新后的课时建议',revealResult,'secondary');newResult.hidden=true;
    async function revealResult(){
      showPage('lessons');
      if(!newResult.hidden){
        if(dirty&&!await confirmAction('查看新的课时建议？','当前尚未提交的输入会被替换。','查看新建议'))return;
        dirty=false;paintResult(true);
      }
      const target=results.querySelector('.plan-result-target');
      target?.scrollIntoView?.({block:'start'});target?.focus?.({preventScroll:true});
    }
    const sendAction=createPlanActionSender(api);
    const progress=createPlanProgress(ui,{refresh:()=>refreshProgress(),showResult:revealResult,expandHistory:false,actions:plan=>{
      const job=plan.jobs[0],items=[],waiting=planWaitingState(plan);
      if(waiting?.needsModelSetup&&workspacePage().area==='/admin')items.push(el('a',{href:'/admin?view=models'},'检查模型服务与课程制作开关'));
      if(!plan.writable||!plan.sourceAvailable)return items;
      if(['queued','running'].includes(job.status))items.push(button('停止拆课',async()=>{
        if(!await confirmAction('停止这次拆课？','已完成片段保留，已发请求结果可能未知。','停止拆课'))return;
        await sendAction(`${base()}/plans/${id}/jobs/${job.id}/cancel`,{});await refreshProgress();
      },'secondary'));
      if(['waiting_service','interrupted','unknown','failed'].includes(job.status)){
        items.push(...modelNotice(plan.models));
        if(plan.budget&&(plan.budget.remaining<=0||plan.budget.running)){
          items.push(p(`${plan.budget.remaining<=0?'分析预算已用完（含预留）。':''}${budgetRecoveryMessage({canManage:plan.canManageBudget,running:plan.budget.running})}`,'form-note'),
            button('查看分析预算',()=>{
              showPage('records');processDetails.open=true;
              const summary=processDetails.querySelector('summary');
              summary.scrollIntoView({block:'start'});summary.focus({preventScroll:true});
            },'secondary'));
          return items;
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
    const processDetails=disclosure('材料分析与制作记录',progress.root,budgetHost),processNotice=el('div',{class:'curriculum-process-notice'});
    if(d.curriculumId&&d.writable!==false)panels.lessons.append(exportPanel(ui,prefix()+'/authoring',d.curriculumId,d.title));
    panels.lessons.append(processNotice,results,newResult);panels.records.append(processDetails);
    function paintResult(force=false){
      const key=JSON.stringify([d.revision,d.jobs[0]?.id,d.jobs[0]?.status,d.jobs[0]?.recovery,d.models,d.budget,d.sourceAvailable,d.writable,d.canCreateBatch,d.courseProgress,d.otherLessons]);
      if(!force&&key===lastResult)return;
      if(dirty&&!force&&d.writable){newResult.hidden=false;return;}
      results.replaceChildren();planSettings.replaceChildren();renderPlanResult(results,id,d,refreshProgress,{settings:planSettings,state:viewState,onChange:saveView});
      lastResult=key;newResult.hidden=true;saveView();
      const target=results.querySelector('section');target?.classList.add('plan-result-target');target?.setAttribute('tabindex','-1');
    }
    function paint(){
      sourceRevision.textContent=`来源修订 ${d.source.revision} · ${d.revision?`拆课修订 ${d.revision}`:'尚未生成拆课方案'}`;
      publicationHost.replaceChildren(...[createPublicationPreparation(ui,d.publicationReadiness,{refresh:refreshProgress})].filter(Boolean));
      publicationNotice.replaceChildren(...(d.publicationReadiness&&!d.publicationReadiness.ready?[el('div',{class:'curriculum-publication-notice'},p('发布准备：引用材料范围尚需处理，可继续制作课时。','form-note'),el('button',{type:'button',class:'secondary small',onclick:()=>showPage('settings')},'查看发布准备'))]:[]));
      paintArtSettings();paintBatches();
      if(!d.sourceAvailable){results.replaceChildren(p(`来源暂不可用，已有课时与制作记录仍可查看。${guidance().source}`));planSettings.replaceChildren();renderPlanResult(results,id,{...d,writable:false,canCreateBatch:false},refreshProgress,{settings:planSettings,state:viewState,onChange:saveView});analysisProgress.hidden=true;progress.root.hidden=true;budgetHost.hidden=true;newResult.hidden=true;clearInterval(poll);return;}
      const job=d.jobs[0],showAnalysis=job&&(!d.proposal||['queued','running','failed','waiting_service','needs_input','interrupted','unknown'].includes(job.status));
      if(showAnalysis&&!analysisProgress.contains(progress.root)){
        analysisProgress.append(progress.root);
        processDetails.querySelector('summary').textContent='材料分析预算';
      }
      // Keep the same status region in place as a running job is completed.
      analysisProgress.hidden=!analysisProgress.contains(progress.root);
      const pendingBatch=d.productionHistory?.some(b=>['working','needs_attention','saved'].includes(b.status));
      processNotice.replaceChildren(...(pendingBatch?[p('课程有制作中或待处理的课时批次。','step-note'),el('button',{type:'button',class:'secondary',onclick:()=>showPage('records')},'查看课时批次')]:[]));
      progress.root.hidden=!job;budgetHost.hidden=false;progress.update(d);paintResult();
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
    if(d.currentPlan)panels.lessons.prepend(section('历史方案',p('本记录保留原分析范围。'),el('a',{href:route(`&batchPlan=${d.currentPlan.id}`)},'打开当前方案')));
    if(d.planHistory?.length)panels.records.append(disclosure('历史课时规划',...d.planHistory.map(x=>el('article',{class:'member'},p(`规划修订 ${x.revision} · ${dateText(x.updatedAt)}`,'form-note'),el('a',{href:route(`&batchPlan=${x.id}`)},'查看规划记录')))));
    function paintBatches(){
      const key=JSON.stringify(d.productionHistory);if(key===lastBatches)return;lastBatches=key;
      const rows=d.productionHistory??[],active=rows.filter(x=>['working','needs_attention','saved'].includes(x.status)),past=rows.filter(x=>!active.includes(x));
      const card=x=>el('article',{class:'course-row'},el('div',{},el('h3',{},`课时批次 · ${dateText(x.createdAt)}`),p(`${x.total??0} 个课时 · ${{working:'正在制作',needs_attention:'需要处理',ready:'草稿已准备',canceled:'已停止',saved:'进度已保存'}[x.status]??'进度已保存'}${x.working?' · '+x.working+' 节制作中':''}${x.needsAttention?' · '+x.needsAttention+' 节需处理':''}`,'form-note')),el('a',{class:'button-link secondary',href:route(`&batch=${x.id}`)},'查看批次进度'));
      batchHost.replaceChildren(...(active.length?[section('当前课时批次',p('查看本课程正在制作或尚需处理的批次，直接进入对应课时继续。','form-note'),...active.map(card))]:[]),...(past.length?[disclosure(`已完成与已停止批次 · ${past.length}`,...past.map(card))]:[]));
    }

    paint();showPage(viewState.page);
    if(location.hash?.startsWith('#lesson-')){showPage('lessons');const target=[...results.querySelectorAll('.curriculum-lesson')].find(row=>`#${row.id}`===location.hash);target?.scrollIntoView?.({block:'center'});}
  }
  function renderPlanResult(main,id,d,reload,{settings=main,state={},onChange}={}){
    const j=d.jobs[0];
    if(j?.recovery){
      const recovery=j.recovery,active=['queued','running'].includes(j.status);
      const panel=section(active?'正在修复拆课方案':'拆课方案需要修复',
        p(active?`正在进行第 ${recovery.attempts} / ${recovery.maximum} 轮自动修复，无需填写调整意见。`:recovery.attempts===0?'本次尚未执行自动修复，系统会根据以下检查结果修正方案。':`已尝试 ${recovery.attempts} 轮自动修复，本轮已暂停。可继续让系统修复，无需逐项填写意见。`,'step-note'),
        el('ul',{},...recovery.issues.map(issue=>el('li',{},issue))),
        p(`已完成的 ${j.completedSegments} 段材料分析已保留；继续时只修正最终方案。`,'form-note'));
      panel.classList.add('plan-recovery');main.append(panel);
      if(recovery.feedback)panel.append(p(`上次调整意见：${recovery.feedback}`,'form-note'));
      const modelReady=d.models?.savedAvailable||d.models?.currentAvailable;
      const budgetReady=!d.budget||d.budget.remaining>0&&!d.budget.running;
      if(j.status==='failed'&&d.writable&&d.sourceAvailable&&modelReady&&budgetReady){
        const send=createPlanActionSender(api),feedback=words('希望如何调整拆课方案？','feedback',1600);feedback.querySelector('textarea').value=recovery.feedback;
        panel.append(p('系统会结合原材料分析补齐页码、复用用途和遗漏说明。继续修复会使用本课剩余 token 预算。','form-note'),button('自动修复并继续',async()=>{
          await send(`${base()}/plans/${id}/jobs/${j.id}/resume`,{retryConfirmed:true,useCurrentModels:!d.models.savedAvailable&&d.models.currentAvailable});dirty=false;await reload();
        }));
        const choices=d.models.changed?field('继续使用的模型','model',{choices:[...(d.models.savedAvailable?[['saved','原模型']]:[]),...(d.models.currentAvailable?[['current','当前模型']]:[])]}):null;
        const editor=watch(form('提交意见并继续修复',[feedback,choices,p('仅在希望改变教学目标、课时数量或内容取舍时填写。页码冲突和遗漏等检查问题由系统处理。','form-note')],async data=>{
          if(!data.feedback?.trim())throw Error('请填写调整意见。');
          if(!await confirmAction('提交调整意见并继续修复？','保留已完成的材料分析，修复会消耗本课 token 预算；成功后仍需核对课时建议。','提交意见并继续'))return;
          await send(`${base()}/plans/${id}/jobs/${j.id}/resume`,{feedback:data.feedback.trim(),retryConfirmed:true,useCurrentModels:data.model==='current'});dirty=false;await reload();
        }));
        panel.append(actionPanel({label:'补充教学要求后继续（可选）',title:'补充教学要求',description:'有额外教学安排时，用自然语言补充，再由模型修正方案。',content:editor}));
      }else if(!active)panel.append(p(!d.writable||!d.sourceAvailable?'当前仅能查看，材料或服务恢复后可调整并继续。':!modelReady?'模型服务就绪后可调整并继续。':'请先补充制作预算，再调整并继续。','form-note'));
    }
    if(j){const send=bind();
      if(j.baseRevision&&j.candidate&&j.status==='reviewable'){main.append(section('拆课修改候选',p(d.writable?'当前方案仍保留原样。查看差异后再决定是否采用。':'当前方案与修改候选保留；机构服务恢复后可决定是否采用。'),...j.diff.map(x=>disclosure(x.after?.title??x.before.title,el('div',{class:'split'},el('div',{},p('原方案','eyebrow'),x.before?lesson(x.before):p('原来没有此课')),el('div',{},p('修改候选','eyebrow'),x.after?lesson(x.after):p('候选中已合并或移除'))))),d.writable?button('采用拆课修改',async()=>{if(!await confirmAction('采用新的拆课方案？','只影响之后选择的新批次，原草稿、发布版和任务保持原版本。','采用拆课修改'))return;await api(`${base()}/plans/${id}/adopt`,{method:'POST',body:send({revision:d.revision,jobId:j.id,confirmed:true})});dirty=false;await reload();}):null));}
    }
    const v=d.proposal;if(!v){if(d.otherLessons?.length)main.append(createCurriculumLessons(ui,{plan:d,route,state,onChange}));return;}settings.append(section('课时规划',p(`共 ${v.lessons.length} 个课时 · ${v.lessons.filter(l=>!(d.courseProgress??[]).some(c=>c.lessonId===l.id)).length} 节尚未开始${d.courseProgress?.length?' · '+courseCounts(d.courseProgress):''}`,'step-note'),disclosure('课时划分依据与未选页面',p(v.basis==='source_directory'?`模型引用第 ${v.directoryPages.join('、')} 页目录作为依据，请核对原文。`:'按内容推断的课时建议，并非原材料目录。','form-note'),...v.notes.map(p=>el('p',{},p)),...v.unassigned.map(x=>p(`第 ${x.page} 页暂不成课：${x.reason}`,'form-note')))));
    const revise=bind();if(d.writable&&!['queued','running'].includes(j?.status))settings.append(actionPanel({label:'调整课时划分',title:'调整课时划分',description:'修改课时数量、页码和目标；不会改动已经开始制作的课时。',content:watch(form('生成拆课修改候选',[words('希望怎样合并、拆分或补充？','feedback'),p('例如：把前两页合成一课，其余课程保留；或补充第三课人物关系。无需手动编辑规则。','form-note')],async data=>{await api(`${base()}/plans/${id}/revise`,{method:'POST',body:revise({revision:d.revision,feedback:data.feedback})});dirty=false;await reload();}))}));
    if(v.questionResolutions?.length)settings.append(disclosure('已处理的材料疑点',...v.questionResolutions.map(r=>el('article',{class:'member'},p(r.lessonIds.map(id=>v.lessons.find(l=>l.id===id)?.title??id).join('、'),'eyebrow'),p(r.handling==='resolved'?'已结合完整材料解释':'已在课程范围中避开'),p(r.reason),p(`依据第 ${compactPageRange(r.sourcePages)} 页`,'form-note')))));
    const overview=createCurriculumLessons(ui,{plan:d,route,state,onChange,details:l=>actionPanel({label:'课时详情',title:l.title,description:'核对本课目标与来源范围。',content:lesson(l)}),onBatch:()=>showBatch(true)});
    main.append(overview);
    let selection;
    function showBatch(open){state.batch=open;overview.hidden=open;if(selection)selection.hidden=!open;onChange?.();}
    if(!d.canCreateBatch||!d.writable){main.append(p(`当前暂不可创建新的制作批次，已有课时和记录仍可查看。${guidance().blocked}`,'form-note'));return;}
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
      remaining.textContent=rest?`另有 ${rest} 节可制作课时未选，可稍后回来分批制作。`:selected?'本次已选中全部可制作课时。':'没有尚未制作且可选的课时；已有课时请从列表继续。';
      feedback.textContent=message;feedback.hidden=!message;
      if(selectAll)selectAll.disabled=!rest||selected>=d.maxCourses;
      if(clearSelection)clearSelection.disabled=!selected;
      for(const {unit,control} of unitButtons){
        const indices=v.lessons.map((l,i)=>l.unit===unit?i:-1).filter(i=>i>=0);
        const available=indices.filter(i=>eligible[i]),unselected=available.filter(i=>!boxes[i].checked).length;
        control.textContent=!available.length?`${unit} · ${indices.every(i=>progress.has(v.lessons[i].id))?'已进入批次':'暂无可选课时'}`:!unselected?`${unit} · 已选完`:`选入 ${unit}（${unselected} 节可选）`;
        control.disabled=!unselected||selected>=d.maxCourses;
      }
      if(submit){submit.textContent=selected?`开始制作所选 ${selected} 个课时`:'请先选择课时';submit.disabled=!selected;}
    }
    function selectGroup(unit){
      let room=d.maxCourses-count(),omitted=0;
      boxes.forEach((b,i)=>{if(!eligible[i]||b.checked||(unit&&v.lessons[i].unit!==unit))return;if(room>0){b.checked=true;room--;}else omitted++;});
      dirty=true;updateSelection(omitted?`本批已选满 ${d.maxCourses} 节${unit?`，该单元另有 ${omitted} 节未选`:''}。可取消部分选择后再调整，剩余课时也可稍后制作。`:'');
    }
    const rows=v.lessons.map((l,i)=>{
      const input=el('input',{type:'checkbox',name:'lesson',value:l.id,disabled:eligible[i]?undefined:''});boxes.push(input);
      input.addEventListener('change',()=>{
        if(count()>d.maxCourses){input.checked=false;updateSelection(`每批最多 ${d.maxCourses} 节。请先取消一节，再选择这节课。`);}
        else updateSelection();dirty=true;
      });
      const existing=progress.get(l.id),state=existing?(existing.currentLabel??courseStatus[existing.currentState??existing.approval??existing.status]??'已有制作记录'):l.dialogueSuitable&&!l.questions.length?'尚未制作':'待确认范围';
      return el('article',{class:'course-selection-row',id:`batch-lesson-${l.id}`},el('div',{class:'course-selection-main'},el('label',{class:'check-field'},input,l.title),p(`${l.unit?l.unit+' · ':''}第 ${compactPageRange(l.pages)} 页 · ${state}`,'form-note')),el('div',{class:'actions'},actionPanel({label:'课时详情',title:l.title,description:'核对本课目标与来源范围。',content:lesson(l)}),existing?el('a',{class:'button-link secondary',href:route(`&course=${existing.courseId??existing.jobId}`)},existing.currentAction??'查看课时'):null));
    });
    const send=bind(),units=[...new Set(v.lessons.map(l=>l.unit).filter(Boolean))];
    // Selection is synchronous; the shared async action wrapper resets disabled
    // after completion, overriding the state calculated by updateSelection.
    const selectionButton=(label,onclick)=>el('button',{type:'button',class:'secondary',onclick},label);
    selectAll=selectionButton(`选满本批（最多 ${d.maxCourses} 节）`,()=>selectGroup());
    clearSelection=selectionButton('清空选择',()=>{for(const b of boxes)b.checked=false;dirty=true;updateSelection();});
    for(const unit of units)unitButtons.push({unit,control:selectionButton(`选入 ${unit}`,()=>selectGroup(unit))});
    const generate=form(()=>count()?`开始制作所选 ${count()} 个课时`:'请先选择课时',[
      p(`每批最多 ${d.maxCourses} 节。只制作选中的新课时，未选课时可稍后制作。`),
      p('开始后按课时使用制作额度。生成的工作稿仍需预演、审核和发布。','form-note'),
      el('div',{class:'actions'},selectAll,clearSelection,...unitButtons.map(x=>x.control)),
      disclosure('本次制作要求（选填）',p('仅用于本次选中的课时，例如词汇难度、对话长度。若要合并课时或修改页码，请在“课程设置”中调整课时划分。','form-note'),field('教学要求','goal',{required:undefined,maxlength:'500',value:d.requirements?.goal??'',placeholder:'例如：适合四年级，使用短句，每个活动练习主动提问'})),
      ...rows.filter((row,i)=>!progress.has(v.lessons[i].id)),

    ],async data=>{
      const lessonIds=boxes.filter((x,i)=>eligible[i]&&x.checked).map(x=>x.value);
      if(!lessonIds.length)throw Error('请先选择至少一个可制作课时。');
      if(lessonIds.length>d.maxCourses)throw Error(`每批最多选择${d.maxCourses}课。`);
      const result=await api(`${base()}/plans/${id}/batches`,{method:'POST',body:send({revision:d.revision,lessonIds,goal:data.goal})});go(route(`&batchPlan=${id}`));
    },{canSubmit:()=>count()>0});
    submit=generate.querySelector('button[type=submit]');submit.remove();
    const error=generate.querySelector('.error');error?.remove();
    const bar=el('div',{class:'batch-selection-bar','aria-label':'本批制作操作'},el('div',{},summary,remaining),submit,feedback,...(error?[error]:[]));
    generate.append(bar);updateSelection();
    selection=section('批量制作',el('button',{type:'button',class:'secondary',onclick:()=>showBatch(false)},'← 返回课时列表'),watch(generate));selection.classList.add('course-selection');main.append(selection);showBatch(state.batch===true);

  }
  async function batchView(main,id){
    const mark=generation,host=el('div',{class:'course-detail'});main.append(host);let loading=false;
    async function update(){if(loading)return;loading=true;try{const d=await api(`${base()}/batches/${id}`);if(mark!==generation)return;paint(d);clearInterval(poll);if(d.courses.some(c=>['queued','running'].includes(c.status)))poll=setInterval(()=>{void update().catch(()=>{});},2500);}finally{loading=false;}}
    function paint(d){
      const pending=d.courses.filter(c=>attentionStatuses.includes(c.currentState??c.approval??c.status)).length;
      host.replaceChildren(el('a',{href:route(`&batchPlan=${d.planId}`)},'← 返回课程课时'),heading('本批课时',d.title,`本次选择 ${d.total} 节 · ${courseCounts(d.courses)}`));
      const list=section('逐课进度',p(d.state==='canceled'?'本批已停止，已有课程保留。':d.status==='working'?'正在制作。进度会自动更新，可以先打开已完成的课程。':pending?'打开待处理课程查看原因并继续，已完成的其他课程不会重做。':'工作稿已准备好，逐课预演后提交审核。','form-note'));
       for(const c of d.courses){const state=c.currentState??c.approval??c.status,stopped=c.status==='canceled'&&!c.draftId;list.append(el('article',{class:'course-row'},el('div',{},el('h3',{},c.title),p(`第 ${compactPageRange(c.pages)} 页${c.draftRevision?` · 工作稿修订 ${c.draftRevision}`:''}`,'form-note'),c.disposition==='kept'?p('本次要求有变化，已保留现有工作稿；请在稿内提出修改意见。','form-note'):null),el('span',{class:`status-chip${attentionStatuses.includes(state)?' needs-attention':''}`},c.currentLabel??courseStatus[state]??'进度已保存'),d.sourceAvailable?el('a',{class:'button-link secondary',href:route(stopped?`&job=${c.jobId}&batch=${id}`:`&course=${c.courseId??c.jobId}`)},stopped?'查看停止记录':c.currentAction??courseAction(state)):p('来源暂不可用','form-note')));}
      host.append(list,button('更新进度',update,'secondary'));
      if(d.sourceChanged)host.append(p(`材料已有更新，本批保留来源修订 ${d.sourceRevision}。`,'form-note'));
      if(!d.sourceAvailable)host.append(p(`来源暂不可用，已有记录保留。${guidance().source}`,'step-note'));
      if(d.warnings.length)host.append(disclosure('跨课教学提示',...d.warnings.map(w=>p(w.text))));
      const send=bind();if(d.state==='active'&&d.status!=='drafts_ready')host.append(disclosure('其他操作',button('停止本批未完成制作',async()=>{if(!await confirmAction('停止本批未完成制作？','已完成草稿保留，未完成的结果可能仍需核对。','停止本批'))return;await api(`${base()}/batches/${id}/cancel`,{method:'POST',body:send({confirmed:true})});await update();},'secondary')));
    }
    await update();
  }
  async function view(main){document.title='课程建议与制作 · 开口小伙伴';const q=new URLSearchParams(workspacePage().query);if(q.get('batchStart'))await start(main,q.get('batchStart'));else if(q.get('batchPlan'))await planView(main,q.get('batchPlan'));else await batchView(main,q.get('batch'));}
  return{view,plan:planView,clear};
}
