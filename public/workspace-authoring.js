import {exportPanel,importPanel} from './workspace-course-packages.js';
import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import {safeAuthoringReturn} from './authoring-navigation.js';
import {createRevisionView} from './workspace-revision.js';
import {revisionScopes,revisionScopeValue,revisionScopeRequest} from './course-structure.js';
import {createSpeechViews} from './workspace-speech.js';
import {courseWorkflow} from './course-workflow.js';
import { createAuthoringStudio } from './workspace-authoring-studio.js';
import {createAuthoringProgress} from './workspace-authoring-progress.js';
import { createLearningViews,simulationStatus } from './workspace-learning.js';
import {createCourseArtViews} from './workspace-course-art.js';
import {createArtImages} from './course-art-images.js';
import {createArtConfirmation} from './workspace-art-confirmation.js';
import {createCurriculumArtSettings} from './curriculum-art-settings.js';
import {createPreviewNotes} from './preview-notes.js';
import { courseStatus, courseAction, attentionStatuses, courseSteps, recoverySummary, courseWaitingState } from './workspace-course-state.js';
import { createTokenBudgetPanel,tokenText,budgetRecoveryMessage } from './workspace-token-budget.js';
import { createDesignHelpers } from './workspace-design.js';
import { createBatchViews } from './workspace-batches.js';
import { createCourseReviewContent } from './course-review-content.js';
import { authoringGuidance } from './workspace-guidance.js';
import { curriculumSummaries } from './workspace-curricula.js';
import {reviewPresentation,reviewHandlingChoices,reviewHandlingFeedback} from './workspace-review-actions.js';

const statuses = courseStatus;
const stages = { understand:'理解材料',generate:'生成课程',review:'内容复核' };
const purposeNames = { understand:'材料理解',generate:'课程生成',review:'内容复核' };
const phaseLabel=j=>j.operation==='revise'?({understand:'核对材料',generate:'修改内容',review:'检查修改内容'})[j.stage]:stages[j.stage];
const jobStatus=j=>courseWaitingState(j)?.ready?'已具备继续条件':j.operation==='revise'&&j.status==='reviewable'&&Array.isArray(j.diff)&&!j.diff.length?'没有内容变化':j.operation==='revise'?({queued:'修改已排队',running:'正在修改',reviewable:'修改待采用',adopted:'修改已采用',canceled:'修改已结束'})[j.status]??statuses[j.status]:statuses[j.status];
export function createAuthoringViews(ui) {
  const speechViews=createSpeechViews(ui);
  const learning=createLearningViews(ui),studio=createAuthoringStudio(ui),artViews=createCourseArtViews(ui),artImages=createArtImages(ui),artConfirmation=createArtConfirmation(ui),curriculumSettings=createCurriculumArtSettings(ui);
  let closeArtConfirmation=()=>{};
  let closePreview=()=>{};
  const previewIds=new Map();
  const previewNotes=new Map();
  const batches=createBatchViews(ui),budgetPanel=createTokenBudgetPanel(ui);
  const { el,p,button,field,form,section,heading,api,current,render,notice,dateText,publication } = ui;
  const { disclosure,confirmAction,actionPanel } = createDesignHelpers({el,p}); let poll,viewGeneration=0,currentCourse=null;
  const courseContent = createCourseReviewContent(ui);
  const validationRequests=new Map(),runningTests=new Set();let modelPurposeToOpen;
  const area = () => workspacePage().area === '/admin' ? 'platform' : workspacePage().area === '/org' ? 'org' : 'teach';
  const base = () => area() === 'platform' ? '/api/platform/authoring' : `/api/${area()}/${current().tenant.id}/authoring`;
  const materialBase = () => base().replace(/authoring$/u,'materials');
  const route = extra => {const q=new URLSearchParams(workspacePage().query);return `${workspacePage().area}?view=authoring${extra ?? ''}${q.get('issue')?'&issue='+q.get('issue'):''}${extra&&q.get('batch')?'&batch='+q.get('batch'):''}`;};
  const requestBody=()=>{
    let fingerprint,requestId;
    return body=>{const next=JSON.stringify(body);if(next!==fingerprint){fingerprint=next;requestId=crypto.randomUUID();}return{...body,requestId};};
  };
  const check = (label,name,checked=false) => el('label',{class:'check-field'},el('input',{type:'checkbox',name,value:'on',checked:checked?'':undefined}),el('span',{},label));
  const words = (label,name,max=2000,value='') => { const id=`text-${crypto.randomUUID()}`; return el('div',{class:'form-field'},el('label',{for:id},label),el('textarea',{id,name,rows:'4',maxlength:String(max),required:''},value)); };
  function reviewHandlingFields({selected,feedback=''}={}){
    const note=words('具体修改要求','feedback',1600,feedback);
    const input=note.querySelector('textarea');input.placeholder='例如：接受其他自然的欢迎说法，不要求逐字复述；第二个场景请保留。';
    const radios=reviewHandlingChoices.map(choice=>el('input',{type:'radio',name:'reviewHandling',value:choice.value,required:'',...(choice.value===selected?{checked:''}:{})}));
    const sync=()=>{const custom=radios.some(r=>r.value==='custom'&&r.checked);note.hidden=!custom;input.required=custom;input.disabled=!custom;};
    for(const radio of radios)radio.addEventListener('change',sync);sync();
    return [el('fieldset',{class:'review-handling'},el('legend',{},'这些意见如何处理？'),...reviewHandlingChoices.map((choice,i)=>el('label',{class:'review-handling-option'},radios[i],el('span',{},el('strong',{},choice.label),p(choice.description,'form-note'))))),note,p('请选择一种处理方式。选择“填写修改意见”后，必须填写具体要求才能提交。','form-note')];
  }
  function clear(){ studio.clear();speechViews.clear();closePreview();closeArtConfirmation();closeArtConfirmation=()=>{};curriculumSettings.clear();learning.clear();viewGeneration++;clearInterval(poll); poll=null;batches.clear(); }
  async function view(main) {
    clear(); currentCourse=null; const query = new URLSearchParams(workspacePage().query);
    if(query.get('help')==='1')return helpView(main,query);
    if(query.get('section')==='production'&&(query.get('curriculum')||query.get('materialGroup')))return courseProductionView(main,query.get('curriculum')??query.get('materialGroup'));
    if(query.get('batchStart')||query.get('batchPlan')||query.get('batch')&&!query.get('draft')&&!query.get('job'))return batches.view(main);
    document.title='课程管理 · 开口小伙伴';

    if(query.get('issue'))main.append(el('a',{href:`${workspacePage().area}?view=issues&issue=${query.get('issue')}`},'← 返回关联课程问题'));
    if(query.get('course')){
      const list=await api(base());currentCourse=list.courses.find(c=>c.id===query.get('course'));
      if(!currentCourse)throw Error('这个课时不存在或当前身份无权查看。');
      currentCourse.overviewHref=route(currentCourse.curriculumId?`&curriculum=${currentCourse.curriculumId}#lesson-${currentCourse.id}`:currentCourse.materialId?`&materialGroup=${currentCourse.materialId}#lesson-${currentCourse.id}`:'');
      if(currentCourse.jobId){const detail=el('div',{class:'course-detail'});main.append(detail);return jobView(detail,currentCourse.jobId);}
      return draftView(main,currentCourse.draftId);
    }
    if(query.get('draft')) return draftView(main,query.get('draft'));
    if(query.get('job')){const detail=el('div',{class:'course-detail'});main.append(detail);return jobView(detail,query.get('job'));}
    if(query.get('selection')){main.append(p('旧的选页制作入口已停用，请从材料新建课程。','step-note'));return curriculumIndex(main);}
    if(query.get('curriculum')||query.get('materialGroup')){
      const id=query.get('curriculum')??query.get('materialGroup'),plans=await api(base().replace(/authoring$/u,'authoring-batches'));
      const group=plans.groups.find(g=>(g.curriculumId??g.materialId)===id)??plans.groups.find(g=>g.materialId===id);
      if(group)return batches.plan(main,group.current.id);
      query.set('materialGroup',id);
    }else return curriculumIndex(main);
    const list = await api(base());
    const materialGroup=query.get('materialGroup');
    const entries=list.courses.filter(c=>!materialGroup||(c.curriculumId??c.materialId??c.id)===materialGroup).map(c=>({...c,href:route(`&course=${c.id}`)}));
    if(!entries.length){main.append(el('a',{href:route()},'← 返回课程管理'),heading('课程管理','课程记录已不存在','请从当前材料新建课程。'),list.writable?el('a',{class:'button-link',href:`${workspacePage().area}?view=materials&intent=create-course`},'新建课程'):null);return;}
    main.append(el('a',{href:route()},'← 返回课程管理'),heading('课程详情',entries[0]?.curriculumTitle??entries[0]?.sourceTitle??'准备课程课时','选择课时继续制作，或使用关联材料准备新的课时。'),el('a',{class:'button-link secondary',href:route(`&curriculum=${encodeURIComponent(materialGroup)}&section=production`)},'课程制作信息'));
    entries.sort((a,b)=>(a.packageOrder??Infinity)-(b.packageOrder??Infinity));
    if(list.writable&&entries[0].curriculumId)main.append(exportPanel(ui,base(),entries[0].curriculumId,entries[0].curriculumTitle));
    const drafts=section('课程课时'),filter=el('select',{'aria-label':'课时状态'},...['全部','待处理','制作中','待确认配图','待预演确认','待提交审核','待审核','待发布','已发布'].map(x=>el('option',{value:x},x))),search=el('input',{type:'search','aria-label':'查找课时',placeholder:'搜索课时名称'}),listHost=el('div',{class:'course-list'}),count=p('','form-note');count.setAttribute('role','status');
    const group=d=>attentionStatuses.includes(d.state)?'待处理':['queued','running'].includes(d.state)?'制作中':d.label??courseStatus[d.state]??'待预演确认';
    const paint=()=>{const selected=entries.filter(d=>(!filter.value||filter.value==='全部'||group(d)===filter.value)&&`${d.title} ${d.sourceTitle??''}`.toLowerCase().includes((search.value??'').trim().toLowerCase()));count.textContent=`显示 ${selected.length} / ${entries.length} 个课时`;listHost.replaceChildren(...selected.map(d=>el('article',{class:'course-row',id:`lesson-${d.id}`},el('div',{},el('h3',{},d.title),p([d.packageUnit,d.sourceTitle&&d.sourceTitle!==d.title?`材料：${d.sourceTitle}`:null,d.revision?`工作稿修订 ${d.revision}`:null,dateText(d.updatedAt)].filter(Boolean).join(' · '),'form-note')),el('span',{class:`status-chip${attentionStatuses.includes(d.state)?' needs-attention':''}`},d.label??courseStatus[d.state]??'已保存'),el('a',{class:'button-link secondary',href:d.href},d.action??courseAction(d.state)))));if(!selected.length)listHost.append(p(entries.length?'没有符合条件的课程，请调整筛选。':'还没有开始制作的课程。上传材料后，系统会先提供课程建议。'));};
    search.addEventListener('input',paint);filter.addEventListener('change',paint);drafts.append(el('div',{class:'list-tools'},search,filter),count,listHost);paint();main.append(drafts);
    if(list.writable)main.append(el('a',{class:'button-link',href:`${workspacePage().area}?view=materials&intent=create-course`},'从材料新建课程'));
  }
  function helpView(main,query){
    main.classList.add('authoring-support-page');
    const back=new URLSearchParams(query);back.delete('help');document.title='课程制作帮助 · 开口小伙伴';
    main.append(el('a',{href:`${workspacePage().area}?${back}`},'← 返回刚才的页面'),heading('使用帮助','课程制作帮助','按课程管理设置，按课时准备内容与预演，再交接审核和发布。'),p('如果从制作页打开，关闭本页即可回到原来的编辑内容。','form-note'),el('a',{href:`/account?view=help&returnTo=${encodeURIComponent(workspacePage().area+'?'+back)}`},'全部帮助：开始使用、制作、教学与常见问题'),
      section('课程和课时分别管理什么',p('课程页集中查看关联材料、规划分析、统一配图设置和各课时制作明细。每个课时分别编辑正文、确认配图与人物声音、完成角色预演。'),p('材料分析预算与课时制作预算分别记录；不是一份可在所有课时之间共享的课程总额度。','form-note')),
      section('课时制作的四步',el('ol',{},...['课程内容：逐个教学活动核对，也可以切换查看整课。需要调整时，选择修改范围后生成候选，确认采用才生效。','配图与声音：确认采用图片或明确暂不配图；声音默认沿用已保存设置。调整声音会创建新修订，需要重新预演。','正式预演：每个开放角色分别完成学生流程，验证语音与帮助。先试对话和旧修订记录不能替代当前修订的正式预演。','审核与发布：预演齐备后提交。审核通过后仍需有发布权限的人员单独确认发布。'].map(text=>el('li',{},text)))),
      section('表达要点如何生成',p('新制情境课时会逐项分析学生要表达的意思。核对要点时，请展开台词下的“这个角色的目标与帮助”，确认说法自然、提示恰当，没有增加原目标以外的要求。'),p('旧课时可用“一键完善表达要点”生成候选。已有配置保持不变。部分寒暄或开放回答会保留原判断，可展开查看原因。确认采用后，还需预演、审核和发布。')),
      section('检查、记录和修改',p('检查详情展示机器检查及尚未运行的样例，仍需要人工判断。实际预演和审核记录在课时底部“版本与操作记录”中查看。'),p('审核中的课时只读；已上线版本保持原内容，修改工作稿后需重新预演、审核和发布。')),courseContent.platformNote());
  }
  async function courseProductionView(main,id){
    main.classList.add('authoring-support-page');
    const [list,plans]=await Promise.all([api(base()),api(base().replace(/authoring$/u,'authoring-batches'))]);
    const course=curriculumSummaries(plans.groups??[],list.courses??[]).find(c=>c.id===id);if(!course)throw Error('课程不存在或当前身份无权查看。');
    document.title=`课程制作信息 · ${course.title}`;
    const returnTo=safeAuthoringReturn(new URLSearchParams(workspacePage().query).get('returnTo'),workspacePage().area);
    if(returnTo)main.append(el('a',{href:returnTo,class:'button-link secondary'},'← 返回刚才的课时'));
    main.append(el('a',{href:route(`&curriculum=${encodeURIComponent(id)}`)},'← 返回课时目录'),heading('课程管理','课程制作信息',course.title),
      section('课程范围',p(course.summary),p('这里集中查看整门课程的制作安排；课时预算、协作范围与当前修订仍分别管理。','form-note')));
    if(course.plan?.id){
      const plan=await api(`${base().replace(/authoring$/u,'authoring-batches')}/plans/${course.plan.id}`);
      main.append(section('关联材料与课程设置',p(plan.source.bookTitle??course.title),p(`材料修订 ${plan.source.revision}`,'form-note'),el('a',{href:`${workspacePage().area}?view=materials&material=${plan.source.materialId}`},'查看关联材料'),
        plan.artSettings?p(`手动生成图片 · ${plan.artSettings.style}`):null,
        el('a',{class:'button-link secondary',href:route(`&batchPlan=${plan.id}&settings=images`)},'查看课程设置')));
      const budget=budgetPanel(plan.budget,{url:`${base().replace(/authoring$/u,'authoring-batches')}/plans/${plan.id}/budget`,canManage:plan.canManageBudget&&plan.writable,title:'材料分析预算'});if(budget)main.append(section('课程规划与分析',p('这份预算用于材料分析与课时划分，不包含各课时内容生成和修改的额度。','form-note'),budget));
      if(plan.productionHistory?.length)main.append(section('制作批次',...plan.productionHistory.map(b=>el('article',{class:'course-row'},p(`制作批次 · ${dateText(b.createdAt)}${b.total!=null?` · ${b.total} 个课时`:''}`),el('a',{href:route(`&batch=${b.id}`)},'查看批次进度')))));
    }else{
      const materialId=course.lessons.find(c=>c.materialId)?.materialId;
      main.append(section('关联材料',p('当前可查看的课程记录中没有独立的材料分析预算。各课时的生成、修改用量见下方明细。','form-note'),materialId?el('a',{href:`${workspacePage().area}?view=materials&material=${materialId}`},'查看关联材料'):null));
    }
    const lessons=section('课时制作明细',p('生成和修改预算、协作教师均按课时记录。只显示当前身份有权查看的课时。','form-note'));
    for(const lesson of course.lessons){const target=lesson.draftId?`&draft=${lesson.draftId}`:`&job=${lesson.jobId??lesson.id}`;lessons.append(el('article',{class:'course-row'},el('div',{},el('h3',{},lesson.title),p(lesson.label,'form-note')),el('a',{class:'button-link secondary',href:route(`${target}&details=production`)},'查看制作明细')));}
    if(!course.lessons.length)lessons.append(p('还没有可查看的课时制作明细。'));main.append(lessons);
  }
  async function curriculumIndex(main){
    const [list,plans]=await Promise.all([api(base()),api(base().replace(/authoring$/u,'authoring-batches'))]);
    const entries=curriculumSummaries(plans.groups,list.courses);
    if(!entries.length&&!list.courses.length){main.append(heading('课程制作','还没有课程','从材料新建课程，填写课程名称和教学要求后开始分析。'),list.writable?el('a',{class:'button-link',href:`${workspacePage().area}?view=materials&intent=create-course`},'新建课程'):p('当前仅可查看，请联系课程负责人。','step-note'));if(list.writable)main.append(importPanel(ui,base(),route));return;}
    const active=section('最近处理的课时'),search=el('input',{type:'search','aria-label':'搜索制作中的课时',placeholder:'搜索课时、教材或单元'}),host=el('div',{class:'course-list'});
    const paint=()=>{const rows=list.courses.filter(c=>`${c.title} ${c.sourceTitle??''}`.toLowerCase().includes(search.value.trim().toLowerCase()));host.replaceChildren(...rows.map(c=>el('article',{class:'course-row',id:`lesson-${c.id}`},el('div',{},el('h3',{},c.title),p(c.sourceTitle??'','form-note')),el('span',{class:'status-chip'},c.label??courseStatus[c.state]??'已保存'),el('a',{class:'button-link',href:route(`&course=${c.id}`)},c.action??'进入工作台'))));if(!rows.length)host.append(p('暂无匹配课时，可以从材料新建课程。'));};search.addEventListener('input',paint);paint();active.append(search,host);
    const header=heading(null,'课程制作','按课程管理课时与配图，或从最近处理的课时继续。');
    if(list.writable)header.append(el('a',{class:'button-link home-primary',href:`${workspacePage().area}?view=materials&intent=create-course`},'新建课程'));
    main.append(header);
    if(list.writable)main.append(importPanel(ui,base(),route));
    const groupSearch=el('input',{type:'search','aria-label':'搜索课程',placeholder:'搜索课程名称'}),count=p('','form-note'),groupHost=el('div',{class:'course-list'});count.setAttribute('role','status');
    const paintGroups=()=>{
      const selected=entries.filter(c=>c.title.toLowerCase().includes((groupSearch.value??'').trim().toLowerCase()));
      count.textContent=`显示 ${selected.length} / ${entries.length} 门课程`;
      groupHost.replaceChildren(...selected.map(c=>el('article',{class:'course-row'},el('div',{},el('h3',{},el('a',{href:route(`&curriculum=${c.id}`)},c.title)),p(c.summary,'form-note')),el('span',{class:'status-chip'},c.status),el('div',{class:'actions curriculum-row-actions'},el('a',{class:'button-link secondary',href:route(`&curriculum=${c.id}`)},'查看课时'),el('a',{class:'button-link secondary',href:route(`&curriculum=${c.id}&section=production`)},'课程制作信息'),c.plan?.id?curriculumSettings.launcher({endpoint:`${base().replace(/authoring$/u,'authoring-batches')}/plans/${c.plan.id}`,label:'配图设置',courseTitle:c.title}):null))));
      if(!selected.length)groupHost.append(p(entries.length?'没有找到匹配的课程。':'还没有课程。从材料新建课程后，会在这里集中展示。'));
    };
    groupSearch.addEventListener('input',paintGroups);paintGroups();
    const courses=section('整门课程',groupSearch,count,groupHost);
    courses.classList.add('course-directory');
    active.classList.add('course-directory');
    main.append(courses,active);
  }
  async function jobView(main,id,observedJob) {
    const mark=viewGeneration,j=observedJob??await api(`${base()}/${id}`);if(mark!==viewGeneration)return;if(j.requirements?.reviewOnly&&j.status==='adopted')return draftView(main,j.draftId);if(j.operation==='create'&&j.draftId&&['reviewable','needs_revision'].includes(j.status))return draftView(main,j.draftId);const batchId=new URLSearchParams(workspacePage().query).get('batch')??j.batchId;
    main.append(el('a',{href:currentCourse?.overviewHref??(batchId?`${workspacePage().area}?view=authoring&batch=${batchId}`:route())},currentCourse?.overviewHref?'← 返回课程课时':batchId?'← 返回本批课程':'← 返回课程管理'),heading('课时制作',j.title,j.sourceTitle&&j.sourceTitle!==j.title?`材料：${j.sourceTitle}`:'查看当前阶段并继续完成这节课。'),courseSteps(el,j.status));
    const info=recoverySummary(j),status=p(`${jobStatus(j)} · ${phaseLabel(j)}`,`status-chip${attentionStatuses.includes(j.status)?' needs-attention':''}`);status.setAttribute('role','status');
    const actionHost=section(attentionStatuses.includes(j.status)?info.title:'当前进度',status,attentionStatuses.includes(j.status)?p(info.detail):null);actionHost.classList.add('course-next-step');if(attentionStatuses.includes(j.status))actionHost.classList.add('needs-attention');if(info.saved)actionHost.append(p(info.saved));if(info.nextStep)actionHost.append(p(`下一步：${info.nextStep}`));if(info.notice)actionHost.append(p(info.notice,'muted'));main.append(actionHost);
    const progressView=createAuthoringProgress({el,p},j);
    const revisionView=j.operation==='revise'?createRevisionView({el,p,button},j,{activityCard,practiceDetails:courseContent.practiceDetails}):null;
    const filling=j.requirements?.practiceMode==='fill';
    const reviewPoints=filling&&j.candidate&&j.status==='reviewable';
    if(revisionView&&j.candidate&&(filling||j.practiceSummary)){
      const overview=courseContent.practiceOverview(j.candidate,j.practiceSummary);
      if(overview){
        revisionView.root.querySelector('.revision-result-header').after(overview.root);
        if(reviewPoints&&revisionView.total>3){
          actionHost.setAttribute('tabindex','-1');
          overview.root.querySelector('.practice-overview-line').append(button('前往确认区',()=>{
            actionHost.scrollIntoView({block:'start'});
            actionHost.focus({preventScroll:true});
          },'quiet-button'));
        }
      }
    }
    const active=['queued','running'].includes(j.status);
    if(active)actionHost.classList.add('job-in-flight');
    const budgetReady=!j.budget||(j.budget.charged??j.budget.used)<j.budget.limit;
    const writable=j.writable!==false,resumable=['needs_input','waiting_service','interrupted','failed','unknown'].includes(j.status),canUseCurrent=writable&&budgetReady&&j.models?.currentAvailable&&j.models.changed;
    if(!writable)actionHost.append(p('机构服务暂不可用，制作记录仍可查看；服务恢复后可继续。','step-note'));
    if(resumable&&j.models){
      if(!j.models.enabled)actionHost.append(p(`课程制作尚未开放。${authoringGuidance(area(),current()).modelSetup}`,'step-note'));
      if(j.models.missing.length)actionHost.append(p(`尚未测试并启用：${j.models.missing.map(x=>purposeNames[x]).join('、')}。仅保存模型配置还不能使用。`,'step-note'));
      if(!j.models.currentAvailable&&area()==='platform')actionHost.append(el('a',{href:'/admin?view=models'},'检查课程制作设置与模型服务'));
      if(canUseCurrent&&j.status!=='needs_input')actionHost.append(p('模型设置已更新。切换只影响后续步骤，已完成内容及累计 token 用量保留。','form-note'),button('使用当前模型继续',async()=>{
        if((j.retryMayInvoke||['failed','unknown'].includes(j.status))&&!await confirmAction('使用当前模型继续当前阶段？','将继续当前未完成步骤，已完成内容保留。重新调用可能消耗模型额度。','使用当前模型继续'))return;
        await api(`${base()}/${id}/resume`,{method:'POST',body:{useCurrentModels:true,retryConfirmed:j.retryMayInvoke||['failed','unknown'].includes(j.status)}});await render();
      },'secondary'));
    }
    if(!budgetReady)actionHost.append(p(`本课时制作预算已用完（含预留）。${budgetRecoveryMessage({canManage:j.canManageBudget,running:j.budget?.running})}`,'form-note'),el('a',{class:'button-link secondary',href:route(`&job=${id}&details=production`)},'查看课时预算与制作明细'));
    if(j.status==='waiting_service'&&budgetReady){if(courseWaitingState(j)?.ready){if(j.reason)actionHost.append(disclosure('上次暂停原因',p(j.reason)));}else actionHost.append(p(authoringGuidance(area(),current()).blocked,'form-note'));}
    if(['queued','running'].includes(j.status)){
      actionHost.append(button('停止制作',async()=>{if(!await confirmAction('停止这次制作？','已完成阶段保留，已发出的制作请求可能仍在处理中。','停止制作'))return;await api(`${base()}/${id}/cancel`,{method:'POST',body:{}});await render();},'secondary'));
      let checking=false;
      poll=setInterval(async()=>{
        if(checking||mark!==viewGeneration)return;
        checking=true;
        try{
          const next=await api(`${base()}/${id}`);
          if(mark!==viewGeneration)return;
          const label=`${jobStatus(next)} · ${phaseLabel(next)}`;
          if(status.textContent!==label)status.textContent=label;
          progressView.update(next);
          if(!['queued','running'].includes(next.status)){
            clearInterval(poll);poll=null;
            main.replaceChildren();await jobView(main,id,next);
          }
        }catch(error){
          if(mark===viewGeneration){
            if(poll)progressView.disconnected();
            else main.append(section('进度已更新，详情暂时未能载入',p('请重新读取已保存的结果，无需重新生成。'),button('重新加载详情',()=>render(),'secondary')));
          }
        }finally{checking=false;}
      },2500);
    }

    if(j.status==='needs_input')actionHost.append(section('待补充信息',el('ul',{},...j.understanding.questions.map(q=>el('li',{},q))),writable?form('保存补充并继续',[words('你的补充','answers',3000),...(canUseCurrent?[check('使用当前启用的模型继续，保留已完成内容与用量','currentModels')]:[])],async data=>{await api(`${base()}/${id}/resume`,{method:'POST',body:{answers:data.answers,useCurrentModels:data.currentModels==='on'}});await render();}):null));
    const canResumeSaved=writable&&budgetReady&&(j.models?.savedAvailable||!j.understanding&&j.models?.currentAvailable&&!j.models.changed);
    if(canResumeSaved&&['waiting_service','interrupted'].includes(j.status))actionHost.append(button(j.models?.changed?'按原模型继续':'继续制作',async()=>{if(j.retryMayInvoke&&!await confirmAction('再次运行当前阶段？',`之前的请求已经发出，继续可能新增制作调用。${authoringGuidance(area(),current()).retry}`,'继续'))return;await api(`${base()}/${id}/resume`,{method:'POST',body:{retryConfirmed:j.retryMayInvoke}});await render();},'secondary'));
    if(canResumeSaved&&['failed','unknown'].includes(j.status))actionHost.append(button(info.action,async()=>{if(!await confirmAction('再次运行当前阶段？',j.status==='unknown'?'系统会先检查已保存结果；可恢复时直接沿用，否则重新执行当前步骤，可能消耗模型额度。':'重新执行当前未完成步骤会消耗 token，已保存的阶段不会重做。','再次运行'))return;await api(`${base()}/${id}/resume`,{method:'POST',body:{retryConfirmed:true}});await render();}));
    if(j.operation==='revise'&&j.draftId){
      const adopted=j.status==='adopted';
      actionHost.append(p(adopted?'这次修改已采用，下方对照以采用前的工作稿为准。':'原工作稿仍保留，只有确认采用修改后才会更新。','form-note'),el('a',{class:'button-link secondary',href:route(`&draft=${j.draftId}${adopted?'&changes='+id:''}`)},adopted?'查看更新后的工作稿':'返回原工作稿'));
    }
      if(j.status==='failed'&&j.stage==='generate'){
        const revising=j.operation==='revise';
        if(j.requirements?.feedback)actionHost.append(disclosure('上次提交的修改意见',p(j.requirements.feedback)));
        if(canResumeSaved||canUseCurrent){
          const content=form('提交意见并继续',[
            words(revising?'修改意见（可直接修改上次内容）':'补充或调整课程要求','feedback',2000,j.requirements?.feedback??''),
            ...(canUseCurrent?[field('继续使用的模型','modelSource',{choices:[...(canResumeSaved?[['saved','原模型']]:[]),['current','当前启用的模型']]})]:[]),
            p(revising?'继续沿用本次修改范围、已保存的材料理解和失败依据；生成后仍需复核，再由你确认采用。':'沿用本次选用材料、已保存的材料理解和失败依据继续生成。完成复核后，再预演和审核。','form-note')
          ],async data=>{
            if(!await confirmAction(revising?'按调整后的意见继续修改？':'按补充要求继续生成课程？',revising?'会使用本课制作额度修正当前失败内容，原工作稿保留。':'会使用本课制作额度继续生成，已完成的材料理解和制作要求保留。','提交意见并继续'))return;
            await api(`${base()}/${id}/resume`,{method:'POST',body:{feedback:data.feedback,retryConfirmed:true,...(data.modelSource==='current'?{useCurrentModels:true}:{})}});await render();
          });
          actionHost.append(actionPanel({label:revising?'调整修改意见':'补充要求并继续',title:revising?'调整修改意见并继续':'补充课程要求并继续',description:revising?'上次修改尚未完成。可以直接修改已保存的意见，再让系统继续处理。':'本次生成尚未完成。补充教学要求后，系统会沿用已有分析继续修正。',content,primary:true}));
        }
      }
    const jobBudget=budgetPanel(j.budget,{url:`${base()}/${id}/budget`,canManage:j.canManageBudget,title:'课时制作预算'});if(jobBudget)main.append(jobBudget);
    if(j.understanding)main.append(disclosure('已保存的材料理解',p(j.understanding.summary),...j.understanding.assumptions.map(a=>p(`教学假设：${a}`)),disclosure('查看事实与页来源',...j.understanding.facts.map(f=>p(`${f.text} · ${/^page-\d+$/u.test(f.sourceId)?'第 '+f.sourceId.slice(5)+' 页':'所选材料'} · ${{explicit:'材料明确信息',qualified:'待核对信息',simulation:'教学模拟'}[f.certainty]}`)))));
    if(j.review)main.append(disclosure('自动检查记录（可选查看）',reviewPanel(j.review)));
    if(j.draftId&&j.operation==='create')actionHost.append(el('a',{class:'button-link',href:route(`&draft=${j.draftId}${j.status==='needs_revision'&&writable?'&handoff=review':''}`)},j.status==='needs_revision'?(writable?'处理意见并修改':'查看课程与复核意见'):'预演并确认课程'));
    if(j.operation==='revise'&&j.status==='needs_revision'){
      const content=el('div',{},p('以下意见针对本页最新修改方案，可能包含误判。请说明希望保留、修改或排除的内容；系统将沿用这个方案继续修改，不从旧工作稿重做。'),j.review?reviewPanel(j.review):null);
      const savedScope=filling?p('本次仅完善表达要点。可在意见中说明需要核对的具体目标。','form-note'):field('修改范围','targetActivity',{choices:revisionScopes(j.candidate,j)});
      if(!filling)savedScope.querySelector('select').value=revisionScopeValue(j.targetActivity,j.targetStage);
      if(canResumeSaved)content.append(form('生成修改候选',[savedScope,...reviewHandlingFields(),p('提交后按所选方式核实或修改，使用本课制作额度，当前工作稿保持不变。','form-note')],async data=>{
        const feedback=reviewHandlingFeedback(data);
        if(!await confirmAction('提交这些处理意见？','系统将按所选方式核实或修改当前方案，使用本课制作额度。原工作稿保留，不会直接发布。','提交意见并继续'))return;
        await api(`${base()}/${id}/resume`,{method:'POST',body:{feedback,...(!filling&&revisionScopeRequest(data.targetActivity)),retryConfirmed:true}});await render();
      }));
      content.append(disclosure('对照当前方案',...(j.candidate?.activities??[]).map(activityCard)));
      actionHost.append(actionPanel({label:'处理意见并修改',title:'处理意见并修改',description:'先核对最新内容，再告诉系统如何修改。无需逐条裁决全部机器意见。',content,primary:true}));
    }
    if(j.operation==='revise'&&j.candidate){
      if(writable&&j.status==='reviewable'){const adoptButton=button('确认采用这次修改',async()=>{if(!await confirmAction('采用修改候选？',filling?'采用后生成新修订，须重新预演和审核。现有正式版及学生记录保持不变。':'将形成新修订，原稿保留。已有人工审核失效，需要重新预演和审阅。','采用修改'))return;const result=await api(`${base()}/${id}/adopt`,{method:'POST',body:{revision:j.baseRevision}});navigateWorkspace(route((currentCourse?`&course=${currentCourse.id}`:`&draft=${result.draftId}`)+`&changes=${id}`));});adoptButton.disabled=revisionView.known&&revisionView.total===0;actionHost.append(adoptButton);}
    }
    const unchanged=j.status==='reviewable'&&revisionView?.known&&!revisionView.total;
    if(writable&&(unchanged||filling&&['reviewable','needs_revision','needs_input','failed','unknown','interrupted','waiting_service'].includes(j.status))){
      actionHost.append(button(unchanged?'结束本次修改，返回原稿':'放弃这次完善',async()=>{
        if(!unchanged&&!await confirmAction('放弃这次完善？','将结束这次修改，候选不会写入工作稿。原有课程和学习记录保持不变。已发出的制作请求仍可能计费。','确认放弃'))return;
        await api(`${base()}/${id}/cancel`,{method:'POST',body:{}});
        navigateWorkspace(route(currentCourse?`&course=${currentCourse.id}`:`&draft=${j.draftId}`));
      },'secondary'));
    }
    const jobChildren=[...main.children],cards=revisionView?[revisionView.root]:(j.candidate?.activities??[]).map(activityCard);
    const context=cards.length?cards:[progressView.root];
    if(revisionView&&!j.candidate)revisionView.root.append(progressView.root);
    else if(reviewPoints){
      actionHost.append(disclosure('查看制作进度',progressView.root));
      revisionView.root.append(actionHost);
    }
    else if(cards.length)actionHost.append(progressView.root);
    studio.mount(main,{key:id,title:j.title,subtitle:[jobStatus(j)??'制作中',revisionView?.scope.label].filter(Boolean).join(' · '),context:{curriculumId:j.curriculumId},activities:revisionView?[]:j.candidate?.activities??[],cards:context,revisionIndex:revisionView?.index(),assistant:reviewPoints?[]:[actionHost],information:jobBudget?[jobBudget]:[],records:jobChildren.filter(n=>n!==actionHost&&n!==jobBudget&&!n.matches('a,.page-heading,.course-steps')),backHref:currentCourse?.overviewHref??(j.curriculumId?route(`&curriculum=${j.curriculumId}`):route()),sourceURL:j.draftId?`${base().replace(/authoring$/u,'content')}/drafts/${j.draftId}`:j.selectionId?`${materialBase()}/selections/${j.selectionId}`:null});
  }
  function reviewPanel(review,approval){
    const reviewed=['approved','published'].includes(approval);
    const display=reviewPresentation(review),evidence=display.confirmed,uncertain=display.unverified,suggestions=display.suggestions;
    const card=x=>el('article',{class:'member'},el('h3',{},x.problem??x.issue),x.quote?p(`课程原文：${x.quote}`):null,x.impact?p(`影响：${x.impact}`):null,x.suggestion?p(`修改建议：${x.suggestion}`):null,x.reason?p(x.reason,'form-note'):null);
    return section(reviewed?'生成时的课程检查':'课程检查',p(review.ready?'必要检查已通过，仍需人工预演确认。':uncertain.length?'部分意见尚未核实，请结合课程判断。':'有教学问题需要处理。','step-note'),
      evidence.length?disclosure(`需要修订 · ${evidence.length} 项`,...evidence.map(card)):null,
      uncertain.length?disclosure(`需要人工判断 · ${uncertain.length} 项`,...uncertain.map(card)):null,
      suggestions.length?disclosure(`可选建议 · ${suggestions.length} 项（不阻塞确认）`,...suggestions.map(card)):null,
      display.issues.length?disclosure('查看教学意见',...display.issues.map(x=>p(x))):null);
  }
  function activityCard(a){return courseContent.activity(a);}
  function practicePanel(d,id,canFill){
    const panel=courseContent.practiceOverview(d.proposal,d.practiceSummary);
    if(!panel)return null;
    if(!canFill||!panel.remaining||d.budget?.remaining<=0)return panel.root;
    const bind=requestBody();
    const fill=button('一键完善表达要点',async()=>{
      if(!await confirmAction('完善本课时的表达要点？',`将使用本课制作额度，检查 ${panel.remaining} 个未配置的目标，为适合的目标生成表达要点、参考说法和提示。已有要点、台词和教学要求保留。只生成待确认的候选，不会自动采用或发布。`,'生成要点候选'))return;
      const job=await api(base(),{method:'POST',body:bind({selectionId:d.selectionId,draftId:id,revision:d.revision,practiceMode:'fill'})});
      navigateWorkspace(route(`&job=${job.id}`));
    },'secondary');
    panel.root.querySelector('.practice-overview-line').append(fill);
    return panel.root;
  }
  async function draftView(main,id){
    const d=await api(`${base()}/drafts/${id}`);let revisionCandidate=null,revisionAvailable=true;
    let previewOverview,publicationTask;
    const tasks=[],addTask=node=>{tasks.push(node);main.append(node);return node;};
    const context=d.context??currentCourse??{},batchId=new URLSearchParams(workspacePage().query).get('batch')??d.batchId;
    const directoryFilter=new URLSearchParams(workspacePage().query).get('lessonStatus');
    const directoryState=['todo','working','new','published','all'].includes(directoryFilter)?`&overview=lessons&lessonStatus=${directoryFilter}`:'';
    const backHref=context.curriculumId?route(`&curriculum=${context.curriculumId}${directoryState}${context.courseId||currentCourse?.id?`#lesson-${context.courseId??currentCourse.id}`:''}`):currentCourse?.overviewHref??(batchId?route(`&batch=${batchId}`):route());
    main.append(el('a',{href:backHref},'← 返回课程'),heading('课时工作稿',d.proposal.title,'查看当前任务并继续制作。'),courseSteps(el,d.review.ready?d.approval:'needs_revision'));
    if((d.editable??d.writable)||d.approval==='published'&&d.revisionTask){
        const latest=Object.hasOwn(d,'revisionTask')?d.revisionTask:((await api(base())).jobs??[]).find(j=>j.operation==='revise'&&j.draftId===id&&(j.baseRevision===undefined||j.baseRevision===d.revision)&&!['adopted','canceled'].includes(j.status));
        const candidate=latest?await api(`${base()}/${latest.id}`):null;revisionCandidate=candidate;
        revisionAvailable=!candidate||candidate.status==='needs_revision'&&candidate.requirements?.practiceMode!=='fill';
        if(!revisionAvailable){
          addTask(section(candidate.status==='reviewable'?'最新方案待人工确认':candidate.status==='needs_revision'?'要点候选需要核对':'最新方案正在处理',p(candidate.status==='reviewable'?'最新修改方案已通过机器复核，但尚未采用。下方仍是原工作稿，请先查看最新方案，确认满意后采用。':'请先打开最新方案查看进度，避免重复修改旧工作稿。'),el('a',{class:'button-link',href:route('&job='+candidate.id)},candidate.status==='reviewable'?'查看最新方案并人工确认':'打开最新修改方案')));
          main.querySelector('.course-steps')?.replaceWith(courseSteps(el,candidate.status));
        }else if(d.importPending&&!candidate){
          const bind=requestBody();
          addTask(section('导入原稿待复核',p('课稿和配图已保存。复核只检查当前内容，不会自动改写台词。'),
            button('机器复核原稿',async()=>{
              if(!await confirmAction('复核导入的原稿？','将使用本课制作额度，向当前复核模型发送课稿和选用的教材内容。','开始复核'))return;
              const job=await api(base(),{method:'POST',body:bind({selectionId:d.selectionId,draftId:id,revision:d.revision,reviewOnly:true})});
              navigateWorkspace(route('&job='+job.id));
            },'primary')));
        }else if(!d.review.ready||candidate?.status==='needs_revision'){
        const review=candidate?.review??d.review,issues=reviewPresentation(review).issues;
        addTask(section('需要人工核对',p(candidate?'以下疑点针对最新修改方案；原工作稿保持不变。请在下方统一处理意见并修改。':'课程已保存。以下是机器提出的疑点，尚不代表全部成立。请在下方选择处理方式并提交。'),
          el('ol',{},...issues.map(issue=>el('li',{},issue))),issues.length?null:p('没有具体问题记录，请对照课程填写修改要求。'),
          candidate?el('a',{class:'button-link secondary',href:route(`&job=${candidate.id}`)},'查看最新修改方案'):null));
        }
      else if(d.approval==='approved')publicationTask=addTask(section('待发布',p('当前修订已审核通过，尚未上线。'),button('查看发布条件',()=>d.openReview?.(),'secondary')));
      else if(d.approval!=='returned')addTask(previewOverview=previewNextStep(main,id,d));
    }
    if(d.approval==='pending')addTask(section('等待审核',p(`工作稿修订 ${d.revision} 已提交，当前只读。等待有审核权限的人员核对内容与预演记录。`),button('查看审核进度',()=>d.openReview?.(),'secondary')));
    if(d.approval==='published')addTask(el('section',{class:'studio-publication-status','aria-label':'发布状态'},p(`修订 ${d.revision} 已发布`,'publication-label'),button('查看发布记录',()=>d.openReview?.(),'quiet-button'),p(revisionCandidate?'请先处理最新修改方案。新版审核发布后才替换正式版。':'需要更新时，可从标题区“编辑工作稿”开始。新版审核发布后才替换正式版。','form-note publication-explanation')));
    if(d.writable===false)addTask(section('当前仅可查看',p('机构服务或编辑权限暂不可用，已有内容和记录保留。请联系课程负责人处理。')));
    const workflow=d.workflow??courseWorkflow({...d,revisionStatus:revisionCandidate?.status,baseRevision:revisionCandidate?.baseRevision??(revisionCandidate?d.revision:undefined)});
    const overview=section('课程内容',p(d.proposal.description),p(`修订 ${d.revision} · ${workflow.label}`,'step-note'),el('ul',{},...d.proposal.objectives.map(x=>el('li',{},x))),p(d.proposal.learnerNotes),...d.proposal.assumptions.map(x=>p(`教学假设：${x}`)));main.append(overview);
    const voiceSettings=speechViews.draft(main,{base:base().replace(/authoring$/u,'speech'),draftId:id,voiceChange:d.voiceChange,compact:true});
    const checks=[d.importPending?p('原稿待本地复核。'):reviewPanel(d.review,d.approval)];
    if(d.exampleReview)checks.push(courseContent.exampleReview(d.exampleReview));
    const budget=budgetPanel(d.budget,{url:`${base()}/${d.budgetJobId}/budget`,canManage:d.canManageBudget&&d.writable,title:'课时制作预算'});

    if(d.returnFeedback||d.approval==='returned')addTask(section('审核退回意见',p(d.returnFeedback?.note??'本修订已退回，请核对审核记录中的意见。'),p((d.editable??d.writable)?'修改表单已带入本次意见。可以补充要求，再生成修改候选；采用后须重新预演并提交审核。':'退回意见已保留；当前工作稿只读。','form-note'),
      (d.editable??d.writable)?button('去修改课程',()=>{main.querySelector('#authoring-revision-panel>button')?.click();}):null));
    const publicationPanels=publication?await publication.authoringControls(d,{workspace:true}):null;
    const canFill=d.writable&&publicationPanels?.canEdit!==false&&!revisionCandidate&&d.approval!=='pending'&&((d.editable??d.writable)||d.approval==='published');
    const practice=practicePanel(d,id,canFill);
    if(practice)addTask(practice);
    if(publicationPanels?.publicationTask){if(publicationTask)publicationTask.replaceChildren(...publicationPanels.publicationTask.children);else addTask(publicationPanels.publicationTask);}
    const online=publicationPanels?.publications?.find(p=>p.state==='active');
    const reviewControls=publicationPanels?.controls??publicationPanels;
    if(reviewControls)main.append(reviewControls);
    if(d.lastModification?.groups.length){
      const updated=section('本课时已更新',p(`已采用到修订 ${d.revision} · ${d.lastModification.scope.label}`),
        el('ul',{},...d.lastModification.groups.map(g=>el('li',{},`${g.title} · ${g.count} 项变化`))),
        el('a',{class:'button-link secondary',href:route(`&job=${d.lastModification.jobId}`)},'查看本次改动'));
      updated.classList.add('studio-last-update');addTask(updated);
    }
    const studioCards=[];for(const a of d.proposal.activities){const card=activityCard(a);studioCards.push(card);
      for(const group of d.lastModification?.groups??[])if(group.activityId===a.id&&group.stageId){
        const stage=[...card.querySelectorAll('.scene-stage')].find(node=>node.getAttribute('data-teaching-activity')===group.stageId);
        if(stage){stage.classList.add('is-recently-updated');stage.querySelector('h4')?.after(el('a',{class:'revision-updated-marker',href:route(`&job=${d.lastModification.jobId}`)},`本次已更新 · ${group.count} 项变化 · 查看改动`));}
      }
      if(d.writable)card.append(button('预演本课情境',()=>openPreview(main,id,d,a),'secondary'));main.append(card);}
    const platformHelp=courseContent.platformNote();
    const bindRequest=requestBody();
    if((d.editable??d.writable)&&revisionAvailable){
      const proposal=revisionCandidate?.candidate??d.proposal,budget=revisionCandidate?.budget??d.budget;
      const canSubmit=()=>!((budget?.charged??budget?.used)>=budget?.limit)&&revisionCandidate?.models?.savedAvailable!==false;
      const scopeChoices=revisionScopes(proposal,revisionCandidate??{});
      const scope=field('修改范围','targetActivity',{choices:scopeChoices});
      scope.querySelector('select').value=revisionScopeValue(revisionCandidate?.targetActivity,revisionCandidate?.targetStage);
      const hasReview=revisionCandidate?.status==='needs_revision'||!d.review.ready&&!d.importPending,feedback=d.returnFeedback?`请根据以下审核退回意见修改本课：\n${d.returnFeedback.note}`:'';
      const revisionForm=form('生成修改候选',[
        revisionCandidate?p('将沿用最新修改方案继续处理，保留原工作稿。','form-note'):null,
        scope,p('本课时包含全部教学活动，不包含课程中的其他课时。只改某个活动的情境、对话或目标时，选择对应活动。修改人物或整课设置时，选择本课时全部内容。','form-note revision-scope-note'),...(hasReview?reviewHandlingFields({selected:feedback?'custom':undefined,feedback}):[words('希望怎样调整？','feedback',2000,feedback)]),
        p('只在所选范围内核实或修改；其他活动保持当前方案。生成后需要你确认采用，不会直接发布。','form-note'),
        revisionCandidate?.models?.savedAvailable===false?p('原模型不可用，请打开最新修改方案选择可用模型后继续。','form-note'):canSubmit()?p('提交会使用本课制作额度。','form-note'):p('请先调整课程预算，再提交修改。','form-note')
      ],async data=>{
        const feedback=hasReview?reviewHandlingFeedback(data):data.feedback;
        const scopeName=scopeChoices.find(([value])=>value===(data.targetActivity??''))?.[1]??'所选范围';
        if(!await confirmAction('按这些要求处理课程？',`本次修改范围为「${scopeName}」。提交将使用本课制作额度，原工作稿保留，结果需要确认采用。`,'生成修改候选'))return;
        if(revisionCandidate){await api(`${base()}/${revisionCandidate.id}/resume`,{method:'POST',body:{feedback,...revisionScopeRequest(data.targetActivity),retryConfirmed:true}});navigateWorkspace(route(`&job=${revisionCandidate.id}`));}
        else{const j=await api(base(),{method:'POST',body:bindRequest({selectionId:d.selectionId,draftId:id,revision:d.revision,...revisionScopeRequest(data.targetActivity),feedback})});navigateWorkspace(route(currentCourse?`&course=${currentCourse.id}`:`&job=${j.id}`));}
      },{canSubmit});
      revisionForm.id='authoring-revision-form';
      const panel=actionPanel({label:'处理意见并修改',title:'处理意见并修改',description:'核对机器疑点，选择处理方式、修改范围并补充要求。',content:revisionForm});panel.id='authoring-revision-panel';main.append(section('修改课程',panel));
    }
    checks.push(disclosure('生成的预演样例（尚未运行）',...d.proposal.samples.map(s=>el('article',{class:'member'},p(`${d.proposal.activities.find(a=>a.id===s.activityId)?.title??'完整情境'} · ${{normal:'正常表达',negative:'否定或偏题',clarification:'澄清',help:'求助'}[s.kind]}`,'eyebrow'),p(s.inputs.join(' → ')),p(`预期：${s.expected}`,'form-note')))));
    const results=disclosure('已运行预演记录',...(d.previews.length?d.previews.map(s=>el('article',{class:'member'},p(`${d.proposal.activities.find(a=>a.id===s.activity_id)?.title??'完整情境'} · 修订 ${s.revision} · ${dateText(s.updated_at)}`),s.revision===d.revision?button('查看这次预演',()=>openPreview(main,id,d,d.proposal.activities.find(a=>a.id===s.activity_id),s.id),'secondary'):p('旧修订的预演保留，不代表当前稿已验证。','form-note'))):[p('还没有实际运行记录。')]));main.append(results);
    const revisionForm=main.querySelector('#authoring-revision-form'),assistant=tasks;
    const records=[results,...(publicationPanels?.history?[publicationPanels.history]:[])];
    const information=[...(budget?[budget]:[]),...(publicationPanels?.information??[])];
    if(budget&&d.budget?.remaining<=0){const warning=section('制作额度已用完',p(d.canManageBudget?'请进入课时制作明细调整预算，再继续制作。':'请联系课程负责人调整预算，再继续制作。'),el('a',{class:'button-link secondary',href:route(`&draft=${id}&details=production`)},'查看课时制作明细'));assistant.unshift(warning);}
    const useArtFlow=!!d.artPreparation&&d.review.ready&&!revisionCandidate;
    const imageStep=useArtFlow?el('section',{class:'studio-art-confirmation','aria-label':'课程配图确认'}):null;
    const soundStep=useArtFlow?el('section',{class:'section studio-sound-summary'},p('正在读取人物声音…','form-note')):null;
    const artStep=useArtFlow?el('div',{class:'studio-preparation','aria-label':'配图与声音'},soundStep,imageStep):null;
    if(useArtFlow){
      previewOverview??=previewNextStep(main,id,d);
      const oldIndex=assistant.indexOf(previewOverview);if(oldIndex>=0)assistant.splice(oldIndex,1);
    }
    let soundState='idle';
    async function loadSound(stage,retry=false){
      if(stage!==1||!soundStep||soundState!=='idle'&&!(retry&&soundState==='failed'))return;
      soundState='loading';
      const retryButton=soundStep.querySelector('button');if(retryButton)retryButton.disabled=true;
      try{await voiceSettings.summarize(soundStep,{includeRoles:false});soundState='ready';}
      catch(error){soundState='failed';soundStep.replaceChildren(p(error.message,'error'),button('重新读取声音',()=>loadSound(1,true),'secondary'));}
      finally{confirmation?.refreshRoles();}
    }
    const stage=workflow.stage;
    let confirmation;
    const updateLabel=d.lastModification?.groups.length?` · 已更新：${d.lastModification.groups.filter(g=>g.stageId).map(g=>g.title.replace(/^教学活动 · /u,'')).join('、')||'课时内容'}`:'';
    const studioView=studio.mount(main,{key:id,title:d.proposal.title,subtitle:`工作稿 ${d.revision} · ${workflow.label}${publicationPanels?.scopeLabel?` · ${publicationPanels.scopeLabel}`:''}${online&&d.approval!=='published'?` · 线上修订 ${online.revision} 仍在使用`:''}${updateLabel}`,workflow,context,voiceSettings,headerActions:publicationPanels?.headerActions??[],reviewControls,information,checks,help:[platformHelp],activities:d.proposal.activities,cards:studioCards,assistant,records,summary:overview,revisionForm,stateVersion:`${d.revision}:${d.approval}`,backHref,artStep,previewStep:useArtFlow?previewOverview:null,onStage:loadSound,artReady:!!d.artPreparation?.ready,workflowStage:stage,onActivity:activityId=>confirmation?.selectActivity(activityId),art:host=>artViews.mount(host,`${base()}/drafts/${id}/art`,{onChange:manifest=>{d.art=manifest;}}),review:publication?.reviewInWorkspace?host=>publication.reviewInWorkspace(host,id,{workspace:true}):null,sourceURL:`${base().replace(/authoring$/u,'content')}/drafts/${id}`,preview:d.writable?a=>openPreview(main,id,d,a):null});
    if(studioView.isDetailPage)return;
    void loadSound(stage);
    d.openReview=studioView.showReview;d.updateWorkflow=value=>{studioView.updateWorkflow({...value,revision:d.revision});reviewControls?.updateReadiness?.();};
    d.showArtConfirmation=()=>studioView.setStage(1);
    d.showPreviewOverview=()=>studioView.setStage(2);
    if(artStep){
      const imageHosts=studioCards.map(card=>{const host=el('div',{class:'studio-course-image'});card.append(el('details',{class:'disclosure studio-image-reference'},el('summary',{},'查看场景配图'),host));return host;});
      const paintImages=(previews,load,{changed=false}={})=>{d.artChoicePending=changed;studioView.updateArtReady(!!d.artPreparation?.ready&&!changed);d.proposal.activities.forEach((a,index)=>{
        const art=previews[a.id],host=imageHosts[index];
        host.replaceChildren(...(art?.background?[artImages.picture(art.background,load,{background:true}),p(d.art?.activities[a.id]?.background?.id===art.background.id?'已采用配图 · 用于学生练习':'配图预览 · 确认采用后用于学生练习','form-note')]:[p(d.artPreparation?.ready?'本情境未采用背景图。':'当前未选择场景背景，可在配图确认中选择。','form-note')]));
        const roleCards=studioCards[index].querySelectorAll('.scene-role-overview>article');
        for(const [i,r]of (a.package.roles??[]).entries()){
          const card=roleCards[i];if(!card)continue;card.querySelector('.studio-role-portrait')?.remove();
          card.classList.toggle('without-portrait',!art?.avatars[r.id]);
          if(art?.avatars[r.id])card.prepend(el('div',{class:'studio-role-portrait'},artImages.picture(art.avatars[r.id],load,{name:r.nameZh})));
        }
        let trial=studioCards[index].querySelector('.studio-try-dialogue');
        if(!trial){trial=el('div',{class:'studio-try-dialogue'},button('先试对话',()=>openPreview(main,id,d,a,undefined,undefined,'trial'),'quiet-button'),p('不计入正式预演','form-note'));studioCards[index].append(trial);}
      });};
      const generation=viewGeneration;
      confirmation=await artConfirmation.mount(imageStep,`${base()}/drafts/${id}/art`,{activities:d.proposal.activities,roleControl:slot=>voiceSettings.roleSummary(slot),onPreview:paintImages,onChange:data=>{const changed=d.artPreparation?.signature!==data.preparation.signature;d.art=data.manifest;d.artPreparation=data.preparation;studioView.updateArtReady(data.preparation.ready);if(changed)void d.refreshPreview?.();},onContinue:async()=>{await d.refreshPreview?.();studioView.setStage(2);main.querySelector('.studio-flow')?.scrollIntoView({block:'start'});},onTrial:()=>openPreview(main,id,d,studioView.activity??d.proposal.activities[0],undefined,undefined,'trial')});
      if(generation!==viewGeneration){confirmation.dispose();return;}
      closeArtConfirmation=confirmation.dispose;confirmation.selectActivity(studioView.activity?.id);
    }
    if(new URLSearchParams(workspacePage().query).get('changes')===d.lastModification?.jobId){
      const target=d.lastModification.groups.find(g=>g.stageId);
      if(target)studioView.showTeachingActivity(target.activityId,target.stageId);
      else{studioView.setStage(0);const summary=main.querySelector('.studio-last-update');summary?.scrollIntoView({block:'start'});}
    }
  }
  function previewNextStep(main,id,d){
    const box=section('待预演确认');box.classList.add('studio-next-step');
    function paint(){const progress=d.previewProgress??[],done=progress.filter(a=>a.completed).length,next=progress.find(a=>!a.completed),ready=progress.length>0&&!next;
      if(d.artPreparation&&!d.artPreparation.ready){box.replaceChildren(el('h2',{},'待确认配图'),p(`已明确 ${d.artPreparation.resolved} / ${d.artPreparation.total} 处配图。请确认采用的图片，或明确选择本课暂不配图。`),button('确认配图与声音',()=>d.showArtConfirmation?.(),'secondary'));return;}
      box.replaceChildren(el('h2',{},ready?'预演已完成，请提交审核':'待预演确认'),p(`已完成 ${done} / ${d.proposal.activities.length} 个完整情境的全部目标预演。${next?`下一项：${next.title}。`:(d.editable??d.writable)?'请核对材料与教学内容后提交。':'当前修订的验证证据已保存。'}`),p('预演使用学生实际练习流程，检查对话、语音与帮助。提交审核后，仍需审核通过并单独确认发布。','form-note'),button(ready?'核对并提交审核':done?'继续预演':'开始预演',()=>{if(ready){main.querySelector('[data-studio-review]')?.click();const target=main.querySelector('#course-submit-review');target?.scrollIntoView({block:'start'});target?.focus();}else openPreview(main,id,d,d.proposal.activities.find(a=>a.id===next?.id)??d.proposal.activities[0]);}));
      const primary=box.querySelector('button'),roles=progress.flatMap(a=>a.roles??[]);
      if(roles.length){primary?.remove();box.querySelector('h2').textContent=ready?'角色预演已完成':'按角色完成正式预演';box.querySelector('h2').after(p(`角色 ${roles.filter(r=>r.completed).length} / ${roles.length} 已验证`,'step-note'));}
      for(const activity of progress.filter(a=>a.roles))box.append(el('div',{class:'scene-role-coverage'},el('h3',{},activity.title),...activity.roles.map(r=>{const control=button(r.verifiedPreviewId?'查看预演':r.completed?'再次预演':'预演这个角色',()=>openPreview(main,id,d,d.proposal.activities.find(a=>a.id===activity.id),r.verifiedPreviewId??undefined,r.id),'secondary');control.disabled=!r.verifiedPreviewId&&!(d.editable??d.writable);return el('div',{class:'scene-role-progress'},el('div',{},el('h4',{},r.nameZh),p(r.completed?'当前修订已验证':'待预演 · 当前修订尚未验证','form-note')),control);})));
      if(!(d.editable??d.writable)){box.querySelector('h2').textContent='当前修订预演记录';primary?.remove();box.append(p('当前稿件只读，可查看已验证角色的预演记录。','form-note'));}
    }
    d.refreshPreview=async()=>{const latest=await api(`${base()}/drafts/${id}`);if(box.isConnected){d.previewProgress=latest.previewProgress;d.previews=latest.previews;d.art=latest.art;d.artPreparation=latest.artPreparation;d.workflow=latest.workflow??courseWorkflow(d);paint();d.updateWorkflow?.(d.workflow);const label=main.querySelector('.workflow-status');if(label)label.textContent=`修订 ${d.revision} · ${d.workflow.label}`;}};
    paint();return box;
  }
  async function openPreview(main,id,d,a,previewId,roleId,previewMode='formal'){
    previewMode=(d.previews??[]).find(p=>p.id===previewId)?.previewMode??previewMode;
    if(!previewId&&previewMode==='formal'&&(d.artChoicePending||d.artPreparation&&!d.artPreparation.ready)){d.showArtConfirmation?.();notice('请先确认课程配图，或明确选择本课暂不配图。');return;}
    roleId??=(d.previews??[]).find(p=>p.id===previewId)?.roleId;
    if(a.package.roles&&!previewId&&!roleId){
      closePreview();
      const opener=document.activeElement;let selectedRole;
      const dialog=el('dialog',{class:'scene-role-picker','aria-label':'选择预演角色'});
      const dismiss=()=>{dialog.close();dialog.remove();opener?.focus?.({preventScroll:true});};
      const start=button(previewMode==='trial'?'用这个角色试对话':'预演这个角色',async()=>{if(!selectedRole)return;dismiss();await openPreview(main,id,d,a,undefined,selectedRole,previewMode);});start.disabled=true;
      const choices=el('div',{class:'scene-role-choices',role:'group','aria-label':'这次扮演的角色'});
      for(const r of a.package.roles.filter(r=>r.playable)){
        const card=button(el('span',{class:'scene-role-card-content'},...(d.art?.activities[a.id]?[artImages.picture(d.art.activities[a.id].avatars[r.id],assetId=>api(`${base()}/drafts/${id}/art/assets/${assetId}`,{binary:true}),{name:r.nameZh})]:[]),el('span',{},el('strong',{},r.nameZh),p(r.relationshipZh,'form-note'),p(`${a.package.turns?.filter(t=>t.speakerRoleId===r.id).length??0} 次表达机会`,'form-note'))),()=>{selectedRole=r.id;start.disabled=false;for(const node of choices.querySelectorAll('button'))node.setAttribute('aria-pressed',String(node===card));},'scene-role-card');
        card.setAttribute('aria-pressed','false');choices.append(card);
      }
      dialog.append(el('header',{class:'scene-role-picker-header'},el('h2',{},'选择这次扮演的角色'),button('关闭',dismiss,'quiet-button')),p(previewMode==='trial'?'其余人物由 AI 承担。本次先试对话，不计入正式预演。':'其余人物由 AI 承担。每个开放角色都需要分别预演。'),choices,el('footer',{class:'scene-role-picker-actions'},button('返回课程',dismiss,'secondary'),start));
      dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
      main.append(dialog);dialog.showModal();closePreview=()=>{dialog.remove();};return;
    }
    closePreview();learning.clear();
    const previewKey=()=>`${id}:${d.revision}:${a.id}:${previewMode}:${d.artPreparation?.signature??''}${roleId?':'+roleId:''}`;
    previewId??=previewIds.get(previewKey())??(d.previews??[]).find(p=>p.revision===d.revision&&p.activity_id===a.id&&(p.previewMode??'formal')===previewMode&&(!d.artPreparation||p.artSignature===d.artPreparation.signature)&&(!roleId||p.roleId===roleId))?.id;
    const endpoint=base()+"/drafts/"+id+"/preview",root=base()+"/drafts/"+id;
    const dialog=el('dialog',{id:'authoring-preview',class:'authoring-simulation','aria-label':'学生体验仿真'});
    const coverage=el('div',{class:'simulation-coverage',role:'status','aria-live':'polite'},p('尚未开始','form-note')),host=el('div',{class:'learning-main'});let result,closed=false;
    const progress=d.previewProgress?.find(p=>p.id===a.id),roleProgress=roleId?progress?.roles?.find(r=>r.id===roleId):progress;
    let verifiedPreviewId=roleProgress?.verifiedPreviewId;
    let previouslyVerified=!!roleProgress?.completed;
    let coverageSignature;
    const contentTitle=el('h2',{tabindex:'-1'},'课程内容');
    const contentBody=el('div',{class:'simulation-content-body'});
    const content=el('dialog',{id:`simulation-content-${crypto.randomUUID()}`,class:'simulation-content simulation-content-drawer','aria-label':'课程内容',hidden:''},
      el('header',{class:'simulation-content-header'},contentTitle,button('关闭课程内容',()=>setContentOpen(false),'quiet-button')),contentBody);
    const body=el('div',{class:'simulation-body'},host,content);let contentBuilt=false;
    const notesKey=`${ui.noteActor?.()??'current-view'}:${base()}:${id}:${d.revision}:${a.id}`;
    const storageKey=ui.noteActor?.()?`speaking-preview-notes:${notesKey}`:null;
    if(!previewNotes.has(notesKey)){
      let saved;try{saved=storageKey&&JSON.parse(sessionStorage.getItem(storageKey));}catch{}
      previewNotes.set(notesKey,saved&&Array.isArray(saved.records)&&saved.records.length<=20&&saved.records.every(r=>typeof r.body==='string'&&typeof r.comment==='string'&&r.context)&&typeof saved.draft==='string'?saved:{records:[],draft:''});
    }
    const notesState=previewNotes.get(notesKey);
    const persistNotes=()=>{if(storageKey)try{sessionStorage.setItem(storageKey,JSON.stringify(notesState));}catch{notice?.('浏览器暂时无法暂存问题，请在离开前返回课程提交修改意见。');}};
    const commitNote=(previous,next)=>{
      const input=main.querySelector('#authoring-revision-form textarea');if(!d.editable||!input)throw Error('当前无法记录修改意见，请返回可编辑工作稿。');
      const value=previous&&input.value.includes(previous)?input.value.replace(previous,next):[input.value.trim(),next].filter(Boolean).join('\n\n');
      const max=Number(input.getAttribute('maxlength'))||1600;if(value.length>max)throw Error('修改意见已接近长度上限，请先返回课程整理已有意见。当前问题尚未保存。');
      input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));
    };
    for(const record of notesState.records){const input=main.querySelector('#authoring-revision-form textarea');if(input&&!input.value.includes(record.body))try{commitNote(null,record.body);}catch{}}
    const notes=createPreviewNotes(ui,{state:notesState,onDraft:persistNotes,onClose:()=>{notes.root.hidden=true;body.classList.toggle('has-content',!content.hidden);notesToggle.focus({preventScroll:true});},onSaved:()=>{persistNotes();notesToggle.textContent=`问题记录（${notesState.records.length}）`;},onCommit:commitNote});
    body.append(notes.root);
    function openNotes(mark){
      learning.pause();
      setContentOpen(false);body.classList.add('has-content');
      let context={activity:a.title};
      if(mark){const message=mark.message,dialogue=message.dialogue;const turn=a.package.turns?.find(t=>t.text===message.text&&t.speakerRoleId===dialogue?.speakerRoleId);
        context={...context,quote:message.text,speaker:dialogue?.speakerRoleZh??(message.role==='user'?'学生':'小伙伴'),stage:a.package.stages?.find(s=>s.id===turn?.stageId)?.titleZh??mark.goal};}
      notes.open(context);
    }
    const notesToggle=button(notesState.records.length?`问题记录（${notesState.records.length}）`:'提出修改意见',()=>openNotes(),'secondary');
    const contentToggle=button('课程内容',()=>setContentOpen(content.hidden),'secondary');
    contentToggle.setAttribute('aria-controls',content.id);contentToggle.setAttribute('aria-expanded','false');
    contentToggle.setAttribute('aria-haspopup','dialog');
    content.addEventListener('cancel',event=>{event.preventDefault();event.stopPropagation();setContentOpen(false);});
    content.addEventListener('click',event=>{
      if(event.target!==content)return;
      const rect=content.getBoundingClientRect();
      if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)setContentOpen(false);
    });
    function setContentOpen(open){
      if(open)learning.pause();
      if(open)notes.root.hidden=true;
      if(open&&!contentBuilt){
        contentBody.append(p(d.proposal.title,'simulation-course-title'),p(`课程工作稿 · 修订 ${d.revision}`,'form-note'),
          disclosure('整课目标与说明',p(d.proposal.description),el('ul',{},...d.proposal.objectives.map(x=>el('li',{},x))),p(d.proposal.learnerNotes),...d.proposal.assumptions.map(x=>p(`教学假设：${x}`))),
          el('section',{class:'simulation-current-activity'},p('当前预演情境','eyebrow'),courseContent.activity(a)),
          ...d.proposal.activities.filter(other=>other.id!==a.id).map(other=>disclosure(`其他情境 · ${other.title}`,courseContent.activity(other))),courseContent.platformNote());
        contentBuilt=true;
      }
      // A modal drawer overlays the rehearsal; it must never shrink its grid.
      body.classList.toggle('has-content',false);
      if(open){content.hidden=false;if(!content.open)content.showModal();}
      else{if(content.open)content.close();content.hidden=true;}
      contentToggle.setAttribute('aria-expanded',String(open));
      (open?contentTitle:contentToggle).focus({preventScroll:true});
    }
    const finish=async()=>{closePreview();await d.refreshPreview?.();};
    const proposeChange=async (note,stageId)=>{
      await finish();main.querySelector('#authoring-revision-panel>button')?.click();
      const form=main.querySelector('#authoring-revision-form'),input=form?.querySelector('textarea');
      if(input&&note){input.value=[input.value.trim(),note].filter(Boolean).join('\n\n');input.dispatchEvent?.(new Event('input',{bubbles:true}));const scope=form.querySelector('[name=targetActivity]');if(scope){scope.value=stageId?revisionScopeValue(a.id,stageId):(a.package.schemaVersion==='oral-scene-package-v1'&&d.proposal.activities.length===1?'':a.id);scope.dispatchEvent?.(new Event('input',{bubbles:true}));}input.focus({preventScroll:true});}
    };
    closePreview=()=>{if(closed)return;closed=true;learning.clear();if(content.open)content.close();dialog.close();dialog.remove();};
    const feedback=p('','simulation-feedback recording-error');feedback.hidden=true;feedback.setAttribute('role','alert');
    const more=disclosure('更多',...(d.editable?[notesToggle]:[]),button('重新开始本课情境',async()=>{learning.clear();await prepare();},'secondary'));
    more.classList.add('simulation-more');more.addEventListener('click',event=>{if(event.target.closest('button'))more.open=false;});
    const header=el('header',{class:'simulation-header'},
      el('div',{},el('div',{class:'simulation-title-line'},el('h2',{},a.title),previewMode==='trial'?p('先试对话 · 不计入正式预演','simulation-mode-note'):null),coverage,feedback),
      el('div',{class:'actions'},contentToggle,more,button('返回课程确认',finish,'secondary')));
    dialog.append(header,body);main.append(dialog);dialog.showModal();dialog.addEventListener('cancel',event=>{event.preventDefault();void finish();});
    function update(view){
      const status=simulationStatus(view,{previouslyVerified:previewMode==='formal'&&previouslyVerified});
      if(previewMode==='trial'){status.title='先试对话 · 不计入正式预演';status.note='可体验对话、语音与帮助。确认课程配图后，请另行完成正式预演。';}
      if(status.passed){previouslyVerified=true;verifiedPreviewId=result.id;}
      const signature=JSON.stringify([status,verifiedPreviewId,result.id]);if(signature===coverageSignature)return;coverageSignature=signature;
      coverage.dataset.state=status.passed?'passed':view.status==='active'?'active':'incomplete';
      const checksOpen=coverage.querySelector('details')?.open??false;
      const checks=el('details',{class:'simulation-check-details'},el('summary',{},'检查详情'),el('div',{class:'simulation-checks'},...status.checks.map(c=>el('span',{class:`simulation-check ${c.done?'is-done':c.optional?'is-optional':'is-pending'}`},`${c.label}：${c.text}`))),p(status.note,'simulation-verification-note'));checks.open=checksOpen;
      coverage.replaceChildren(...(previewMode==='formal'?[el('strong',{},status.title)]:[]),p(status.checks[0].text,'simulation-progress'),checks);
      if(previouslyVerified&&!status.passed&&verifiedPreviewId&&verifiedPreviewId!==result.id)coverage.append(button('查看已通过的预演',()=>openPreview(main,id,d,a,verifiedPreviewId),'quiet-button'));
    }
    const routeRequest=async(path,options={})=>{
      const parts=path.split('/'),operation=parts[2];
      if(operation==='media')return api(root+'/previews/'+result.id+'/media/'+parts[3],options);
      if(operation==='images')return api(root+'/art/assets/'+parts[3],options);
      const body=options.body??{};
      const response=await api(endpoint,{...options,method:'POST',body:{activityId:a.id,revision:d.revision,previewId:result.id,action:operation??'get',
        ...(body.revision!==undefined?{turnRevision:body.revision}:{}),...Object.fromEntries(Object.entries(body).filter(([k])=>k!=='revision'))}});
      if(operation==='access')return response;
      result=response;return response.practiceView;
    };
    async function show(){
      if(closed)return;
      roleId??=result.practiceView?.learnerRoleId;
      host.replaceChildren();await learning.practice(host,routeRequest,result.id,false,false,{simulation:true,onView:update,onReturn:finish,activity:a,courseRevision:d.revision,onShowContent:()=>setContentOpen(true),onFeedback:d.editable?proposeChange:null,onMarkIssue:d.editable?openNotes:null});
    }
    async function prepare(){
      const status=await api(endpoint);if(closed)return;
      coverage.textContent=previouslyVerified?'当前修订的本课情境已通过验证 · 可再次预演':'尚未开始';coverageSignature=null;delete coverage.dataset.state;feedback.hidden=true;host.classList.toggle('is-practicing',false);
      host.replaceChildren(el('h3',{},previewMode==='trial'?'先体验这个角色的对话':'用学生的方式完整练一次'),p(previewMode==='trial'?'可先检查对话与帮助。本次使用已采用的图片，不会采用当前候选，也不计入正式预演。':'使用相同的场景、角色、麦克风、提示和完成判定。请至少录一句话，并试听伙伴语音。'),p(status.notice,'form-note'),
        p(status.pronunciation?'本次会一并验证发音反馈。':'发音反馈服务未配置，本次不会标记为已验证。','form-note'),p('预演完成后会结合角色和实际回复生成表达建议，使用模型额度；不会修改课程内容。','form-note'));
      const startId=crypto.randomUUID();
      if(status.ready)host.append(button(previewMode==='trial'?'开始试对话':'开始仿真验证',async()=>{
        result=await api(endpoint,{method:'POST',body:{activityId:a.id,revision:d.revision,confirmed:true,requestId:startId,previewMode,...(roleId?{roleId}:{})}});previewIds.set(previewKey(),result.id);await show();
      }));else host.append(p(status.reason,'form-note'));
    }
    try{
      if(previewId){result=await api(endpoint,{method:'POST',body:{activityId:a.id,revision:d.revision,previewId}});roleId??=result.practiceView?.learnerRoleId;previewIds.set(previewKey(),result.id);
        if(closed)return;
        if(result.legacy){coverage.textContent='历史文字模拟 · 不计入当前仿真验证';host.append(p(result.notice),...(result.conversation??[]).filter(m=>m.text).map(m=>p((m.role==='user'?'学生：':'伙伴：')+m.text)),button('开始新的仿真验证',prepare));}
        else await show();
      }else await prepare();
    }catch(error){if(!closed)host.replaceChildren(p(error.message),button('返回课程确认',finish,'secondary'));}
  }
  async function modelView(main){
    clear();const config=await api('/api/platform/authoring-models'),modelBase='/api/platform/authoring-models';
    const modelPurposes={...purposeNames,image:'图片生成'};
    const openPurpose=modelPurposeToOpen;modelPurposeToOpen=undefined;let addPanel;
    const workflowRunning=c=>['queued','running'].includes(c.workflowTest?.status)||runningTests.has(c.id);
    const workflowState=c=>workflowRunning(c)?'测试中':c.workflowTest?.status==='passed'?'测试通过':c.workflowTest?'测试未通过':'未测试';
    const testState=(c,use)=>workflowRunning(c)?'测试中':c.validations.some(v=>v.purpose===use)?c.validations.some(v=>v.purpose===use&&v.passed)?'测试通过':'测试未通过':'未测试';
    async function testWorkflow(c,use,state,reopen){
      if(workflowRunning(c))return;
      if(!await confirmAction('测试完整制作流程？',`将发送平台自编文字材料，依次理解、生成、复核；复核发现问题时自动修订后再复核。${use?'本环节使用所选模型，其余环节沿用已启用模型；未设置时使用所选模型。':'三个环节使用此模型。'}共用一份独立 token 预算，不占用课程预算。异常时停止，不自动重试。`,'开始测试'))return;
      const key=`${c.id}:workflow:${use??'all'}`;runningTests.add(c.id);state.textContent='完整流程 · 测试中';
      try{
        const result=await api(`${modelBase}/${c.id}/validate-workflow`,{method:'POST',body:{...(use?{purpose:use}:{}),confirmed:true,requestId:validationRequests.get(key)??validationRequests.set(key,crypto.randomUUID()).get(key)}});
        validationRequests.delete(key);runningTests.delete(c.id);if(reopen)modelPurposeToOpen=use;
        await render();const latest=result.passed===null?await api(`${modelBase}/workflow-tests/${result.id}`):result;
        notice(latest.passed===null?'模型测试中。':latest.passed?'模型测试通过。':'模型测试未通过。');
      }catch{state.textContent='完整流程 · 测试未通过';notice('模型测试未通过。');}
      finally{runningTests.delete(c.id);}
    }
    async function testImage(c,state){
      if(c.imageTest?.status==='running')return;
      if(!await confirmAction('测试图片生成？','将通过服务所在机器的 Codex 生成一张平台自编玩偶头像，使用 Codex 额度。不会发送课程材料，结果只用于接入验证，不会采用为课程图片。','开始测试'))return;
      const key=`${c.id}:image`;
      const result=await api(`${modelBase}/${c.id}/validate-image`,{method:'POST',body:{confirmed:true,requestId:validationRequests.get(key)??validationRequests.set(key,crypto.randomUUID()).get(key)}});
      validationRequests.delete(key);await render();notice(result.passed===null?'图片测试中。':result.passed?'图片测试通过。':'图片测试未确认完成，请检查客户端后手动重试。');
    }
    function purposeActions(c,use,label,reopen=false,allowTest=true){
      if(use==='image'){
        const active=config.bindings.some(b=>b.purpose===use&&b.connection_id===c.id),pass=c.imageTest?.status==='passed',running=c.imageTest?.status==='running',state=p(`图片生成 · ${running?'测试中':pass?'测试通过':c.imageTest?'结果未确认':'未测试'}${active?' · 已启用':''}`);
        return el('div',{class:'authoring-model-action'},state,button(running?'测试中':'测试图片生成',()=>testImage(c,state),'secondary'),pass&&!active?button('启用图片生成',async()=>{await api(`${modelBase}/${c.id}/activate`,{method:'POST',body:{purpose:'image'}});await render();notice('后续排队的图片将使用此服务，已有任务保留原服务。');}):null);
      }
      const pass=c.validations.some(v=>v.purpose===use&&v.passed),active=config.bindings.some(b=>b.purpose===use&&b.connection_id===c.id);
      const state=p(c.workflowTest?(allowTest?`完整流程 · ${workflowState(c)}`:`${label} · ${active?'已启用':pass?'待启用':'未启用'}`):`${label} · ${testState(c,use)}${active?' · 已启用':''}`);
      return el('div',{class:'authoring-model-action'},state,active?null:el('div',{class:'actions'},!pass&&allowTest?button(workflowRunning(c)?'测试中':'测试完整流程',()=>testWorkflow(c,use,state,reopen),'secondary'):null,pass?button(`启用${label}`,async()=>{await api(`${modelBase}/${c.id}/activate`,{method:'POST',body:{purpose:use}});await render();notice('新的课程制作将使用此模型设置，已开始的制作可选择使用当前模型继续。');}):null));
    }
    function modelForm(existing){const serviceNote=p('','form-note');const add=form(existing?'保存修改':'保存模型服务',[
      field('服务名称','name',{maxlength:'80',value:existing?.name??'',placeholder:'例如 课程文字制作、课程配图'}),
      field('服务用途','capability',{choices:[['text','文字制作'],['image','图片生成（Codex）']]}),
      field('接入方式','protocol',{choices:[['openai-compatible','OpenAI 兼容网关'],['anthropic','Anthropic Messages'],['codex','Codex 客户端']]}),
      field('接口地址（Base URL）','baseURL',{type:'url',value:existing?.baseURL??config.environment.baseURL,maxlength:'500',hint:'填写完整服务地址，例如 https://api.example.com/v1。'}),
      field('模型名称','model',{value:existing?.model??config.environment.model,maxlength:'120'}),check('该模型支持图像输入','vision',existing?.vision),
      field('密钥来源','keySource',{choices:[...(existing?[['keep','保留已保存的密钥']]:[]),['environment','引用服务器现有密钥'],['encrypted','填写新密钥，加密保存']]}),
      field('服务器密钥引用','envRef',{choices:[['SPEAKING_TEXT_API_KEY','SPEAKING_TEXT_API_KEY'],['DASHSCOPE_API_KEY','DASHSCOPE_API_KEY'],['SPEAKING_AUTHORING_API_KEY','SPEAKING_AUTHORING_API_KEY']]}),
      field('新密钥','apiKey',{type:'password',required:undefined,autocomplete:'new-password',maxlength:'2048'}),
      serviceNote
    ],async data=>{if(data.capability==='image')data.protocol='codex';await api(existing?`${modelBase}/${existing.id}`:modelBase,{method:existing?'PUT':'POST',body:{name:data.name,capability:data.capability,protocol:data.protocol,...(data.protocol==='codex'?{}:{baseURL:data.baseURL}),model:data.capability==='image'?'image_gen':data.model,vision:data.capability==='image'?false:data.vision==='on',...(data.protocol==='codex'?{}:data.keySource==='keep'?{keepCredential:true}:data.keySource==='environment'?{envRef:data.envRef}:{apiKey:data.apiKey})}});await render();notice(existing?'模型配置已修改，请重新测试并启用。历史制作和原调用记录保留。':'模型服务已保存，尚未启用。');});
    add.elements.capability.value=existing?.capability??'text';
    add.elements.protocol.value=existing?.protocol??config.environment.protocol;
    const refs=config.environment.keyRefs??[];
    for(const option of add.elements.envRef.options)option.disabled=!refs.includes(option.value);
    if(refs.length)add.elements.envRef.value=refs[0];add.elements.keySource.value=existing?'keep':refs.length?'environment':'encrypted';
    const keySourceChanged=()=>{
      const image=add.elements.capability.value==='image';if(image)add.elements.protocol.value='codex';
      const codex=add.elements.protocol.value==='codex';if(codex&&!image&&add.elements.protocol.dataset.previous!=='codex'&&existing?.protocol!=='codex')add.elements.model.value='default';add.elements.protocol.dataset.previous=add.elements.protocol.value;
      const encrypted=!codex&&add.elements.keySource.value==='encrypted',environment=!codex&&add.elements.keySource.value==='environment';
      add.elements.baseURL.closest('.form-field').hidden=codex;add.elements.baseURL.required=!codex;
      add.elements.keySource.closest('.form-field').hidden=codex;
      add.elements.vision.closest('.check-field').hidden=image;
      if(image){add.elements.model.value='image_gen';add.elements.vision.checked=false;}else if(add.elements.model.value==='image_gen')add.elements.model.value=codex?'default':config.environment.model;
      add.elements.model.readOnly=image;
      add.elements.protocol.disabled=image;
      add.elements.apiKey.closest('.form-field').hidden=!encrypted;add.elements.apiKey.required=encrypted;
      add.elements.envRef.closest('.form-field').hidden=!environment;add.elements.envRef.required=environment;
      serviceNote.textContent=codex?(image?'使用服务所在机器的 Codex 登录账号与额度，通过内置生图生成图片，无需接口地址或密钥。保存后测试图片生成，再启用图片服务。':'使用服务所在机器的 Codex 登录账号与额度，无需接口地址或密钥。模型名称填写客户端可用的模型名，default 使用客户端默认模型。保存后测试完整流程，再为文字制作环节启用。'):(existing?'密钥不会回填。保留密钥仅适用于相同服务地址；跨域修改需重新指定密钥。保存后重新测试并启用，历史制作仍使用原配置。':'填写所选网关的接口地址、模型名称和密钥。密钥保存后不可读取。保存后测试完整流程，再为对应文字制作环节启用。');
    };
    add.elements.keySource.addEventListener('change',keySourceChanged);add.elements.protocol.addEventListener('change',keySourceChanged);add.elements.capability.addEventListener('change',keySourceChanged);keySourceChanged();
    return add;}
    document.title='模型服务 · 平台管理';
    main.append(heading('平台模型管理','课程制作模型','统一管理网关与 Codex 模型服务。文字制作与图片生成分别选择服务，测试通过后启用。'));
    const bound=purpose=>config.bindings.some(b=>b.purpose===purpose&&config.connections.some(c=>c.id===b.connection_id&&!c.revoked));
    const missing=Object.keys(purposeNames).filter(use=>!bound(use));
    const textService=config.connections.some(c=>!c.revoked&&!c.replacedBy&&c.capability!=='image');
    const missingLabel=missing.map(use=>purposeNames[use]).join('、');
    const status=missing.length?`文字制作已配置 ${3-missing.length} / 3 个环节`:
      config.policy.enabled?'文字制作已开放':'三个文字环节已配置，待开放制作';
    const firstStep=missing.length?(textService?`配置${purposeNames[missing[0]]}`:'添加文字服务'):'核对并开放制作';
    let policyPanel;
    const purposeLaunchers={};
    const summary=el('section',{class:'platform-model-summary'},
      el('div',{},el('h2',{},status),
        p(missing.length?`待启用：${missingLabel}。${config.policy.enabled?'':'配置完成后，请打开课程制作开关。'}`:
          config.policy.enabled?'材料理解、课程生成、内容复核均已启用。':'在课程制作设置中打开开关，并核对每课预算。'),
        config.policy.image_model_required&&!bound('image')?p('图片服务尚未启用，需要配图时请另行配置。','org-warning'):null),
      !missing.length&&config.policy.enabled?el('a',{class:'button-link',href:'/admin/authoring'},'返回课程管理'):
        button(firstStep,()=>{const panel=missing.length?(textService?purposeLaunchers[missing[0]]:addPanel):policyPanel;panel.querySelector('button').click();},''));
    main.append(summary);
    const policy=config.policy,modelActions=el('div',{class:'actions'}),toolbar=el('div',{class:'config-toolbar'},p('先查看运行状态，需要调整时再打开对应设置。','form-note'),modelActions);
    main.append(toolbar);
    const policyForm=form('保存制作设置',[
      check('开放课程制作','enabled',policy.enabled),
      field('每门课程默认预算（万 token）','defaultTokenBudget',{type:'number',min:'0.0001',max:'100000',step:'0.0001',value:String(policy.default_token_budget/10000)}),
      p('每门课程独立累计输入与输出 token。理解、生成、复核、修改与重试共用本课预算；不限制调用次数。修改默认值只影响新课程。','form-note'),
      p('预算在每次调用前检查，最后一次可能超出。未返回用量的请求会暂占预算，无需手工填写用量即可继续。拆课分析和模型测试单独记录。','form-note'),
      disclosure('批量制作运行设置',field('每批最多课程数','batchMaxCourses',{type:'number',min:'1',max:'20',value:String(policy.batch_max_courses)}),field('同时处理请求数','batchConcurrency',{type:'number',min:'1',max:'4',value:String(policy.batch_concurrency)}),p('用于控制单批规模和运行负载，不限制累计模型调用次数。','form-note'))
    ],async data=>{await api(`${modelBase}/policy`,{method:'PUT',body:{version:policy.version,enabled:data.enabled==='on',defaultTokenBudget:Math.round(Number(data.defaultTokenBudget)*10000),batchMaxCourses:Number(data.batchMaxCourses),batchConcurrency:Number(data.batchConcurrency)}});await render();notice('制作设置已保存，已有课程预算保持原值。');});
    policyPanel=actionPanel({label:'课程制作设置',title:'课程制作设置',description:'开启或关闭课程制作，设置 token 预算。',content:policyForm});
    main.append(el('article',{class:'config-summary'},el('div',{},el('h2',{},'课程制作开关与预算'),p(`${policy.enabled?'已开放制作':'未开放制作'} · 默认每课 ${tokenText(policy.default_token_budget)}`)),policyPanel));
    main.append(p('推荐先接入一个同时支持文本和图片的多模态模型，材料理解、课程生成和内容复核可复用同一模型服务。纯文本模型仅读取提取出的文字；扫描页需图像能力或先补充文字 / OCR。','form-note'));
    const purposePanel=section('各环节使用的模型',el('div',{class:'config-purpose-list'},...Object.entries(modelPurposes).map(([use,label])=>{
      const binding=config.bindings.find(b=>b.purpose===use),c=config.connections.find(c=>!c.revoked&&c.id===binding?.connection_id),available=config.connections.filter(c=>!c.revoked&&!c.replacedBy&&(c.capability??'text')===(use==='image'?'image':'text'));
      const passed=available.filter(service=>use==='image'?service.imageTest?.status==='passed':service.validations.some(v=>v.purpose===use&&v.passed)),pending=!c&&passed.length>0,display=c??(passed.length===1?passed[0]:null);
      const actionLabel=c?'查看模型':pending?'选择并启用':'选择模型';
      const choices=available.length?available.map(service=>el('article',{class:'model-connection'},el('h3',{},service.name),p(`${service.model}${service.vision?' · 支持图像输入':''}`,'form-note'),purposeActions(service,use,label,true))):[p('尚无相应用途的模型服务，请先添加网关或 Codex 服务。'),button('添加模型服务',()=>{main.querySelector('dialog[open]')?.close();addPanel.querySelector('button').click();},'secondary')];
      const launcher=actionPanel({label:actionLabel,ariaLabel:`${label}：${actionLabel}`,title:`${label}模型`,description:c?'查看当前模型及可用服务。修改配置或停用服务，请在“已添加的模型服务”中管理。':pending?'测试已通过，启用后才会用于本环节的课程制作。':'选择模型服务，测试通过后启用。',content:choices,autoOpen:openPurpose===use});
      purposeLaunchers[use]=launcher;
      return el('div',{class:'config-purpose'},el('strong',{},label),
        p(display?display.name:pending?'多个模型可启用':use==='image'?(config.policy.image_model_required?'未启用图片服务':'原内置 Codex 配图（首次配置前）'):'未启用模型'),
        display?p(display.model,'form-note'):null,c?p(c.replacedBy?'已启用 · 仍用原配置':'已启用','form-note'):pending?p('测试通过 · 待启用','step-note'):null,launcher);
    })),p(`学生对话当前使用 ${config.studentDialogue.model}，由部署维护人员设置。已有课程制作默认保留原模型设置，可在制作进度页选择使用当前模型继续。`,'form-note'));
    main.append(purposePanel);
    const latest=config.connections.filter(c=>!c.replacedBy),connections=section(`已添加的模型服务 · ${latest.length}`);
    for(const c of latest){const details=el('div',{class:'panel-stack'},p(`${c.protocol} · ${c.model}${c.vision?' · 支持图像输入':''}`),p(c.protocol==='codex'?'使用服务运行账号的 Codex 登录':c.baseURL,'form-note'),p(c.revoked?'已停用':c.protocol==='codex'?'客户端登录 · 无需 API Key':`密钥已配置 · ${c.credentialSource==='environment'?'服务器环境引用':'加密保存'}`,'form-note'));
      {
        const editor=actionPanel({label:'修改配置',title:`修改 ${c.name}`,description:'修改服务配置后，须重新测试并启用。保存不会发起模型调用，已有制作仍保留原配置。',content:modelForm(c)});editor.querySelector('button').hidden=true;main.append(editor);
        details.append(button('修改配置',()=>{details.closest('dialog').close();editor.querySelector('button').click();},'secondary'));
      }
      const history=[];let prior=config.connections.find(old=>old.id===c.previousId);while(prior){history.push(el('article',{class:'member'},p(prior.name),p(`${prior.protocol} · ${prior.model}`,'form-note'),p(prior.baseURL,'form-note'),p(`${dateText(prior.createdAt)} · ${prior.revoked?'已停用':'原配置保留供历史制作使用'}`,'form-note')));prior=config.connections.find(old=>old.id===prior.previousId);}
      if(history.length)details.append(disclosure('历史配置（只读）',...history));
      if(history.length&&config.bindings.some(b=>{let prior=c.previousId;while(prior){if(b.connection_id===prior)return true;prior=config.connections.find(x=>x.id===prior)?.previousId;}return false;}))details.append(p('当前仍有环节使用历史配置。新配置测试通过并启用后，才会切换对应环节；已有制作保留原设置。','form-note'));
      if(!c.revoked&&c.capability==='image')details.append(purposeActions(c,'image','图片生成'));
      if(!c.revoked&&c.capability!=='image'){
        details.append(form('保存等待上限',[
          field('单次等待上限（分钟）','timeoutMinutes',{type:'number',min:'0.5',max:'60',step:'0.5',value:String((c.timeoutSeconds??600)/60)}),
          p('默认 10 分钟。理解材料、生成课程、复核和测试统一使用此设置。保存后下一次调用生效，无需重新测试或启用。','form-note')
        ],async data=>{await api(`${modelBase}/${c.id}/timeout`,{method:'PUT',body:{timeoutSeconds:Number(data.timeoutMinutes)*60}});await render();notice('等待上限已保存，下一次调用生效。');}));
        const state=p(`完整流程 · ${workflowState(c)}`);
        details.append(state);
        if(c.workflowTest?.status!=='passed')details.append(button(workflowRunning(c)?'测试中':'测试完整流程',()=>testWorkflow(c,undefined,state,false),'secondary'));
        for(const [use,label]of Object.entries(purposeNames))details.append(purposeActions(c,use,label,false,false));
      }
      if(!c.revoked)details.append(button('停用模型服务',async()=>{if(!await confirmAction('停用这个模型服务？','新的课程制作将停止使用此服务。已有制作在下一阶段会暂停，已发出的请求可能继续处理。','停用模型服务'))return;await api(`${modelBase}/${c.id}/revoke`,{method:'POST',body:{}});await render();},'secondary'));
      connections.append(el('article',{class:'model-connection'},el('div',{class:'member-head'},el('div',{},el('h3',{},c.name),p(`${c.model}${c.vision?' · 支持图像输入':''}`,'form-note')),el('span',{class:'badge'},c.revoked?'已停用':'已保存')),p(c.capability==='image'?`图片生成：${c.imageTest?.status==='passed'?'测试通过':c.imageTest?.status==='running'?'测试中':'待测试'}`:c.workflowTest?`完整流程：${workflowState(c)}`:Object.entries(purposeNames).map(([use,label])=>`${label}：${testState(c,use)}${config.bindings.some(b=>b.purpose===use&&b.connection_id===c.id)?' · 已启用':''}`).join(' · '),'form-note'),actionPanel({label:'管理模型服务',ariaLabel:`管理${c.name}`,title:c.name,description:c.revoked?'查看已停用的服务信息，或修改配置。':'查看各环节状态、修改配置或停用服务。',content:details})));
    }
    if(!latest.length)connections.append(p('还没有添加模型服务。可选择自定义网关或 Codex 客户端，分别配置文字制作与图片生成，测试后启用。'));
    main.append(connections);
    const activeTests=config.connections.filter(c=>['queued','running'].includes(c.workflowTest?.status));
    const imageTests=config.connections.filter(c=>c.imageTest?.status==='running');
    if(activeTests.length||imageTests.length){let checking=false;poll=setInterval(async()=>{if(checking)return;checking=true;try{const states=await Promise.all([...activeTests.map(c=>api(`${modelBase}/workflow-tests/${c.workflowTest.id}`)),...imageTests.map(c=>api(`${modelBase}/image-tests/${c.imageTest.id}`))]);if(states.some(s=>s.passed!==null)){clear();await render();notice(states.every(s=>s.passed===true)?'模型测试通过。':'模型测试未通过。');}}catch{clear();notice('暂时无法获取测试结果，请刷新查看。');}finally{checking=false;}},2500);}
    const add=modelForm();
    addPanel=actionPanel({label:'添加模型服务',title:'添加模型服务',description:'选择服务用途和接入方式，按所选方式填写配置。保存不会发起模型调用。',content:add,primary:true});modelActions.append(addPanel);
    let usage;
    try{usage=await api(`${modelBase}/usage`);}
    catch{
      modelActions.append(p('暂时无法读取制作用量，模型配置仍可查看。','form-note'),button('重新读取用量',render,'secondary small'));
      return;
    }
    const usageRows=usage.map(c=>{
      const row=el('article',{class:'member'},p(`${dateText(c.created_at)} · ${{course:'课程制作',plan:'拆课分析',test:'模型测试'}[c.budget_kind]} · ${purposeNames[c.purpose]} · ${(c.budget_kind==='test'?{running:'测试中',succeeded:'测试通过',invalid:'测试未通过',unknown:'测试未通过'}:{running:'处理中',succeeded:'已完成',invalid:'内容需检查',unknown:'调用已中断'})[c.status]}`),
        p(c.token_total===null?(c.status==='running'?'token 用量等待返回':'用量未返回，系统已保留记录，无需手工填写'):`输入 ${Number(c.tokens.input).toLocaleString('zh-CN')} + 输出 ${Number(c.tokens.output).toLocaleString('zh-CN')} = ${tokenText(Number(c.token_total))}${c.token_source==='reconciled'?' · 人工核实':' · 模型服务返回'}`,'form-note'));

      return row;
    });
    modelActions.append(actionPanel({label:'查看 token 用量',title:'课程制作用量',autoOpen:new URLSearchParams(workspacePage().query).get('usage')==='1',description:'查看课程制作、拆课和样本测试的 token 用量。',content:usageRows.length?usageRows:[p('暂无制作记录。')]}));
  }
  return { view,modelView,clear };
}
