import {workspacePage,canonicalWorkspaceHref} from './workspace-routes.js';
import {createAuthoringNavigation,authoringSteps,withAuthoringReturn} from './authoring-navigation.js';
// Compose existing authoring controls without changing their API or permission checks.
import {teachingActivities,revisionScopeValue} from './course-structure.js';
export function createAuthoringStudio({el,p,button,api,noteActor,current}) {
  const selections=new Map(),activitySelections=new Map(),notes=new Map();let closeNavigation=()=>{};
  function mount(root,{key,title,subtitle,activities=[],cards=[],assistant=[],records=[],information=[],checks=[],help=[],voiceSettings,headerActions=[],reviewControls,workflow,context,summary,revisionForm,stateVersion,backHref,sourceURL,preview,review,art,artStep,previewStep,onStage,artReady=false,workflowStage=1,onActivity,revisionIndex}) {
    closeNavigation();
    const original=[...root.children];
    const progressOnly=cards.length===1&&cards[0].classList.contains('authoring-progress');
    root.classList.toggle('studio-progress-only',progressOnly);
    const query=new URLSearchParams(workspacePage().query),detail=['checks','production'].includes(query.get('details'))?query.get('details'):null;
    const href=changes=>{const q=new URLSearchParams(workspacePage().query);for(const [name,value]of Object.entries(changes))value==null?q.delete(name):q.set(name,value);return canonicalWorkspaceHref(`${workspacePage().area}?${q}`);};
    let restoring=true;
    const navigation=createAuthoringNavigation({key,actor:detail?undefined:noteActor?.(),revision:stateVersion,onLocation:()=>updateLinks()});closeNavigation=navigation.close;
    const savedLocation=navigation.read();
    if(artStep&&savedLocation.step>=0)workflowStage=savedLocation.step===2&&!artReady?1:savedLocation.step;
    const savedScene=activities.findIndex(a=>a.id===savedLocation.scene);if(savedScene>=0)selections.set(key,savedScene);
    if(savedScene>=0&&savedLocation.activity)activitySelections.set(`${key}:${savedScene}`,savedLocation.activity==='all'?null:savedLocation.activity);
    const returnHref=href({details:null}),checksHref=href({details:'checks'}),lessonInfoHref=href({details:'production'}),helpHref=href({help:'1'});
    const courseInfoHref=withAuthoringReturn(context?.curriculumId?`${workspacePage().area}?view=authoring&curriculum=${encodeURIComponent(context.curriculumId)}&section=production`:lessonInfoHref,href({details:null,returnTo:null}),workspacePage().area);
    cards.forEach((card,index)=>{const tasks=activities[index]?.package?.tasks??[];if(tasks.length)card.querySelector('.member-head')?.after(p(`学生：${[...new Set(tasks.map(t=>t.learnerRoleZh))].join('、')} · AI：${[...new Set(tasks.map(t=>t.partnerRoleZh))].join('、')}`,'studio-role'));});
    for(const card of cards)for(const task of card.querySelectorAll('.course-review-task')){
      const title=task.querySelector('h4'),example=task.querySelector('.course-review-goal .course-english');
      const scene=el('section',{class:'studio-task-scene','aria-label':'情境与人物'},el('h5',{},'情境与人物'));
      for(const node of [...task.children].filter(n=>n.matches('.course-task-context,.course-task-roles,.course-task-instruction,.course-task-transition')))scene.append(node);
      const entry=task.querySelector('.course-task-entry');
      const dialogue=el('section',{class:'studio-task-dialogue','aria-label':'对话开场'},el('h5',{},'对话开场'),...(entry?[entry]:[]));
      const goals=el('section',{class:'studio-task-goals','aria-label':'学生目标与帮助'},el('h5',{},'学生目标与帮助'),...task.querySelectorAll(':scope>.course-review-goal,:scope>.disclosure'));
      if(example)example.remove();
      const body=el('div',{class:'disclosure-body studio-task-body'},scene,dialogue,goals);
      task.replaceChildren(title,...(entry?[p(entry.textContent,'course-english studio-partner-entry')]:[]),...(example?[example]:[]),el('details',{class:'disclosure studio-task-detail'},el('summary',{},'查看情境、对话与学生帮助'),body));
    }
    root.classList.add('authoring-studio');
    root.classList.toggle('is-revision-view',!!revisionIndex);
    const header=el('header',{class:'studio-header'},el('div',{class:'studio-course-identity'},el('h1',{},title),p(subtitle??'课程制作工作台','form-note')));
    const parentTitle=context?.curriculumTitle??(context?.curriculumId?'返回课时目录':'返回课程');
    const breadcrumb=el('nav',{class:'studio-breadcrumb','aria-label':'上级页面'},el('a',{href:`${workspacePage().area}?view=authoring`},'课程制作'),el('span',{'aria-hidden':'true'},'/'),el('a',{class:'studio-back',href:backHref,title:parentTitle},parentTitle));
    const headerTools=el('div',{class:'studio-header-actions'},...(voiceSettings?[voiceSettings]:[]),...headerActions);
    if(checks.length)headerTools.append(el('a',{class:'button-link secondary studio-checks-link',href:checksHref},'检查详情'));
    const informationHost=el('section',{class:'studio-detail-content'},...information);
    if(information.length||context?.curriculumId)headerTools.append(el('a',{class:'button-link secondary studio-information-link',href:courseInfoHref},context?.curriculumId?'课程制作信息':'课时制作明细'));
    headerTools.append(el('a',{class:'button-link secondary studio-help-link',href:helpHref,target:'_blank',rel:'noopener','aria-label':'制作帮助（新页面）'},'制作帮助'));
    // One set of controls for both layouts. Only narrow screens need disclosure buttons.
    function compactToggle(container,region,id,label){
      region.id=id;
      const toggle=button(label,()=>expand(toggle.getAttribute('aria-expanded')!=='true'),'secondary studio-compact-toggle');
      toggle.setAttribute('aria-controls',id);
      function expand(open){toggle.setAttribute('aria-expanded',String(open));}
      expand(false);
      container.addEventListener('keydown',event=>{
        if(event.key!=='Escape'||toggle.getAttribute('aria-expanded')!=='true'||!toggle.getClientRects().length||event.target.closest('dialog'))return;
        event.preventDefault();event.stopPropagation();expand(false);toggle.focus();
      });
      container.append(toggle);
      return {toggle,close:()=>expand(false)};
    }
    if(headerTools.children.length){
      compactToggle(header,headerTools,'studio-tools','课时工具');
      header.append(headerTools);
    }
    function updateLinks(){
      const source=href({details:null,returnTo:null});
      headerTools.querySelector('.studio-checks-link')?.setAttribute('href',href({details:'checks'}));
      headerTools.querySelector('.studio-information-link')?.setAttribute('href',withAuthoringReturn(courseInfoHref,source,workspacePage().area));
      headerTools.querySelector('.studio-help-link')?.setAttribute('href',href({help:'1'}));
      extras?.querySelector('.studio-lesson-information-link')?.setAttribute('href',href({details:'production'}));
    }
    function saveLocation(){if(restoring||detail||!artStep)return;const i=selections.get(key)??0;navigation.save({step:authoringSteps[workflowStage],scene:activities[i]?.id,activity:activitySelections.get(`${key}:${i}`)??'all'});}
    const structure=el('div',{class:'studio-structure'}),material=el('div',{class:'studio-material-list',hidden:''}),canvas=el('div',{class:'studio-canvas'}),editor=el('div',{class:'studio-editor'}),source=el('div',{class:'studio-source',hidden:''}),reviewHost=el('div',{class:'studio-review',hidden:''});
    const artHost=el('div',{class:'studio-art',hidden:''});
    const activityButtons=[],status=p('','form-note');status.setAttribute('role','status');
    let compose,outlineMenu;
    function openRevision(){
      compose.open=true;
      compose.scrollIntoView({block:'start'});
      revisionForm.querySelector('textarea')?.focus({preventScroll:true});
    }
    const activityNodes=i=>[...cards[i].querySelectorAll('.scene-stage,.course-review-task')];
    function focusActivity(target){
      if(!target)return;
      const heading=target.querySelector('h4')??target;
      heading.setAttribute('tabindex','-1');
      target.scrollIntoView({block:'start'});
      heading.focus({preventScroll:true});
    }
    function showActivity(i,id){
      if(revisionIndex)return;
      const nodes=activityNodes(i),saved=activitySelections.has(`${key}:${i}`)?activitySelections.get(`${key}:${i}`):nodes[0]?.getAttribute('data-teaching-activity')??0,candidate=id===null?null:id??saved,selected=candidate===null||nodes.some((node,n)=>String(node.getAttribute('data-teaching-activity')??n)===String(candidate))?candidate:nodes[0]?.getAttribute('data-teaching-activity')??0;
      activitySelections.set(`${key}:${i}`,selected);
      nodes.forEach((node,n)=>{node.hidden=selected!==null&&String(selected)!==String(node.getAttribute('data-teaching-activity')??n);});
      stageButtons.forEach(b=>{if(b.dataset.scene===String(i)&&b.dataset.activity===String(selected))b.setAttribute('aria-current','location');else b.removeAttribute('aria-current');});
      const toggle=cards[i].querySelector('.studio-reading-toggle');if(toggle)toggle.textContent=selected===null?'按活动查看':'查看本课时全部内容';
      activityButtons.forEach(b=>b.setAttribute('aria-pressed',String(selected===null&&b.dataset.scene===String(i))));
      if(outlineMenu&&!progressOnly){
        const selectedItem=stageButtons.find(b=>b.getAttribute('aria-current')==='location');
        outlineMenu.toggle.textContent='目录与材料 · '+(selectedItem?.textContent??activityButtons[i]?.textContent??'课时内容');
      }
      saveLocation();
    }
    const stageButtons=[];
    const choose=index=>{selections.set(key,index);artHost.hidden=true;source.hidden=true;reviewHost.hidden=true;editor.hidden=false;cards.forEach((card,i)=>card.hidden=i!==index);activityButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));if(cards[index])showActivity(index);status.textContent=revisionIndex?'本次修改内容':activities[index]?`本课情境：${activities[index].title}`:'课程制作中';onActivity?.(activities[index]?.id);};
    activities.forEach((a,i)=>{
      const control=button(activities.length>1?`情境 ${i+1} · ${a.title}`:'本课时全部内容',()=>{
        choose(i);setStage(0);showActivity(i,null);
        if(outlineMenu?.toggle.getAttribute('aria-expanded')==='true'){outlineMenu.close();focusActivity(cards[i]);}
      },'secondary studio-activity');control.dataset.scene=String(i);activityButtons.push(control);structure.append(control);
      if(!revisionIndex&&activityNodes(i).length){
        const toggle=button('查看本课时全部内容',()=>showActivity(i,activitySelections.get(`${key}:${i}`)===null?(activityNodes(i)[0]?.getAttribute('data-teaching-activity')??0):null),'quiet-button studio-reading-toggle');
        cards[i].querySelector('.member-head')?.after(toggle);
        const roles=cards[i].querySelector('.scene-role-overview');if(roles){const details=el('details',{class:'disclosure studio-roles-summary'},el('summary',{},'查看本课人物与关系'));details.append(roles);cards[i].append(details);}
      }
      const list=el('nav',{class:'studio-teaching-activities','aria-label':`${a.title}的教学活动`});
      const contents=teachingActivities(a.package);if(!contents.length)contents.push(...(a.package?.tasks??[]).map((t,n)=>({id:n,title:t.titleZh,legacy:true})));
      for(const [n,s]of contents.entries()){
        const target=()=>s.legacy?activityNodes(i)[n]:[...cards[i].querySelectorAll('.scene-stage')].find(node=>node.getAttribute('data-teaching-activity')===s.id);
        const item=button(`活动 ${n+1} · ${s.title}`,()=>{choose(i);setStage(0);showActivity(i,s.id);outlineMenu?.close();status.textContent=`教学活动 ${n+1} · ${s.title}`;focusActivity(target());},'quiet-button studio-teaching-activity');
        item.dataset.scene=String(i);item.dataset.activity=String(s.id);
        stageButtons.push(item);list.append(item);
        if(revisionForm){
          const edit=button('修改这个活动',()=>{
            const scope=revisionForm.querySelector('[name=targetActivity]');scope.value=revisionScopeValue(a.id,s.legacy?null:s.id);scope.dispatchEvent(new Event('input',{bubbles:true}));
            const custom=revisionForm.querySelector('input[type="radio"][value="custom"]');if(custom){custom.checked=true;custom.dispatchEvent(new Event('change',{bubbles:true}));custom.dispatchEvent(new Event('input',{bubbles:true}));}
            openRevision();
          },'secondary small teaching-activity-edit');const heading=target()?.querySelector('h4');if(heading){const row=el('div',{class:'studio-activity-heading'});heading.after(row);row.append(heading,edit);}
        }
      }
      if(list.children.length)structure.append(list);
    });
    if(revisionIndex)structure.append(revisionIndex);
    else if(!activities.length)structure.append(p('课程准备好后，教学活动会出现在这里。','form-note'));
    const left=el('aside',{class:'studio-left','aria-label':'课程结构与材料'}),outlineTab=button(revisionIndex?'本次改动':'课程结构',()=>switchTab(false),'secondary'),sourceTab=button('材料',()=>switchTab(true),'secondary');
    function switchTab(show,restore=true){artHost.hidden=true;if(!show){source.hidden=true;reviewHost.hidden=true;editor.hidden=false;if(restore)setStage(workflowStage);}structure.hidden=show;material.hidden=!show;outlineTab.setAttribute('aria-pressed',String(!show));sourceTab.setAttribute('aria-pressed',String(show));}
    const tabs=el('div',{class:'studio-tabs'},outlineTab,sourceTab);
    if((activities.length||progressOnly)&&!revisionIndex){
      const contents=el('div',{class:'studio-outline-contents'},tabs,structure,material);
      outlineMenu=compactToggle(left,contents,'studio-outline',progressOnly?'进度与材料':'目录与材料');
      if(progressOnly)outlineTab.textContent='制作进度';
      left.append(contents);
    }else left.append(tabs,structure,material);
    switchTab(false,false);
    let materialLoaded=false;
    if(sourceURL)material.append(button('查看本课引用材料',async()=>{
      artHost.hidden=true;editor.hidden=true;reviewHost.hidden=true;source.hidden=false;
      if(artStep)artStep.hidden=true;if(previewStep)previewStep.hidden=true;
      if(materialLoaded)return;
      source.replaceChildren(p('正在读取材料…'));
      try{const record=await api(sourceURL),saved=record.source??record;if(!root.isConnected)return;
        if(saved.valid===false)throw Error('引用材料暂不可用，请联系课程负责人核对。');
        source.replaceChildren(el('h2',{},saved.title),p('本课保存的材料版本','form-note'));
        for(const page of saved.pages??[]){const pageView=el('section',{class:'studio-source-page'},el('h3',{},`第 ${page.number} 页`),el('pre',{},page.text||'此页没有提取文字。'));source.append(pageView);
          if(page.previewId)pageView.append(button('查看原页',async()=>{const picture=el('div',{},p('正在读取原页…'));pageView.append(picture);try{const imageURL=record.source?`${sourceURL}/preview/${page.previewId}`:`${sourceURL.split('/selections/')[0]}/${saved.id}/preview/${page.previewId}?revision=${saved.revision}&selection=${saved.selectionId}`;const blob=await api(imageURL,{binary:true});const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('无法读取原页'));reader.readAsDataURL(blob);});if(root.isConnected)picture.replaceChildren(el('img',{src:url,alt:`${saved.title}，第 ${page.number} 页`}));}catch(error){picture.replaceChildren(p(error.message,'error'));}},'secondary'));
        }
        materialLoaded=true;
      }catch(error){source.replaceChildren(p(error.message,'error'));}
    },'secondary'));
    else material.append(p('材料来源记录在制作记录中。','form-note'));
    if(summary)structure.append(el('details',{class:'disclosure studio-summary'},el('summary',{},'课时目标与说明'),summary));
    editor.append(...cards);canvas.append(editor,source,reviewHost,artHost,...(artStep?[artStep]:[]),...(previewStep?[previewStep]:[]));
    // Exceptional tasks stay visible above the work area; no permanent third column.
    const right=el('section',{class:'studio-assistant','aria-label':'需要处理的事项'},...assistant);
    right.hidden=!assistant.length;canvas.prepend(right);
    if(revisionForm){
      const storageKey=noteActor?.()?`speaking-authoring-input:${noteActor()}:${workspacePage().area}:${current?.()?.tenant?.id??'platform'}:${key}:${stateVersion??'job'}`:null;
      let saved={};try{if(storageKey)saved=JSON.parse(sessionStorage.getItem(storageKey)??'{}')??{};}catch{}
      const saveStatus=el('span',{class:'studio-note-status',role:'status'});
      function noteStatus(text){if(saveStatus.textContent!==text)saveStatus.textContent=text;}
      const persist=()=>{
        try{
          if(storageKey){
            const values={};
            for(const input of revisionForm.querySelectorAll('textarea,input,select')){
              if(input.name&&(input.type!=='radio'||input.checked))values[input.name]=input.value;
            }
            sessionStorage.setItem(storageKey,JSON.stringify(values));
            noteStatus('已暂存到此标签页，尚未提交');
            return;
          }
        }catch{ /* In-memory notes survive stage switches, but not a reload. */ }
        noteStatus('无法暂存，离开前请复制修改意见');
      };
      // actionPanel normally moves the real submit into its dialog footer.
      const launcher=root.querySelector('#authoring-revision-panel');
      const submit=launcher?.querySelector('button[type="submit"]');
      if(submit){submit.removeAttribute('form');revisionForm.append(submit);}
      for(const input of revisionForm.querySelectorAll('textarea,input,select')){
        const cacheKey=`${storageKey??`${key}:${stateVersion??'job'}`}:${input.name}`;
        if(input.type==='radio'){
          if(!notes.has(cacheKey)&&typeof saved[input.name]==='string')notes.set(cacheKey,saved[input.name]);
          if(notes.has(cacheKey))input.checked=notes.get(cacheKey)===input.value;
          input.addEventListener('input',()=>{if(input.checked)notes.set(cacheKey,input.value);persist();});
        }else{
          if(!notes.has(cacheKey)&&typeof saved[input.name]==='string')notes.set(cacheKey,saved[input.name]);
          if(notes.has(cacheKey)){
            input.value=notes.get(cacheKey);
            if(input.tagName==='TEXTAREA'&&input.value)noteStatus(saved[input.name]===input.value?'已恢复暂存意见，请核对修改范围':'无法暂存，离开前请复制修改意见');
          }
          input.addEventListener('input',()=>{notes.set(cacheKey,input.value);persist();});
        }
      }
      [...revisionForm.querySelectorAll('input[type="radio"]')].find(input=>input.checked)?.dispatchEvent(new Event('change',{bubbles:true}));
      compose=el('details',{class:'disclosure studio-compose'},el('summary',{},'处理意见并修改',saveStatus),revisionForm);canvas.append(compose);
      // Keep the existing focus entry used by simulation and review feedback.
      const focus=button('提出修改意见',()=>{
        const custom=revisionForm.querySelector('input[type="radio"][value="custom"]');
        if(custom){custom.checked=true;custom.dispatchEvent(new Event('change',{bubbles:true}));custom.dispatchEvent(new Event('input',{bubbles:true}));}
        openRevision();
      },'secondary');
      const bridge=el('div',{id:'authoring-revision-panel',hidden:''},focus);
      canvas.append(bridge);
    }
    for(const launcher of [...right.querySelectorAll('.panel-launcher')]){
      const dialog=launcher.querySelector('dialog');if(!dialog)continue;
      const body=dialog.querySelector('.panel-body'),forms=[...body.querySelectorAll('form')];
      const submit=dialog.querySelector('.panel-footer button[type="submit"]');if(submit&&forms.length===1){submit.removeAttribute('form');forms[0].append(submit);}
      launcher.replaceWith(el('details',{class:'disclosure studio-handoff',...(new URLSearchParams(workspacePage().query).get('handoff')==='review'?{open:''}:{})},el('summary',{},launcher.querySelector('button')?.textContent??'核对课程'),...body.children));
    }
    const controls=reviewControls??records.find(n=>n.id==='course-submit-review');
    let reviewLoaded=false,reviewLoading=false;
    const reviewContent=el('div',{class:'studio-review-evidence',tabindex:'-1','aria-label':'审核与发布详情'});if(controls)reviewHost.append(controls);reviewHost.append(reviewContent);
    const reviewButton=button('审核与发布',async()=>{artHost.hidden=true;editor.hidden=true;source.hidden=true;reviewHost.hidden=false;if(review&&!reviewLoaded&&!reviewLoading){reviewLoading=true;reviewContent.replaceChildren(p('正在读取审核信息…','form-note'));try{reviewContent.replaceChildren();await review(reviewContent);reviewLoaded=true;}catch(error){reviewContent.replaceChildren(p(error.message,'error'),button('重新读取审核信息',()=>reviewButton.click(),'secondary'));}finally{reviewLoading=false;}}},'secondary');
    reviewButton.dataset.studioReview='true';
    if(!review&&!controls){reviewButton.disabled=true;reviewButton.title='课程工作稿生成后可审核与发布';}
    const toolbar=el('div',{class:'studio-toolbar'},status,el('div',{class:'actions'},...(art?[button('插画与头像',async()=>{editor.hidden=true;source.hidden=true;reviewHost.hidden=true;artHost.hidden=false;await art(artHost);},'secondary')]:[]),reviewButton,...(preview?[button('学生体验',()=>preview(activities[selections.get(key)??0]),'')]:[])));
    let flow;const flowButtons=[];
    const nextStep=button('下一步：配图与声音',()=>{
      const target=['pending','approved','published'].includes(workflow?.key)||workflowStage!==0?3:1;
      setStage(target);
      flowButtons[target]?.focus({preventScroll:true});
      if(target===3)return reviewButton.click();
    },'primary');
    const actionBar=el('div',{class:'studio-actionbar','aria-label':'课时制作操作'},...(revisionForm?[button('修改课时',openRevision,'secondary')]:[]),nextStep);
    function setStage(stage){
      const changing=artStep&&!restoring&&workflowStage!==stage;
      root.dataset.workflowStage=String(stage);
      workflowStage=stage;root.classList.toggle('is-art-step',stage===1);if(artStep)artStep.hidden=stage!==1;
      root.classList.toggle('studio-focus-stage',!!artStep&&stage!==0);left.hidden=!!artStep&&stage!==0;
      const reviewPhase=['pending','approved','published'].includes(workflow?.key);
      nextStep.hidden=!artStep||(reviewPhase?stage===3:!(stage===0||stage===2&&workflow?.verification?.ready));
      nextStep.textContent=reviewPhase?({pending:'查看审核进度',approved:'查看发布条件',published:'查看发布记录'}[workflow.key]):stage===0?'下一步：配图与声音':'核对并提交审核';
      actionBar.hidden=!revisionForm&&nextStep.hidden;
      if(previewStep)previewStep.hidden=stage!==2;
      if(artStep||previewStep){editor.hidden=stage!==0;source.hidden=true;artHost.hidden=true;reviewHost.hidden=stage!==3;}
      else if(stage!==3&&!reviewHost.hidden){reviewHost.hidden=true;editor.hidden=false;}
      if(!detail)onStage?.(stage);
      if(changing){
        // A sticky button can be invoked far down the previous stage.
        if(compose)compose.open=false;
        root.scrollIntoView({block:'start'});
      }
      saveLocation();
      flowButtons.forEach((b,index)=>{b.setAttribute('aria-current',index===stage?'step':'false');b.classList.toggle('is-complete',workflow?.steps?.[index]?.complete===true);b.dataset.complete=String(workflow?.steps?.[index]?.complete===true);});
    }
    if(artStep){
      flow=el('nav',{class:'studio-flow','aria-label':'课程制作步骤'},...['课时内容','配图与声音','正式预演','审核与发布'].map((label,index)=>{
        const item=button(el('span',{},el('span',{class:'studio-flow-number'},String(index+1)),el('strong',{},label),p(['编辑与确认课程内容','确认图片，核对人物声音','按角色查看进度并完整演练','审核通过后发布课程'][index],'form-note')),()=>{
          if(index===0){choose(selections.get(key)??0);setStage(0);}
          else if(index===1){choose(selections.get(key)??0);setStage(1);artStep.querySelector('h2')?.focus();}
          else if(index===2&&artReady){choose(selections.get(key)??0);setStage(2);}
          else if(index===3){setStage(3);void reviewButton.click();}
        },'quiet-button');
        if(index===2){item.disabled=!artReady;item.title=artReady?'进入正式预演':'请先确认配图，或明确选择本课暂不配图。';}
        flowButtons.push(item);return item;
      }));
      flowButtons[3].dataset.studioReview='true';
      root.classList.add('has-art-flow');setStage(workflowStage);
    }
    const extras=el('details',{class:'disclosure studio-records'},el('summary',{},'版本与操作记录'),el('div',{class:'studio-record-body'},...records.filter(n=>n!==controls)));
    root.replaceChildren(el('div',{class:'studio-navigation'},breadcrumb,header,...(progressOnly?[]:[flow??toolbar])),el('div',{class:'studio-layout'},left,canvas),actionBar,extras);
    choose(Math.min(selections.get(key)??0,Math.max(cards.length-1,0)));
    // Unclassified controls must remain reachable, never silently discard a recovery action.
    const retained=new Set([header,toolbar,left,canvas,right,extras,...records,...information,...checks,...help,...assistant,...cards,summary,voiceSettings,controls]);
    for(const node of original)if(!root.contains(node)&&!retained.has(node)&&node.querySelector?.('form,button,a')&&!node.matches('.page-heading,.course-steps,a,#authoring-revision-panel')&&!node.querySelector('#authoring-revision-panel')&&!(revisionForm&&node.contains(revisionForm)))informationHost.append(node);
    if(informationHost.children.length&&!headerTools.querySelector('.studio-information-link'))headerTools.append(el('a',{class:'button-link secondary studio-information-link',href:courseInfoHref},context?.curriculumId?'课程制作信息':'课时制作明细'));
    if(informationHost.children.length)extras.lastElementChild.append(el('a',{class:'button-link secondary studio-lesson-information-link',href:lessonInfoHref},'查看课时制作明细'));
    if(detail){
      root.classList.add('studio-detail-page');const label=detail==='checks'?'课时检查详情':'课时制作明细';document.title=`${label} · ${title}`;
      root.replaceChildren(el('header',{class:'studio-detail-heading'},el('a',{href:returnHref},'← 返回课时工作区'),el('h1',{},label),p(title,'form-note')),
        el('nav',{class:'actions','aria-label':'相关页面'},el('a',{href:courseInfoHref},context?.curriculumId?'课程制作信息':'课时制作明细'),el('a',{href:helpHref,target:'_blank',rel:'noopener','aria-label':'制作帮助（新页面）'},'制作帮助')),
        detail==='checks'?el('section',{class:'studio-detail-content'},...checks):informationHost);
      return{isDetailPage:true};
    }
    restoring=false;setStage(workflowStage);updateLinks();navigation.restoreScroll();
    if(workflowStage===3&&(review||controls))void reviewButton.click();
    return{setStage,showReview:()=>{setStage(3);reviewButton.click();reviewContent.scrollIntoView({block:'start'});reviewContent.focus({preventScroll:true});},updateWorkflow(value){workflow=value;const suffix=(subtitle??'').split(' · ').slice(2).join(' · ');header.querySelector('.studio-course-identity>.form-note').textContent=`工作稿 ${value.revision??''} · ${value.label}${suffix?' · '+suffix:''}`;setStage(workflowStage);},showTeachingActivity(activityId,stageId){const index=activities.findIndex(a=>a.id===activityId);if(index<0)return;choose(index);setStage(0);showActivity(index,stageId);focusActivity(activityNodes(index).find(n=>n.getAttribute('data-teaching-activity')===stageId));},updateArtReady(ready){artReady=ready;if(workflow?.steps?.[1])workflow.steps[1].complete=ready;if(flowButtons[2]){flowButtons[2].disabled=!ready;flowButtons[2].title=ready?'进入正式预演':'请先确认配图，或明确选择本课暂不配图。';}setStage(workflowStage);},get activity(){return activities[selections.get(key)??0];}};
  }
  return {mount,clear(){closeNavigation();closeNavigation=()=>{};}};
}
