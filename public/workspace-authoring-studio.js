// Compose existing authoring controls without changing their API or permission checks.
export function createAuthoringStudio({el,p,button,api}) {
  const selections=new Map(),notes=new Map();
  function mount(root,{key,title,subtitle,activities=[],cards=[],assistant=[],records=[],summary,revisionForm,backHref,sourceURL,preview,review,art,artStep,artReady=false,workflowStage=1,onActivity}) {
    const original=[...root.children];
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
    const header=el('header',{class:'studio-header'},el('a',{href:backHref,class:'studio-back'},'返回课程'),el('div',{},el('h1',{},title),p(subtitle??'课程制作工作台','form-note')));
    const structure=el('div',{class:'studio-structure'}),material=el('div',{class:'studio-material-list',hidden:''}),canvas=el('div',{class:'studio-canvas'}),editor=el('div',{class:'studio-editor'}),source=el('div',{class:'studio-source',hidden:''}),reviewHost=el('div',{class:'studio-review',hidden:''});
    const artHost=el('div',{class:'studio-art',hidden:''});
    const activityButtons=[],status=p('','form-note');status.setAttribute('role','status');
    const choose=index=>{selections.set(key,index);artHost.hidden=true;source.hidden=true;reviewHost.hidden=true;editor.hidden=false;cards.forEach((card,i)=>card.hidden=i!==index);activityButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));status.textContent=activities[index]?`当前活动：${activities[index].title}`:'课程制作中';onActivity?.(activities[index]?.id);};
    activities.forEach((a,i)=>{const control=button(`${i+1}. ${a.title}`,()=>choose(i),'secondary studio-activity');activityButtons.push(control);structure.append(control);});
    if(!activities.length)structure.append(p('课程准备好后，活动会出现在这里。','form-note'));
    const left=el('aside',{class:'studio-left','aria-label':'课程结构与材料'}),outlineTab=button('课程结构',()=>switchTab(false),'secondary'),sourceTab=button('材料',()=>switchTab(true),'secondary');
    function switchTab(show){artHost.hidden=true;if(!show){source.hidden=true;reviewHost.hidden=true;editor.hidden=false;}structure.hidden=show;material.hidden=!show;outlineTab.setAttribute('aria-pressed',String(!show));sourceTab.setAttribute('aria-pressed',String(show));}
    left.append(el('div',{class:'studio-tabs'},outlineTab,sourceTab),structure,material);switchTab(false);
    let materialLoaded=false;
    if(sourceURL)material.append(button('查看本课引用材料',async()=>{
      artHost.hidden=true;editor.hidden=true;reviewHost.hidden=true;source.hidden=false;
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
    if(summary)structure.append(el('details',{class:'disclosure studio-summary'},el('summary',{},'整课目标与说明'),summary));
    editor.append(...cards);canvas.append(editor,source,reviewHost,artHost);
    const right=el('aside',{class:'studio-assistant','aria-label':'制作助手'},el('h2',{},'制作助手'),p('在这里处理问题、提出修改并确认采用。','form-note'),...assistant);
    if(revisionForm){
      // actionPanel normally moves the real submit into its dialog footer.
      const launcher=root.querySelector('#authoring-revision-panel');
      const submit=launcher?.querySelector('button[type="submit"]');
      if(submit){submit.removeAttribute('form');revisionForm.append(submit);}
      for(const input of revisionForm.querySelectorAll('textarea,input,select')){
        const cacheKey=`${key}:${input.name}`;
        if(input.type==='radio'){
          if(notes.has(cacheKey))input.checked=notes.get(cacheKey)===input.value;
          input.addEventListener('input',()=>{if(input.checked)notes.set(cacheKey,input.value);});
        }else{
          if(notes.has(cacheKey))input.value=notes.get(cacheKey);
          input.addEventListener('input',()=>notes.set(cacheKey,input.value));
        }
      }
      [...revisionForm.querySelectorAll('input[type="radio"]')].find(input=>input.checked)?.dispatchEvent(new Event('change',{bubbles:true}));
      right.append(el('section',{class:'studio-compose'},el('h3',{},'处理意见并修改'),revisionForm));
      // Keep the existing focus entry used by simulation and review feedback.
      const focus=button('提出修改意见',()=>{
        const custom=revisionForm.querySelector('input[type="radio"][value="custom"]');
        if(custom){custom.checked=true;custom.dispatchEvent(new Event('change',{bubbles:true}));custom.dispatchEvent(new Event('input',{bubbles:true}));}
        revisionForm.scrollIntoView({block:'nearest'});revisionForm.querySelector('textarea')?.focus();
      },'secondary');
      const bridge=el('div',{id:'authoring-revision-panel',hidden:''},focus);
      right.append(bridge);
    }
    for(const launcher of [...right.querySelectorAll('.panel-launcher')]){
      const dialog=launcher.querySelector('dialog');if(!dialog)continue;
      const body=dialog.querySelector('.panel-body'),forms=[...body.querySelectorAll('form')];
      const submit=dialog.querySelector('.panel-footer button[type="submit"]');if(submit&&forms.length===1){submit.removeAttribute('form');forms[0].append(submit);}
      launcher.replaceWith(el('details',{class:'disclosure studio-handoff',...(new URLSearchParams(location.search).get('handoff')==='review'?{open:''}:{})},el('summary',{},launcher.querySelector('button')?.textContent??'核对课程'),...body.children));
    }
    const reviewButton=button('审核与发布',async()=>{artHost.hidden=true;if(review){editor.hidden=true;source.hidden=true;reviewHost.hidden=false;const controls=records.find(n=>n.id==='course-submit-review');reviewHost.replaceChildren(...(controls?[controls]:[]));try{await review(reviewHost);}catch(error){reviewHost.replaceChildren(p(error.message,'error'));}return;}extras.open=true;const target=root.querySelector('#course-submit-review');target?.scrollIntoView({block:'start'});target?.focus();},'secondary');
    reviewButton.dataset.studioReview='true';
    if(!review&&!records.some(n=>n.id==='course-submit-review')){reviewButton.disabled=true;reviewButton.title='课程工作稿生成后可审核与发布';}
    const toolbar=el('div',{class:'studio-toolbar'},status,el('div',{class:'actions'},...(art?[button('插画与头像',async()=>{editor.hidden=true;source.hidden=true;reviewHost.hidden=true;artHost.hidden=false;await art(artHost);},'secondary')]:[]),reviewButton,...(preview?[button('学生体验',()=>preview(activities[selections.get(key)??0]),'')]:[])));
    let flow;const flowButtons=[];
    function setStage(stage){
      workflowStage=stage;root.classList.toggle('is-art-step',stage===1);if(artStep)artStep.hidden=stage!==1;
      if(artStep)header.querySelector('.form-note').textContent=`${(subtitle??'工作稿').split(' · ')[0]} · ${['课程内容',artReady?'配图已确认':'待确认配图','待正式预演','审核与发布'][stage]}`;
      flowButtons.forEach((b,index)=>{b.setAttribute('aria-current',index===stage?'step':'false');b.classList.toggle('is-complete',index<stage);});
    }
    if(artStep){
      const tools=el('div',{class:'studio-assistant-tools'},...right.children);right.replaceChildren(artStep,tools);
      flow=el('nav',{class:'studio-flow','aria-label':'课程制作步骤'},...['课程内容','配图确认','正式预演','审核与发布'].map((label,index)=>{
        const item=button(el('span',{},el('span',{class:'studio-flow-number'},String(index+1)),el('strong',{},label),p(['编辑与确认课程内容','确认本课的场景与人物配图','按正式流程完整演练','审核通过后发布课程'][index],'form-note')),()=>{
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
    const extras=el('details',{class:'disclosure studio-records'},el('summary',{},'检查、审核与制作记录'),el('div',{class:'studio-record-body'},...records));
    root.replaceChildren(header,flow??toolbar,el('div',{class:'studio-layout'},left,canvas,right),extras);
    choose(Math.min(selections.get(key)??0,Math.max(cards.length-1,0)));
    // Unclassified controls must remain reachable, never silently discard a recovery action.
    const retained=new Set([header,toolbar,left,canvas,right,extras,...records,...assistant,...cards,summary]);
    for(const node of original)if(!root.contains(node)&&!retained.has(node)&&node.querySelector?.('form,button,a')&&!node.matches('.page-heading,.course-steps,a,#authoring-revision-panel')&&!node.querySelector('#authoring-revision-panel')&&!(revisionForm&&node.contains(revisionForm)))extras.lastElementChild.append(node);
    return{setStage,updateArtReady(ready){artReady=ready;if(flowButtons[2]){flowButtons[2].disabled=!ready;flowButtons[2].title=ready?'进入正式预演':'请先确认配图，或明确选择本课暂不配图。';}if(workflowStage===1)setStage(1);},get activity(){return activities[selections.get(key)??0];}};
  }
  return {mount};
}
