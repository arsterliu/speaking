import { createAuthoringStudio } from './workspace-authoring-studio.js';
import { createLearningViews } from './workspace-learning.js';
import { courseStatus, courseAction, attentionStatuses, courseSteps, recoverySummary, productionHint } from './workspace-course-state.js';
import { createTokenBudgetPanel,tokenText } from './workspace-token-budget.js';
import { createDesignHelpers } from './workspace-design.js';
import { createBatchViews } from './workspace-batches.js';
import { createCourseReviewContent } from './course-review-content.js';
import { authoringGuidance } from './workspace-guidance.js';
import { reviewGroups } from './workspace-review-actions.js';
import { curriculumSummaries } from './workspace-curricula.js';
import {reviewPresentation,reviewText,reviewHandlingChoices,reviewHandlingFeedback} from './workspace-review-actions.js';

const statuses = courseStatus;
const stages = { understand:'理解材料',generate:'生成课程',review:'内容复核' };
const purposeNames = { understand:'材料理解',generate:'课程生成',review:'内容复核' };
export function createAuthoringViews(ui) {
  const learning=createLearningViews(ui),studio=createAuthoringStudio(ui);
  let closePreview=()=>{};
  const previewIds=new Map();
  const batches=createBatchViews(ui),budgetPanel=createTokenBudgetPanel(ui);
  const { el,p,button,field,form,section,heading,api,current,render,notice,dateText,publication } = ui;
  const { disclosure,confirmAction,actionPanel } = createDesignHelpers({el,p}); let poll,viewGeneration=0,currentCourse=null;
  const courseContent = createCourseReviewContent(ui);
  const validationRequests=new Map(),runningTests=new Set();let modelPurposeToOpen;
  const area = () => location.pathname === '/admin' ? 'platform' : location.pathname === '/org' ? 'org' : 'teach';
  const base = () => area() === 'platform' ? '/api/platform/authoring' : `/api/${area()}/${current().tenant.id}/authoring`;
  const materialBase = () => base().replace(/authoring$/u,'materials');
  const route = extra => {const q=new URLSearchParams(location.search);return `${location.pathname}?view=authoring${extra ?? ''}${q.get('issue')?'&issue='+q.get('issue'):''}${extra&&q.get('batch')?'&batch='+q.get('batch'):''}`;};
  const requestBody=()=>{
    let fingerprint,requestId;
    return body=>{const next=JSON.stringify(body);if(next!==fingerprint){fingerprint=next;requestId=crypto.randomUUID();}return{...body,requestId};};
  };
  const check = (label,name,checked=false) => el('label',{class:'check-field'},el('input',{type:'checkbox',name,value:'on',checked:checked?'':undefined}),el('span',{},label));
  const words = (label,name,max=2000,value='') => { const id=`text-${crypto.randomUUID()}`; return el('div',{class:'form-field'},el('label',{for:id},label),el('textarea',{id,name,rows:'4',maxlength:String(max),required:''},value)); };
  function reviewHandlingFields(){
    const note=words('修改意见（必填）','feedback',1600);
    const input=note.querySelector('textarea');input.placeholder='例如：接受其他自然的欢迎说法，不要求逐字复述；第二个场景请保留。';
    const radios=reviewHandlingChoices.map(choice=>el('input',{type:'radio',name:'reviewHandling',value:choice.value,required:''}));
    const sync=()=>{const custom=radios.some(r=>r.value==='custom'&&r.checked);note.hidden=!custom;input.required=custom;input.disabled=!custom;};
    for(const radio of radios)radio.addEventListener('change',sync);sync();
    return [el('fieldset',{class:'review-handling'},el('legend',{},'这些意见如何处理？'),...reviewHandlingChoices.map((choice,i)=>el('label',{class:'review-handling-option'},radios[i],el('span',{},el('strong',{},choice.label),p(choice.description,'form-note'))))),note,p('请选择一种处理方式。选择“填写修改意见”后，必须填写具体要求才能提交。','form-note')];
  }
  function clear(){ closePreview();learning.clear();viewGeneration++;clearInterval(poll); poll=null;batches.clear(); }
  async function view(main) {
    clear(); currentCourse=null; const query = new URLSearchParams(location.search);
    if(query.get('batchStart')||query.get('batchPlan')||query.get('batch')&&!query.get('draft')&&!query.get('job'))return batches.view(main);
    document.title='课程管理 · 开口小伙伴';

    if(query.get('issue'))main.append(el('a',{href:`${location.pathname}?view=issues&issue=${query.get('issue')}`},'← 返回关联课程问题'));
    if(query.get('course')){
      const list=await api(base());currentCourse=list.courses.find(c=>c.id===query.get('course'));
      if(!currentCourse)throw Error('这个小节不存在或当前身份无权查看。');
      currentCourse.overviewHref=route();
      if(currentCourse.jobId){const detail=el('div',{class:'course-detail'});main.append(detail);return jobView(detail,currentCourse.jobId);}
      return draftView(main,currentCourse.draftId);
    }
    if(query.get('draft')) return draftView(main,query.get('draft'));
    if(query.get('job')){const detail=el('div',{class:'course-detail'});main.append(detail);return jobView(detail,query.get('job'));}
    if(query.get('curriculum')||query.get('materialGroup')){
      const id=query.get('curriculum')??query.get('materialGroup'),plans=await api(base().replace(/authoring$/u,'authoring-batches'));
      const group=plans.groups.find(g=>(g.curriculumId??g.materialId)===id)??plans.groups.find(g=>g.materialId===id);
      if(group)return batches.plan(main,group.current.id);
      query.set('materialGroup',id);
    }else if(!query.get('selection'))return curriculumIndex(main);
    const [list,selections] = await Promise.all([api(base()),api(`${materialBase()}/selections`)]);
    const materialGroup=query.get('materialGroup');
    const entries=list.courses.filter(c=>!materialGroup||(c.curriculumId??c.materialId??c.id)===materialGroup).map(c=>({...c,href:route(`&course=${c.id}`)}));
    main.append(el('a',{href:route()},'← 返回课程管理'),heading('课程详情',entries[0]?.curriculumTitle??entries[0]?.sourceTitle??'准备课程小节','选择小节继续制作，或使用关联材料准备新的小节。'));
    const drafts=section('课程小节'),filter=el('select',{'aria-label':'小节状态'},...['全部','待处理','制作中','待预演确认','待审核','待发布','已发布'].map(x=>el('option',{value:x},x))),search=el('input',{type:'search','aria-label':'查找小节',placeholder:'搜索小节名称'}),listHost=el('div',{class:'course-list'}),count=p('','form-note');count.setAttribute('role','status');
    const group=d=>attentionStatuses.includes(d.state)?'待处理':['queued','running'].includes(d.state)?'制作中':courseStatus[d.state]??'待预演确认';
    const paint=()=>{const selected=entries.filter(d=>(!filter.value||filter.value==='全部'||group(d)===filter.value)&&`${d.title} ${d.sourceTitle??''}`.toLowerCase().includes((search.value??'').trim().toLowerCase()));count.textContent=`显示 ${selected.length} / ${entries.length} 个小节`;listHost.replaceChildren(...selected.map(d=>el('article',{class:'course-row'},el('div',{},el('h3',{},d.title),p([d.sourceTitle&&d.sourceTitle!==d.title?`材料：${d.sourceTitle}`:null,d.revision?`工作稿修订 ${d.revision}`:null,dateText(d.updatedAt)].filter(Boolean).join(' · '),'form-note')),el('span',{class:`status-chip${attentionStatuses.includes(d.state)?' needs-attention':''}`},courseStatus[d.state]??'已保存'),el('a',{class:'button-link secondary',href:d.href},d.action??courseAction(d.state)))));if(!selected.length)listHost.append(p(entries.length?'没有符合条件的课程，请调整筛选。':'还没有开始制作的课程。上传材料后，系统会先提供课程建议。'));};
    search.addEventListener('input',paint);filter.addEventListener('change',paint);drafts.append(el('div',{class:'list-tools'},search,filter),count,listHost);paint();main.append(drafts);
    if(list.writable){
      const choices=selections.filter(s=>(!materialGroup||s.materialId===materialGroup)&&s.state==='active'&&s.available!==false&&!selections.some(other=>other.materialId===s.materialId&&other.revision>s.revision)).map(s=>[s.id,`${s.title} · 第 ${s.pages.join('、')} 页 · 修订 ${s.revision}`]);
      if(choices.length){
        const bindRequest=requestBody();
        const start=form('开始制作',[field('本课材料','selectionId',{choices}),field('学生年龄或年级（选填）','ageNotes',{required:undefined,maxlength:'300',placeholder:'例如：三至四年级'}),
          field('英语基础（选填）','abilityNotes',{required:undefined,maxlength:'500',placeholder:'例如：能问答喜好，句子较短'}),field('本课重点（选填）','goal',{required:undefined,maxlength:'500',placeholder:'例如：先表达喜好，再主动问伙伴'}),
          p(`每门新课程默认分配 ${tokenText(list.defaultTokenBudget)}，管理员可在制作进度中调整。修改、复核和重试计入同一门课程。`,'form-note'),field('建议时长（分钟）','minutes',{type:'number',min:'3',max:'30',value:'10'}),p('系统会形成完整教学方案。先保存为草稿，审阅与预演后再进入后续审核。','form-note')],async data=>{
          const result=await api(base(),{method:'POST',body:bindRequest({...data,minutes:Number(data.minutes)})});location.assign(route(`&job=${result.id}`));
        }); const selected=query.get('selection');if(choices.some(c=>c[0]===selected))start.elements.selectionId.value=selected;
        const panel=actionPanel({label:'手动指定单课材料',title:'手动指定单课材料',description:'适用于已明确课程范围的情况。一般从材料库确认课程建议即可。',content:start,autoOpen:Boolean(selected)});main.append(disclosure('高级：直接使用已选页码',panel));
      }else main.append(section('先选好本课材料',p('可以选用公共材料，也可以上传图片、PDF 或粘贴文字。'),el('a',{class:'button-link secondary',href:`${location.pathname}?view=materials`},'去材料库')));
    }
  }
  async function curriculumIndex(main){
    const [list,plans]=await Promise.all([api(base()),api(base().replace(/authoring$/u,'authoring-batches'))]);
    const entries=curriculumSummaries(plans.groups,list.courses);
    const active=section('正在制作的课时'),search=el('input',{type:'search','aria-label':'搜索制作中的课时',placeholder:'搜索课时、教材或单元'}),host=el('div',{class:'course-list'});
    const paint=()=>{const rows=list.courses.filter(c=>`${c.title} ${c.sourceTitle??''}`.toLowerCase().includes(search.value.trim().toLowerCase()));host.replaceChildren(...rows.map(c=>el('article',{class:'course-row'},el('div',{},el('h3',{},c.title),p(c.sourceTitle??'','form-note')),el('span',{class:'status-chip'},courseStatus[c.state]??'已保存'),el('a',{class:'button-link',href:route(`&course=${c.id}`)},'进入工作台'))));if(!rows.length)host.append(p('暂无匹配课时，可以从材料新建课程。'));};search.addEventListener('input',paint);paint();active.append(search,host);
    main.append(heading('课程制作','继续制作课程','直接打开课时，在同一个工作台查看材料、修改和试练。'),active);


    if(list.writable)main.append(el('div',{class:'config-toolbar'},p('从上传或选用材料开始，系统会为课程整理小节建议。','form-note'),el('a',{class:'button-link',href:`${location.pathname}?view=materials&intent=create-course`},'新建课程')));
    const groupSearch=el('input',{type:'search','aria-label':'搜索课程',placeholder:'搜索课程名称'}),count=p('','form-note'),groupHost=el('div',{class:'course-list'});count.setAttribute('role','status');
    const paintGroups=()=>{
      const selected=entries.filter(c=>c.title.toLowerCase().includes((groupSearch.value??'').trim().toLowerCase()));
      count.textContent=`显示 ${selected.length} / ${entries.length} 门课程`;
      groupHost.replaceChildren(...selected.map(c=>el('article',{class:'course-row'},el('div',{},el('h3',{},el('a',{href:route(`&curriculum=${c.id}`)},c.title)),p(c.summary,'form-note')),el('span',{class:'status-chip'},c.status),el('a',{class:'button-link secondary',href:route(`&curriculum=${c.id}`)},'查看小节'))));
      if(!selected.length)groupHost.append(p(entries.length?'没有找到匹配的课程。':'还没有课程。从材料新建课程后，会在这里集中展示。'));
    };
    groupSearch.addEventListener('input',paintGroups);paintGroups();main.append(disclosure('按教材规划与批量制作',section('课程集',groupSearch,count,groupHost)));
  }
  async function jobView(main,id) {
    const mark=viewGeneration,j=await api(`${base()}/${id}`);if(mark!==viewGeneration)return;if(j.operation==='create'&&j.draftId&&['reviewable','needs_revision'].includes(j.status))return draftView(main,j.draftId);const batchId=new URLSearchParams(location.search).get('batch')??j.batchId;
    main.append(el('a',{href:currentCourse?.overviewHref??(batchId?`${location.pathname}?view=authoring&batch=${batchId}`:route())},currentCourse?.overviewHref?'← 返回课程小节':batchId?'← 返回本批课程':'← 返回课程管理'),heading('小节制作',j.title,j.sourceTitle&&j.sourceTitle!==j.title?`材料：${j.sourceTitle}`:'查看当前阶段并继续完成这节课。'),courseSteps(el,j.status));
    const info=recoverySummary(j),status=p(`${statuses[j.operation==='revise'&&j.status==='reviewable'?'candidate':j.status]} · ${stages[j.stage]}`,`status-chip${attentionStatuses.includes(j.status)?' needs-attention':''}`);status.setAttribute('role','status');
    const actionHost=section(attentionStatuses.includes(j.status)?info.title:'当前进度',status,attentionStatuses.includes(j.status)?p(info.detail):null);actionHost.classList.add('course-next-step');if(attentionStatuses.includes(j.status))actionHost.classList.add('needs-attention');if(info.saved)actionHost.append(p(info.saved));if(info.nextStep)actionHost.append(p(`下一步：${info.nextStep}`));if(info.notice)actionHost.append(p(info.notice,'muted'));main.append(actionHost);
    const progressHint=p(productionHint(j));if(['queued','running'].includes(j.status))actionHost.append(progressHint);
    const budgetReady=!j.budget||(!j.budget.unresolved&&j.budget.used<j.budget.limit);
    const writable=j.writable!==false,resumable=['needs_input','waiting_service','interrupted','failed','unknown'].includes(j.status),canUseCurrent=writable&&budgetReady&&j.models?.currentAvailable&&j.models.changed;
    if(!writable)actionHost.append(p('机构服务暂不可用，制作记录仍可查看；服务恢复后可继续。','step-note'));
    if(resumable&&j.models){
      if(!j.models.enabled)actionHost.append(p(`课程制作尚未开放。${authoringGuidance(area(),current()).modelSetup}`,'step-note'));
      if(j.models.missing.length)actionHost.append(p(`尚未测试并启用：${j.models.missing.map(x=>purposeNames[x]).join('、')}。仅保存模型配置还不能使用。`,'step-note'));
      if(!j.models.currentAvailable&&area()==='platform')actionHost.append(el('a',{href:'/admin?view=models'},'检查课程制作设置与模型服务'));
      if(canUseCurrent&&j.status!=='needs_input')actionHost.append(p('模型设置已更新。切换只影响后续步骤，已完成内容及累计 token 用量保留。','form-note'),button('使用当前模型继续',async()=>{
        if((j.retryMayInvoke||['failed','unknown'].includes(j.status))&&!await confirmAction('使用当前模型继续当前阶段？','已发出的请求可能已处理，请先核实用量；已完成阶段不会重做。','使用当前模型继续'))return;
        await api(`${base()}/${id}/resume`,{method:'POST',body:{useCurrentModels:true,retryConfirmed:j.retryMayInvoke||['failed','unknown'].includes(j.status)}});await render();
      },'secondary'));
    }
    if(!budgetReady)actionHost.append(p(j.budget.unresolved?'本次用量待核实，核实后才能继续。':'本课预算已用完，请在下方预算中调整后继续。','form-note'),area()==='platform'&&j.budget.unresolved?el('a',{href:'/admin?view=models&usage=1'},'核实课程制作用量'):null);
    if(j.status==='waiting_service')actionHost.append(p(j.status==='waiting_service'?authoringGuidance(area(),current()).blocked:authoringGuidance(area(),current()).retry,'form-note'));
    if(['queued','running'].includes(j.status)){
      actionHost.append(button('停止制作',async()=>{if(!await confirmAction('停止这次制作？','已完成阶段保留，已发出的制作请求可能仍在处理中。','停止制作'))return;await api(`${base()}/${id}/cancel`,{method:'POST',body:{}});await render();},'secondary'));
      let checking=false;
      poll=setInterval(async()=>{if(checking||mark!==viewGeneration)return;checking=true;try{const next=await api(`${base()}/${id}`);if(mark!==viewGeneration)return;status.textContent=`${statuses[next.status]} · ${stages[next.stage]}`;progressHint.textContent=productionHint(next);if(!['queued','running'].includes(next.status)){clearInterval(poll);poll=null;main.replaceChildren();await jobView(main,id);}}catch{if(mark===viewGeneration)progressHint.textContent='暂时无法获取进度，正在重新检查；已保存内容保留。';}finally{checking=false;}},2500);
    }

    if(j.status==='needs_input')actionHost.append(section('待补充信息',el('ul',{},...j.understanding.questions.map(q=>el('li',{},q))),writable?form('保存补充并继续',[words('你的补充','answers',3000),...(canUseCurrent?[check('使用当前启用的模型继续，保留已完成内容与用量','currentModels')]:[])],async data=>{await api(`${base()}/${id}/resume`,{method:'POST',body:{answers:data.answers,useCurrentModels:data.currentModels==='on'}});await render();}):null));
    const canResumeSaved=writable&&budgetReady&&(j.models?.savedAvailable||!j.understanding&&j.models?.currentAvailable&&!j.models.changed);
    if(canResumeSaved&&['waiting_service','interrupted'].includes(j.status))actionHost.append(button(j.models?.changed?'按原模型继续':'继续制作',async()=>{if(j.retryMayInvoke&&!await confirmAction('再次运行当前阶段？',`之前的请求已经发出，继续可能新增制作调用。${authoringGuidance(area(),current()).retry}`,'继续'))return;await api(`${base()}/${id}/resume`,{method:'POST',body:{retryConfirmed:j.retryMayInvoke}});await render();},'secondary'));
    if(canResumeSaved&&['failed','unknown'].includes(j.status))actionHost.append(button(info.action,async()=>{if(!await confirmAction('再次运行当前阶段？',j.status==='unknown'?'本次结果尚未确认。核实后重试会消耗 token，已保存的阶段不会重做。':'重新执行当前未完成步骤会消耗 token，已保存的阶段不会重做。','再次运行'))return;await api(`${base()}/${id}/resume`,{method:'POST',body:{retryConfirmed:true}});await render();}));
    main.append(budgetPanel(j.budget,{url:`${base()}/${id}/budget`,canManage:j.canManageBudget}));
    if(j.understanding)main.append(disclosure('已保存的材料理解',p(j.understanding.summary),...j.understanding.assumptions.map(a=>p(`教学假设：${a}`)),disclosure('查看事实与页来源',...j.understanding.facts.map(f=>p(`${f.text} · ${/^page-\d+$/u.test(f.sourceId)?'第 '+f.sourceId.slice(5)+' 页':'所选材料'} · ${{explicit:'材料明确信息',qualified:'待核对信息',simulation:'教学模拟'}[f.certainty]}`)))));
    if(j.review)main.append(disclosure('自动检查记录（可选查看）',reviewPanel(j.review)));
    if(j.draftId&&j.operation==='create')actionHost.append(el('a',{class:'button-link',href:route(`&draft=${j.draftId}${j.status==='needs_revision'&&writable?'&handoff=review':''}`)},j.status==='needs_revision'?(writable?'人工接手':'查看课程与复核意见'):'预演并确认课程'));
    if(j.operation==='revise'&&j.status==='needs_revision'){
      const content=el('div',{},p('以下意见针对本页最新修改方案，可能包含误判。请说明希望保留、修改或排除的内容；系统将沿用这个方案继续修改，不从旧工作稿重做。'),j.review?reviewPanel(j.review):null);
      if(canResumeSaved)content.append(form('提交处理意见',[...reviewHandlingFields(),p('提交后按所选方式核实或修改，使用本课制作额度，当前工作稿保持不变。','form-note')],async data=>{
        const feedback=reviewHandlingFeedback(data);
        if(!await confirmAction('提交这些处理意见？','系统将按所选方式核实或修改当前方案，使用本课制作额度。原工作稿保留，不会直接发布。','提交意见并继续'))return;
        await api(`${base()}/${id}/resume`,{method:'POST',body:{feedback,retryConfirmed:true}});await render();
      }));
      content.append(disclosure('对照当前方案',...(j.candidate?.activities??[]).map(activityCard)));
      actionHost.append(actionPanel({label:'人工接手',title:'人工接手当前方案',description:'先核对最新内容，再告诉系统如何修改。无需逐条裁决全部机器意见。',content,primary:true}));
    }
    if(j.operation==='revise'&&j.candidate){
      main.append(section('修改候选',p(j.status==='reviewable'?'自动检查已通过。请预览修改内容，确认满意后采用。':'当前课程仍使用原稿。请在上方选择人工接手或继续处理此方案。'),...j.candidate.activities.map(activityCard)));
      const differences=(j.diff??[]).map(d=>{
        const title=d.field.startsWith('activity:')?`活动 ${d.field.slice(9)}`:({title:'课程名称',description:'课程介绍',objectives:'教学目标',learnerNotes:'学生基础',assumptions:'教学假设',samples:'预演样例'})[d.field];
        const content=value=>value?.type==='dialogue'?activityCard(value):Array.isArray(value)?el('ul',{},...value.map(x=>el('li',{},typeof x==='string'?x:`${x.activityId}：${(x.inputs??[]).join(' → ')}（${x.expected}）`))):p(value??'已删除');
        const before=el('div',{},p('原稿','eyebrow'),content(d.before));
        const after=el('div',{},p('候选','eyebrow'),content(d.after));
        return el('article',{class:'authoring-diff'},el('h3',{},title),el('div',{class:'split'},before,after));
      });
      main.append(disclosure(`候选差异 · ${differences.length} 项`,...differences));
      if(writable&&j.status==='reviewable')actionHost.append(button('确认采用这次修改',async()=>{if(!await confirmAction('采用修改候选？','将形成新修订，原稿保留。已有人工审核失效，需要重新预演和审阅。','采用修改'))return;const result=await api(`${base()}/${id}/adopt`,{method:'POST',body:{revision:j.baseRevision}});location.assign(route(currentCourse?`&course=${currentCourse.id}`:`&draft=${result.draftId}`));}));
      main.append(el('a',{href:route(`&draft=${j.draftId}`)},'返回当前草稿'));
    }
    const jobChildren=[...main.children],cards=(j.candidate?.activities??[]).map(activityCard);
    const context=cards.length?cards:[section('正在准备课程内容',p(productionHint(j)),p('系统会保留当前进度。需要补充信息时，在右侧继续处理。','form-note'))];
    studio.mount(main,{key:id,title:j.title,subtitle:statuses[j.operation==='revise'&&j.status==='reviewable'?'candidate':j.status]??'制作中',activities:j.candidate?.activities??[],cards:context,assistant:[actionHost],records:jobChildren.filter(n=>n!==actionHost&&!n.matches('a,.page-heading,.course-steps')),backHref:route(),sourceURL:j.selectionId?`${materialBase()}/selections/${j.selectionId}`:null});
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
  function reviewWorkbench(d,id){
    const groups=reviewGroups(d.review,d.proposal),teaching=groups.filter(g=>!g.technical),technical=groups.filter(g=>g.technical),request=requestBody();
    const cards=teaching.map((g,index)=>{
      const related=g.activities.length>1?g.activities.map(a=>a.title).join('、'):g.activities.length?'对照本场景的角色、对话和学习目标':'未定位到具体场景，结合整课目标核对';
      const content=g.activities.length?g.activities.map(a=>el('article',{},el('h3',{},a.title),...a.package.tasks.filter(t=>g.items.some(x=>x.opinion.includes(t.id)||x.opinion.includes(t.titleZh))||!g.items.some(x=>a.package.tasks.some(t=>x.opinion.includes(t.id)||x.opinion.includes(t.titleZh)))).map(t=>el('div',{class:'review-context'},p(t.titleZh),p(`学生：${t.learnerRoleZh}；伙伴：${t.partnerRoleZh}`),p(`伙伴开场：${t.entryText}`),...t.goals.map(goal=>p(`学生表达示范：${goal.help.example}${goal.partnerReply?`；伙伴回应：${goal.partnerReply}`:''}`)))))):[el('ul',{},...d.proposal.objectives.map(x=>el('li',{},x))),p(d.proposal.description)];
      const detail=actionPanel({label:'对照内容与意见',title:`${g.topic} · 对照核实`,description:'这是机器提出的疑点，尚未经人工确认。下方展示当前工作稿，意见可能引用旧内容或存在误判。',content:[section('当前课程内容',...content),section('待核实的意见',...g.items.map(x=>p(reviewText(x.opinion))))]});
      return el('article',{class:'review-action-card'},el('h3',{},g.topic),p(related,'form-note'),p(`${g.items.length} 条相关意见。请选择修改或保留。`),detail,field(`${g.topic}：处理方式`,`decision-${index}`,{required:'',choices:[['','请选择处理方式'],['fix','需要修改这部分'],['keep','保留当前教学设计']]}));
    });
    const note=words('补充教学要求（选填）','reviewNote',1000,'');
    note.querySelector('textarea').required=false;
    const editor=form('核对并生成修改方案',[p('请为各组意见选择修改或保留；有不同处理要求时可补充说明。'),el('div',{class:'review-action-grid'},...cards),technical.length?disclosure(`系统核对事项 · ${technical.reduce((n,g)=>n+g.items.length,0)} 条`,p('这些事项由系统继续检查，不需要你逐项判断；完成前仍不能提交审核。')):null,note,p('原工作稿保留。生成后对照修改方案，确认采用，再预演和提交审核。本操作会消耗本课 token。','form-note')],async data=>{
      if(teaching.some((g,i)=>!['fix','keep'].includes(data[`decision-${i}`])))throw Error('请为各组意见选择处理方式。');
      const decisions=teaching.flatMap((g,i)=>g.items.map(x=>({issueIndex:x.index,action:data[`decision-${i}`]})));
      if(!await confirmAction('按这些处理意见生成修改方案？','将沿用本课材料、当前工作稿和复核意见，消耗本课 token。原稿保留，结果需要你确认采用。','生成修改方案'))return;
      const j=await api(base(),{method:'POST',body:request({selectionId:d.selectionId,draftId:id,revision:d.revision,reviewDecisions:decisions,feedback:`请核对当前工作稿的复核意见，修正确实影响使用的问题；保留已确定的教学范围，不机械采纳误判。${data.reviewNote?`\n补充要求：${data.reviewNote}`:''}`})});location.assign(route(currentCourse?`&course=${currentCourse.id}`:`&job=${j.id}`));
    });
    const launch=button('按当前选择生成修改方案',()=>editor.requestSubmit());
    const panel=section('处理课程复核',p('课程已经生成。请展开场景对照，指定哪些需要修改、哪些保留。'),launch,editor);panel.id='course-review-workbench';return panel;
  }
  async function draftView(main,id){
    const d=await api(`${base()}/drafts/${id}`);
    const batchId=new URLSearchParams(location.search).get('batch')??d.batchId;main.append(el('a',{href:currentCourse?.overviewHref??(batchId?`${location.pathname}?view=authoring&batch=${batchId}`:route())},currentCourse?.overviewHref?'← 返回课程小节':batchId?'← 返回本批课程':'← 返回课程管理'),heading('小节工作稿',d.proposal.title,d.review.ready?'预演当前工作稿，确认后提交审核。':'核对课程内容与处理意见，再确认采用修改。'),courseSteps(el,d.review.ready?d.approval:'needs_revision'));
    if(d.editable??d.writable){
      const request=requestBody();
      if(!d.review.ready){
        const list=await api(base());
        const latest=list.jobs.find(j=>j.operation==='revise'&&j.draftId===id&&!['adopted','canceled'].includes(j.status));
        const candidate=latest?await api(`${base()}/${latest.id}`):null;
        if(candidate&&candidate.status!=='needs_revision'){
          main.append(section(candidate.status==='reviewable'?'最新方案待人工确认':'最新方案正在处理',p(candidate.status==='reviewable'?'最新修改方案已通过机器复核，但尚未采用。下方仍是原工作稿，请先查看最新方案，确认满意后采用。':'请先打开最新方案查看进度，避免重复修改旧工作稿。'),el('a',{class:'button-link',href:route('&job='+candidate.id)},candidate.status==='reviewable'?'查看最新方案并人工确认':'打开最新修改方案')));
          main.querySelector('.course-steps')?.replaceWith(courseSteps(el,candidate.status));
        }else{
        const review=candidate?.review??d.review,proposal=candidate?.candidate??d.proposal;
        const display=reviewPresentation(review),issues=display.issues,budget=candidate?.budget??d.budget;
        const available=!budget?.unresolved&&!(budget?.used>=budget?.limit)&&(!candidate||candidate.status==='needs_revision');
        const content=el('div',{},p(candidate?'以下意见针对最新修改方案；当前工作稿尚未被替换。':'以下意见针对当前工作稿，机器判断可能有误，请结合课程内容核对。'),
          ...issues.map((issue,index)=>el('article',{class:'member'},el('h3',{},`待核对 ${index+1}`),p(issue))),
          disclosure('对照课程内容',...proposal.activities.map(activityCard)));
        if(available){const editor=form('提交处理意见',[...reviewHandlingFields(),p('提交后按所选方式核实或修改，使用本课制作额度，原工作稿保留。','form-note')],async data=>{
          const feedback=reviewHandlingFeedback(data);
          if(!await confirmAction('提交这些处理意见？','系统将按所选方式核实或修改当前课程，使用本课制作额度。原工作稿保留，不会直接发布。','提交意见并继续'))return;
          if(candidate){await api(`${base()}/${candidate.id}/resume`,{method:'POST',body:{feedback,retryConfirmed:true}});location.assign(route(`&job=${candidate.id}`));}
          else{const j=await api(base(),{method:'POST',body:request({selectionId:d.selectionId,draftId:id,revision:d.revision,feedback})});location.assign(route(currentCourse?`&course=${currentCourse.id}`:`&job=${j.id}`));}
        });content.append(editor);}
        else content.append(p(candidate&&candidate.status!=='needs_revision'?'已有修改正在处理或等待确认，请先打开最新修改方案。':'请先核实用量或调整下方预算，再提交修改意见。'));
        const panel=actionPanel({label:'人工接手',title:'人工接手：核对问题与修改意见',description:'先对照课程判断，再提交你的处理意见。此操作不会直接批准发布。',content,primary:true,autoOpen:new URLSearchParams(location.search).get('handoff')==='review'});
        main.append(section('需要人工核对',p(candidate?'已有新的修改方案。下方展示该方案的复核疑点，原工作稿保持不变。':'课程已保存。下方是机器提出的具体疑点，尚不代表全部成立。'),
              el('ol',{},...issues.map(issue=>el('li',{},issue))),issues.length?null:p('没有具体问题记录，请打开人工审核，对照课程填写意见。'),panel,
          candidate?el('a',{class:'button-link secondary',href:route(`&job=${candidate.id}`)},'打开最新修改方案'):null));        }
      }else if(d.approval==='approved')main.append(section('待发布',p('当前修订已审核通过，确认发布后才会供学生使用。'),el('a',{class:'button-link',href:`${location.pathname}?view=review&draft=${id}`},'核对并发布')));
      else main.append(previewNextStep(main,id,d));
    }
    const overview=section('课程内容',p(d.proposal.description),p(`修订 ${d.revision} · ${courseStatus[d.review.ready?d.approval:'needs_revision']??'已保存'}`,'step-note'),el('ul',{},...d.proposal.objectives.map(x=>el('li',{},x))),p(d.proposal.learnerNotes),...d.proposal.assumptions.map(x=>p(`教学假设：${x}`)));main.append(overview);main.append(!d.review.ready?disclosure('工作稿检查记录',reviewPanel(d.review,d.approval)):reviewPanel(d.review,d.approval));
    main.append(budgetPanel(d.budget,{url:`${base()}/${d.budgetJobId}/budget`,canManage:d.canManageBudget&&d.writable}));
    if(!d.review.ready&&(d.editable??d.writable))main.append(disclosure('按教学内容分别处理（可选）',reviewWorkbench(d,id)));
    if(d.returnFeedback)main.append(section('审核退回意见',p(d.returnFeedback.note),p((d.editable??d.writable)?'修改表单已带入本次意见。可以补充要求，再生成修改候选；采用后须重新预演并提交审核。':'退回意见已保留；当前工作稿只读。','form-note'),
      (d.editable??d.writable)?button('去修改课程',()=>{main.querySelector('#authoring-revision-panel>button')?.click();}):null));
    if(publication)main.append(await publication.authoringControls(d));
    const studioCards=[];for(const a of d.proposal.activities){const card=activityCard(a);studioCards.push(card);if(d.writable)card.append(button('预演这个活动',()=>openPreview(main,id,d,a),'secondary'));main.append(card);}
    main.append(courseContent.platformNote());
    const bindRequest=requestBody();
    if(d.editable??d.writable){const revisionForm=form(d.returnFeedback?'根据退回意见生成修改':'生成修改候选',[field('修改范围','targetActivity',{choices:[['','整节课程'],...d.proposal.activities.map(a=>[a.id,a.title])]}),words('希望怎样调整？','feedback',2000,d.returnFeedback?`请根据以下审核退回意见修改本课：\n${d.returnFeedback.note}`:!d.review.ready?'请核对已有复核意见，修正影响课程使用的问题；保留本课范围和正确内容。对不适用的意见，请结合原材料说明依据，不要机械扩大课程范围。':''),p('例如：把问答缩短，保留主动提问；或降低这个活动的词汇难度。未选中的活动会保留原样。','form-note')],async data=>{
      const j=await api(base(),{method:'POST',body:bindRequest({selectionId:d.selectionId,draftId:id,revision:d.revision,targetActivity:data.targetActivity||undefined,feedback:data.feedback})});location.assign(route(currentCourse?`&course=${currentCourse.id}`:`&job=${j.id}`));
    });revisionForm.id='authoring-revision-form';const panel=actionPanel({label:d.returnFeedback?'按退回意见修改':'提出修改意见',title:'修改课程工作稿',description:'生成修改候选后，查看差异并决定是否采用。',content:revisionForm,autoOpen:new URLSearchParams(location.search).get('repair')==='review'});panel.id='authoring-revision-panel';main.append(section('修改课程',p('保留当前工作稿，采用候选后再更新内容。','form-note'),panel));}
    main.append(disclosure('生成的预演样例（尚未运行）',...d.proposal.samples.map(s=>el('article',{class:'member'},p(`${d.proposal.activities.find(a=>a.id===s.activityId)?.title??'对话活动'} · ${{normal:'正常表达',negative:'否定或偏题',clarification:'澄清',help:'求助'}[s.kind]}`,'eyebrow'),p(s.inputs.join(' → ')),p(`预期：${s.expected}`,'form-note')))));
    const results=disclosure('已运行预演记录',...(d.previews.length?d.previews.map(s=>el('article',{class:'member'},p(`${d.proposal.activities.find(a=>a.id===s.activity_id)?.title??'对话活动'} · 修订 ${s.revision} · ${dateText(s.updated_at)}`),s.revision===d.revision?button('查看这次预演',()=>openPreview(main,id,d,d.proposal.activities.find(a=>a.id===s.activity_id),s.id),'secondary'):p('旧修订的预演保留，不代表当前稿已验证。','form-note'))):[p('还没有实际运行记录。')]));main.append(results);
    const children=[...main.children],revisionForm=main.querySelector('#authoring-revision-form');
    const assistant=children.filter(n=>n.matches('.section')&&(n.matches('.studio-next-step')||['待预演确认','待发布','需要人工核对','最新方案待人工确认','最新方案正在处理','审核退回意见'].includes(n.querySelector('h2')?.textContent)));
    const records=children.filter(n=>!studioCards.includes(n)&&n!==overview&&!assistant.includes(n)&&!n.matches('a,.page-heading,.course-steps')&&!(n.querySelector('#authoring-revision-panel')));
    studio.mount(main,{key:id,title:d.proposal.title,subtitle:`工作稿 ${d.revision} · ${courseStatus[d.review.ready?d.approval:'needs_revision']??'已保存'}`,activities:d.proposal.activities,cards:studioCards,assistant,records,summary:overview,revisionForm,backHref:route(),review:publication?.reviewInWorkspace?host=>publication.reviewInWorkspace(host,id):null,sourceURL:`${materialBase()}/selections/${d.selectionId}`,preview:d.writable?a=>openPreview(main,id,d,a):null});
  }
  function previewNextStep(main,id,d){
    const box=section('待预演确认');box.classList.add('studio-next-step');
    function paint(){const progress=d.previewProgress??[],done=progress.filter(a=>a.completed).length,next=progress.find(a=>!a.completed),ready=progress.length>0&&!next;
      box.replaceChildren(el('h2',{},ready?'预演已完成，请提交审核':'待预演确认'),p(`已完成 ${done} / ${d.proposal.activities.length} 个活动的全部目标预演。${next?`下一项：${next.title}。`:'请核对材料与教学内容后提交。'}`),p('预演使用学生实际练习流程，检查对话、语音与帮助。提交审核后，仍需审核通过并单独确认发布。','form-note'),button(ready?'核对并提交审核':done?'继续预演':'开始预演',()=>{if(ready){main.querySelector('[data-studio-review]')?.click();const target=main.querySelector('#course-submit-review');target?.scrollIntoView({block:'start'});target?.focus();}else openPreview(main,id,d,d.proposal.activities.find(a=>a.id===next?.id)??d.proposal.activities[0]);}));
    }
    d.refreshPreview=async()=>{const latest=await api(`${base()}/drafts/${id}`);if(box.isConnected){d.previewProgress=latest.previewProgress;d.previews=latest.previews;paint();const ready=Boolean(d.previewProgress?.length)&&d.previewProgress.every(a=>a.completed);const submit=main.querySelector('#course-submit-review button[type="submit"]');if(submit)submit.disabled=!ready;const blocker=main.querySelector('#course-preview-blocker');if(blocker)blocker.hidden=ready;}};
    paint();return box;
  }
  async function openPreview(main,id,d,a,previewId){
    closePreview();learning.clear();
    const previewKey=`${id}:${d.revision}:${a.id}`;
    previewId??=previewIds.get(previewKey)??(d.previews??[]).find(p=>p.revision===d.revision&&p.activity_id===a.id)?.id;
    const endpoint=base()+"/drafts/"+id+"/preview",root=base()+"/drafts/"+id;
    const dialog=el('dialog',{id:'authoring-preview',class:'authoring-simulation','aria-label':'学生体验仿真'});
    const coverage=p('尚未开始','form-note'),host=el('div',{class:'learning-main'});let result,closed=false;
    const finish=async()=>{closePreview();await d.refreshPreview?.();};
    closePreview=()=>{if(closed)return;closed=true;learning.clear();dialog.close();dialog.remove();};
    const feedback=p('','simulation-feedback recording-error');feedback.hidden=true;feedback.setAttribute('role','alert');
    const header=el('header',{class:'simulation-header'},el('div',{},el('h2',{},'学生体验仿真 · '+a.title),coverage,feedback),
      el('div',{class:'actions'},...(d.editable?[button('提出修改意见',async()=>{await finish();main.querySelector('#authoring-revision-panel>button')?.click();},'secondary')]:[]),button('重新开始本活动',async()=>{learning.clear();await prepare();},'secondary'),button('返回课程确认',finish,'secondary')));
    dialog.append(header,host);main.append(dialog);dialog.showModal();dialog.addEventListener('cancel',event=>{event.preventDefault();void finish();});
    function update(view){
      const v=view.simulation??{};
      coverage.textContent=(v.complete?'本活动仿真已完成。':'本活动尚未完成验证。')+
        ' 对话目标：'+(v.interaction?'已完成':'待验证')+' · 语音识别：'+(v.speechInput?'已验证':'待验证')+
        ' · 语音播放：'+(v.speechOutput?'已生成，点击再听一次试听':'待验证')+
        ' · 发音反馈：'+(v.pronunciation?'已验证':v.pronunciationRequired?'待验证':'未配置');
    }
    const routeRequest=async(path,options={})=>{
      const parts=path.split('/'),operation=parts[2];
      if(operation==='media')return api(root+'/previews/'+result.id+'/media/'+parts[3],options);
      const body=options.body??{};
      const response=await api(endpoint,{...options,method:'POST',body:{activityId:a.id,revision:d.revision,previewId:result.id,action:operation??'get',
        ...(body.revision!==undefined?{turnRevision:body.revision}:{}),...Object.fromEntries(Object.entries(body).filter(([k])=>k!=='revision'))}});
      if(operation==='access')return response;
      result=response;return response.practiceView;
    };
    async function show(){
      if(closed)return;
      host.replaceChildren();await learning.practice(host,routeRequest,result.id,false,false,{simulation:true,onView:update,onReturn:finish});
    }
    async function prepare(){
      const status=await api(endpoint);if(closed)return;
      coverage.textContent='尚未开始';feedback.hidden=true;host.classList.toggle('is-practicing',false);
      host.replaceChildren(el('h3',{},'用学生的方式完整练一次'),p('使用相同的场景、角色、麦克风、提示和完成判定。请至少录一句话，并试听伙伴语音。'),p(status.notice,'form-note'),
        p(status.pronunciation?'本次会一并验证发音反馈。':'发音反馈服务未配置，本次不会标记为已验证。','form-note'));
      const startId=crypto.randomUUID();
      if(status.ready)host.append(button('开始仿真验证',async()=>{
        result=await api(endpoint,{method:'POST',body:{activityId:a.id,revision:d.revision,confirmed:true,requestId:startId}});previewIds.set(previewKey,result.id);await show();
      }));else host.append(p(status.reason,'form-note'));
    }
    try{
      if(previewId){result=await api(endpoint,{method:'POST',body:{activityId:a.id,revision:d.revision,previewId}});previewIds.set(previewKey,result.id);
        if(closed)return;
        if(result.legacy){coverage.textContent='历史文字模拟 · 不计入当前仿真验证';host.append(p(result.notice),...(result.conversation??[]).filter(m=>m.text).map(m=>p((m.role==='user'?'学生：':'伙伴：')+m.text)),button('开始新的仿真验证',prepare));}
        else await show();
      }else await prepare();
    }catch(error){if(!closed)host.replaceChildren(p(error.message),button('返回课程确认',finish,'secondary'));}
  }
  async function modelView(main){
    clear();const config=await api('/api/platform/authoring-models'),modelBase='/api/platform/authoring-models';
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
    function purposeActions(c,use,label,reopen=false,allowTest=true){
      const pass=c.validations.some(v=>v.purpose===use&&v.passed),active=config.bindings.some(b=>b.purpose===use&&b.connection_id===c.id);
      const state=p(c.workflowTest?(allowTest?`完整流程 · ${workflowState(c)}`:`${label} · ${active?'已启用':pass?'待启用':'未启用'}`):`${label} · ${testState(c,use)}${active?' · 已启用':''}`);
      return el('div',{class:'authoring-model-action'},state,active?null:el('div',{class:'actions'},!pass&&allowTest?button(workflowRunning(c)?'测试中':'测试完整流程',()=>testWorkflow(c,use,state,reopen),'secondary'):null,pass?button(`启用${label}`,async()=>{await api(`${modelBase}/${c.id}/activate`,{method:'POST',body:{purpose:use}});await render();notice('新的课程制作将使用此模型设置，已开始的制作可选择使用当前模型继续。');}):null));
    }
    function modelForm(existing){const add=form(existing?'保存修改':'保存模型服务',[
      field('服务名称','name',{maxlength:'80',value:existing?.name??'',placeholder:'例如 通义千问 · 课程制作'}),
      field('接口协议','protocol',{choices:[['openai-compatible','OpenAI 兼容'],['anthropic','Anthropic Messages']]}),
      field('接口地址（Base URL）','baseURL',{type:'url',value:existing?.baseURL??config.environment.baseURL,maxlength:'500',hint:'填写完整服务地址，例如 https://api.example.com/v1。'}),
      field('模型名称','model',{value:existing?.model??config.environment.model,maxlength:'120'}),check('该模型支持图像输入','vision',existing?.vision),
      field('密钥来源','keySource',{choices:[...(existing?[['keep','保留已保存的密钥']]:[]),['environment','引用服务器现有密钥'],['encrypted','填写新密钥，加密保存']]}),
      field('服务器密钥引用','envRef',{choices:[['SPEAKING_TEXT_API_KEY','SPEAKING_TEXT_API_KEY'],['DASHSCOPE_API_KEY','DASHSCOPE_API_KEY'],['SPEAKING_AUTHORING_API_KEY','SPEAKING_AUTHORING_API_KEY']]}),
      field('新密钥','apiKey',{type:'password',required:undefined,autocomplete:'new-password',maxlength:'2048'}),
      p(existing?'密钥不会回填。保留密钥仅适用于相同服务地址；跨域修改需重新指定密钥。保存后重新测试并启用，历史制作仍使用原配置。':'密钥保存后不可读取。保存后测试完整流程，再为对应环节启用。','form-note')
    ],async data=>{await api(existing?`${modelBase}/${existing.id}`:modelBase,{method:existing?'PUT':'POST',body:{name:data.name,protocol:data.protocol,baseURL:data.baseURL,model:data.model,vision:data.vision==='on',...(data.keySource==='keep'?{keepCredential:true}:data.keySource==='environment'?{envRef:data.envRef}:{apiKey:data.apiKey})}});await render();notice(existing?'模型配置已修改，请重新测试并启用。历史制作和原调用记录保留。':'模型服务已保存，尚未启用。');});
    add.elements.protocol.value=existing?.protocol??config.environment.protocol;
    const refs=config.environment.keyRefs??[];
    for(const option of add.elements.envRef.options)option.disabled=!refs.includes(option.value);
    if(refs.length)add.elements.envRef.value=refs[0];add.elements.keySource.value=existing?'keep':refs.length?'environment':'encrypted';
    const keySourceChanged=()=>{
      const encrypted=add.elements.keySource.value==='encrypted',environment=add.elements.keySource.value==='environment';
      add.elements.apiKey.closest('.form-field').hidden=!encrypted;add.elements.apiKey.required=encrypted;
      add.elements.envRef.closest('.form-field').hidden=!environment;add.elements.envRef.required=environment;
    };
    add.elements.keySource.addEventListener('change',keySourceChanged);keySourceChanged();
    add.prepend(el('div',{class:'panel-stack'},button('填入 DeepSeek 多模态参数',()=>{
      add.elements.name.value='DeepSeek · 课程制作';add.elements.protocol.value='openai-compatible';add.elements.baseURL.value='https://api.deepseek.com';add.elements.model.value='deepseek-flash';add.elements.vision.checked=true;add.elements.keySource.value='encrypted';add.elements.apiKey.value='';keySourceChanged();
    },'secondary'),p('填入参数只修改当前表单。需填写 DeepSeek API Key、保存并测试完整流程，通过后为材料理解、课程生成和内容复核启用；三个环节可使用这一份配置。','form-note')));
    return add;}
    document.title='模型服务 · 平台管理';
    main.append(heading('平台模型管理','课程制作模型','添加用于理解材料、生成课程和复核内容的大模型服务。保存后测试完整流程，通过后为对应环节启用。'));
    const ready=config.policy.enabled&&['understand','generate','review'].every(purpose=>config.bindings.some(b=>b.purpose===purpose&&config.connections.some(c=>c.id===b.connection_id&&!c.revoked)));
    main.append(section(ready?'课程制作已就绪':'完成设置后即可制作课程',p(ready?'材料理解、课程生成和内容复核已启用，可以回到课程管理继续。':'添加模型服务，完成流程测试并启用三个环节，再开放课程制作。'),el('a',{class:'button-link secondary',href:'/admin?view=authoring'},'返回课程管理')));
    const policy=config.policy,modelActions=el('div',{class:'actions'}),toolbar=el('div',{class:'config-toolbar'},p('先查看运行状态，需要调整时再打开对应设置。','form-note'),modelActions);
    main.append(toolbar);
    const policyForm=form('保存制作设置',[
      check('开放课程制作','enabled',policy.enabled),
      field('每门课程默认预算（万 token）','defaultTokenBudget',{type:'number',min:'0.0001',max:'100000',step:'0.0001',value:String(policy.default_token_budget/10000)}),
      p('每门课程独立累计输入与输出 token。理解、生成、复核、修改与重试共用本课预算；不限制调用次数。修改默认值只影响新课程。','form-note'),
      p('预算在每次调用前检查，最后一次可能超出。服务未返回用量时标记待核实，核实前暂停后续调用。拆课分析单独使用一份同额预算，样本测试单独记录。','form-note'),
      disclosure('批量制作运行设置',field('每批最多课程数','batchMaxCourses',{type:'number',min:'1',max:'20',value:String(policy.batch_max_courses)}),field('同时处理请求数','batchConcurrency',{type:'number',min:'1',max:'4',value:String(policy.batch_concurrency)}),p('用于控制单批规模和运行负载，不限制累计模型调用次数。','form-note'))
    ],async data=>{await api(`${modelBase}/policy`,{method:'PUT',body:{version:policy.version,enabled:data.enabled==='on',defaultTokenBudget:Math.round(Number(data.defaultTokenBudget)*10000),batchMaxCourses:Number(data.batchMaxCourses),batchConcurrency:Number(data.batchConcurrency)}});await render();notice('制作设置已保存，已有课程预算保持原值。');});
    main.append(el('article',{class:'config-summary'},el('div',{},el('h2',{},'课程制作开关与预算'),p(`${policy.enabled?'已开放制作':'未开放制作'} · 默认每课 ${tokenText(policy.default_token_budget)}`),p('在课程制作设置中开启制作，并调整默认 token 预算。','form-note')),actionPanel({label:'课程制作设置',title:'课程制作设置',description:'开启或关闭课程制作，设置 token 预算。',content:policyForm})));
    main.append(p('推荐先接入一个同时支持文本和图片的多模态模型，材料理解、课程生成和内容复核可复用同一模型服务。纯文本模型仅读取提取出的文字；扫描页需图像能力或先补充文字 / OCR。','form-note'));
    const purposePanel=section('各环节使用的模型',el('div',{class:'config-purpose-list'},...Object.entries(purposeNames).map(([use,label])=>{
      const binding=config.bindings.find(b=>b.purpose===use),c=config.connections.find(c=>!c.revoked&&c.id===binding?.connection_id),available=config.connections.filter(c=>!c.revoked&&!c.replacedBy);
      const passed=available.filter(service=>service.validations.some(v=>v.purpose===use&&v.passed)),pending=!c&&passed.length>0,display=c??(passed.length===1?passed[0]:null);
      const actionLabel=c?'查看模型':pending?'选择并启用':'选择模型';
      const choices=available.length?available.map(service=>el('article',{class:'model-connection'},el('h3',{},service.name),p(`${service.model}${service.vision?' · 支持图像输入':''}`,'form-note'),purposeActions(service,use,label,true))):[p('尚无可用模型服务，请先添加接口地址、模型名称和密钥。'),button('添加模型服务',()=>{main.querySelector('dialog[open]')?.close();addPanel.querySelector('button').click();},'secondary')];
      return el('div',{class:'config-purpose'},el('strong',{},label),p(display?display.name:pending?'多个模型可启用':'未启用模型'),display?p(display.model,'form-note'):null,pending?p('测试通过 · 待启用','step-note'):null,actionPanel({label:actionLabel,ariaLabel:`${label}：${actionLabel}`,title:`${label}模型`,description:c?'查看当前模型及可用服务。修改配置或停用服务，请在“已添加的模型服务”中管理。':pending?'测试已通过，启用后才会用于本环节的课程制作。':'选择模型服务，测试通过后启用。',content:choices,autoOpen:openPurpose===use}));
    })),p(`学生对话当前使用 ${config.studentDialogue.model}，由部署维护人员设置。已有课程制作默认保留原模型设置，可在制作进度页选择使用当前模型继续。`,'form-note'));
    const sharedModel=ready&&new Set(config.bindings.filter(b=>Object.hasOwn(purposeNames,b.purpose)).map(b=>b.connection_id)).size===1;
    main.append(sharedModel&&!openPurpose?disclosure('按环节查看与调整模型（高级）',purposePanel):purposePanel);
    const latest=config.connections.filter(c=>!c.replacedBy),connections=section(`已添加的模型服务 · ${latest.length}`);
    for(const c of latest){const details=el('div',{class:'panel-stack'},p(`${c.protocol} · ${c.model}${c.vision?' · 支持图像输入':''}`),p(c.baseURL,'form-note'),p(c.revoked?'已停用':`密钥已配置 · ${c.credentialSource==='environment'?'服务器环境引用':'加密保存'}`,'form-note'));
      {
        const editor=actionPanel({label:'修改配置',title:`修改 ${c.name}`,description:'修改接口地址、模型或密钥后，须重新测试并启用。保存不调用模型，已有制作仍保留原配置。',content:modelForm(c)});editor.querySelector('button').hidden=true;main.append(editor);
        details.append(button('修改配置',()=>{details.closest('dialog').close();editor.querySelector('button').click();},'secondary'));
      }
      const history=[];let prior=config.connections.find(old=>old.id===c.previousId);while(prior){history.push(el('article',{class:'member'},p(prior.name),p(`${prior.protocol} · ${prior.model}`,'form-note'),p(prior.baseURL,'form-note'),p(`${dateText(prior.createdAt)} · ${prior.revoked?'已停用':'原配置保留供历史制作使用'}`,'form-note')));prior=config.connections.find(old=>old.id===prior.previousId);}
      if(history.length)details.append(disclosure('历史配置（只读）',...history));
      if(history.length&&config.bindings.some(b=>{let prior=c.previousId;while(prior){if(b.connection_id===prior)return true;prior=config.connections.find(x=>x.id===prior)?.previousId;}return false;}))details.append(p('当前仍有环节使用历史配置。新配置测试通过并启用后，才会切换对应环节；已有制作保留原设置。','form-note'));
      if(!c.revoked){
        const state=p(`完整流程 · ${workflowState(c)}`);
        details.append(state);
        if(c.workflowTest?.status!=='passed')details.append(button(workflowRunning(c)?'测试中':'测试完整流程',()=>testWorkflow(c,undefined,state,false),'secondary'));
        for(const [use,label]of Object.entries(purposeNames))details.append(purposeActions(c,use,label,false,false));
      }
      if(!c.revoked)details.append(button('停用模型服务',async()=>{if(!await confirmAction('停用这个模型服务？','新的课程制作将停止使用此服务。已有制作在下一阶段会暂停，已发出的请求可能继续处理。','停用模型服务'))return;await api(`${modelBase}/${c.id}/revoke`,{method:'POST',body:{}});await render();},'secondary'));
      connections.append(el('article',{class:'model-connection'},el('div',{class:'member-head'},el('div',{},el('h3',{},c.name),p(`${c.model}${c.vision?' · 支持图像输入':''}`,'form-note')),el('span',{class:'badge'},c.revoked?'已停用':'已保存')),p(c.workflowTest?`完整流程：${workflowState(c)}`:Object.entries(purposeNames).map(([use,label])=>`${label}：${testState(c,use)}${config.bindings.some(b=>b.purpose===use&&b.connection_id===c.id)?' · 已启用':''}`).join(' · '),'form-note'),actionPanel({label:'管理模型服务',ariaLabel:`管理${c.name}`,title:c.name,description:c.revoked?'查看已停用的服务信息，或修改配置。':'查看各环节状态、修改配置或停用服务。',content:details})));
    }
    if(!latest.length)connections.append(p('还没有添加模型服务。填写接口地址、模型名称和密钥后，先测试完整流程，再选择用于哪些课程制作环节。'));
    main.append(connections);
    const activeTests=config.connections.filter(c=>['queued','running'].includes(c.workflowTest?.status));
    if(activeTests.length){let checking=false;poll=setInterval(async()=>{if(checking)return;checking=true;try{const states=await Promise.all(activeTests.map(c=>api(`${modelBase}/workflow-tests/${c.workflowTest.id}`)));if(states.some(s=>s.passed!==null)){clear();await render();notice(states.every(s=>s.passed===true)?'模型测试通过。':'模型测试未通过。');}}catch{clear();notice('暂时无法获取测试结果，请刷新查看。');}finally{checking=false;}},2500);}
    const add=modelForm();
    addPanel=actionPanel({label:'添加模型服务',title:'添加模型服务',description:'填写大模型服务的接口地址、模型名称和密钥。保存不会发起模型调用。',content:add,primary:true});modelActions.append(addPanel);
    const usage=await api(`${modelBase}/usage`);
    const usageRows=usage.map(c=>{
      const row=el('article',{class:'member'},p(`${dateText(c.created_at)} · ${{course:'课程制作',plan:'拆课分析',test:'模型测试'}[c.budget_kind]} · ${purposeNames[c.purpose]} · ${(c.budget_kind==='test'?{running:'测试中',succeeded:'测试通过',invalid:'测试未通过',unknown:'测试未通过'}:{running:'处理中',succeeded:'已完成',invalid:'内容需检查',unknown:'结果待核实'})[c.status]}`),
        p(c.token_total===null?(c.status==='running'?'token 用量等待返回':'token 用量待核实'):`输入 ${Number(c.tokens.input).toLocaleString('zh-CN')} + 输出 ${Number(c.tokens.output).toLocaleString('zh-CN')} = ${tokenText(Number(c.token_total))}${c.token_source==='reconciled'?' · 人工核实':' · 模型服务返回'}`,'form-note'));
      if(c.token_total===null&&c.status!=='running')row.append(button('核实 token 用量',()=>{const previous=document.activeElement,panel=actionPanel({label:'核实 token 用量',title:'核实 token 用量',description:'请先在模型服务侧确认该请求的实际用量，再填写结果。核实会保留操作记录。',content:form('保存核实结果',[
        field('输入 token','input',{type:'number',min:'0',step:'1'}),field('输出 token','output',{type:'number',min:'0',step:'1'}),field('核实依据','note',{maxlength:'1000',placeholder:'例如：服务请求编号及用量记录'})
      ],async data=>{await api(`${modelBase}/usage/${c.id}/reconcile`,{method:'POST',body:{input:Number(data.input),output:Number(data.output),note:data.note}});await render();notice('用量已核实，请返回制作进度继续。');})});const launch=panel.querySelector('button');launch.hidden=true;main.append(panel);panel.querySelector('dialog').addEventListener('close',()=>{panel.remove();if(previous?.isConnected)previous.focus();},{once:true});launch.click();},'secondary'));
      return row;
    });
    modelActions.append(actionPanel({label:'查看 token 用量',title:'课程制作用量',autoOpen:new URLSearchParams(location.search).get('usage')==='1',description:'查看课程制作、拆课和样本测试的 token 用量。',content:usageRows.length?usageRows:[p('暂无制作记录。')]}));
  }
  return { view,modelView,clear };
}
