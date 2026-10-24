// Compose existing authoring controls without changing their API or permission checks.
export function createAuthoringStudio({el,p,button,api}) {
  const selections=new Map(),notes=new Map();
  function mount(root,{key,title,subtitle,activities=[],cards=[],assistant=[],records=[],summary,revisionForm,backHref,sourceURL,preview,review}) {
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
      task.replaceChildren(title,...(example?[example]:[]),el('details',{class:'disclosure studio-task-detail'},el('summary',{},'查看情境、对话与学生帮助'),body));
    }
    root.classList.add('authoring-studio');
    const header=el('header',{class:'studio-header'},el('a',{href:backHref,class:'studio-back'},'返回课程'),el('div',{},el('h1',{},title),p(subtitle??'课程制作工作台','form-note')));
    const structure=el('div',{class:'studio-structure'}),material=el('div',{class:'studio-material-list',hidden:''}),canvas=el('div',{class:'studio-canvas'}),editor=el('div',{class:'studio-editor'}),source=el('div',{class:'studio-source',hidden:''}),reviewHost=el('div',{class:'studio-review',hidden:''});
    const activityButtons=[],status=p('','form-note');status.setAttribute('role','status');
    const choose=index=>{selections.set(key,index);source.hidden=true;reviewHost.hidden=true;editor.hidden=false;cards.forEach((card,i)=>card.hidden=i!==index);activityButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));status.textContent=activities[index]?`当前活动：${activities[index].title}`:'课程制作中';};
    activities.forEach((a,i)=>{const control=button(`${i+1}. ${a.title}`,()=>choose(i),'secondary studio-activity');activityButtons.push(control);structure.append(control);});
    if(!activities.length)structure.append(p('课程准备好后，活动会出现在这里。','form-note'));
    const left=el('aside',{class:'studio-left','aria-label':'课程结构与材料'}),outlineTab=button('课程结构',()=>switchTab(false),'secondary'),sourceTab=button('材料',()=>switchTab(true),'secondary');
    function switchTab(show){if(!show){source.hidden=true;reviewHost.hidden=true;editor.hidden=false;}structure.hidden=show;material.hidden=!show;outlineTab.setAttribute('aria-pressed',String(!show));sourceTab.setAttribute('aria-pressed',String(show));}
    left.append(el('div',{class:'studio-tabs'},outlineTab,sourceTab),structure,material);switchTab(false);
    let materialLoaded=false;
    if(sourceURL)material.append(button('查看本课引用材料',async()=>{
      editor.hidden=true;reviewHost.hidden=true;source.hidden=false;
      if(materialLoaded)return;
      source.replaceChildren(p('正在读取材料…'));
      try{const saved=await api(sourceURL);if(!root.isConnected)return;source.replaceChildren(el('h2',{},saved.title),p('本课保存的材料版本','form-note'));
        for(const page of saved.pages??[]){const pageView=el('section',{class:'studio-source-page'},el('h3',{},`第 ${page.number} 页`),el('pre',{},page.text||'此页没有提取文字。'));source.append(pageView);
          if(page.previewId)pageView.append(button('查看原页',async()=>{const picture=el('div',{},p('正在读取原页…'));pageView.append(picture);try{const blob=await api(`${sourceURL.split('/selections/')[0]}/${saved.id}/preview/${page.previewId}?revision=${saved.revision}&selection=${saved.selectionId}`,{binary:true});const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('无法读取原页'));reader.readAsDataURL(blob);});if(root.isConnected)picture.replaceChildren(el('img',{src:url,alt:`${saved.title}，第 ${page.number} 页`}));}catch(error){picture.replaceChildren(p(error.message,'error'));}},'secondary'));
        }
        materialLoaded=true;
      }catch(error){source.replaceChildren(p(error.message,'error'));}
    },'secondary'));
    else material.append(p('材料来源记录在制作记录中。','form-note'));
    if(summary)structure.append(el('details',{class:'disclosure studio-summary'},el('summary',{},'整课目标与说明'),summary));
    editor.append(...cards);canvas.append(editor,source,reviewHost);
    const right=el('aside',{class:'studio-assistant','aria-label':'制作助手'},el('h2',{},'制作助手'),p('在这里处理问题、提出修改并确认采用。','form-note'),...assistant);
    if(revisionForm){
      // actionPanel normally moves the real submit into its dialog footer.
      const launcher=root.querySelector('#authoring-revision-panel');
      const submit=launcher?.querySelector('button[type="submit"]');
      if(submit){submit.removeAttribute('form');revisionForm.append(submit);}
      for(const input of revisionForm.querySelectorAll('textarea,input,select')){
        const cacheKey=`${key}:${input.name}`;if(notes.has(cacheKey))input.value=notes.get(cacheKey);
        input.addEventListener('input',()=>notes.set(cacheKey,input.value));
      }
      right.append(el('section',{class:'studio-compose'},el('h3',{},'告诉助手怎么改'),revisionForm));
      // Keep the existing focus entry used by simulation and review feedback.
      const focus=button('提出修改意见',()=>{revisionForm.scrollIntoView({block:'nearest'});revisionForm.querySelector('textarea')?.focus();},'secondary');
      const bridge=el('div',{id:'authoring-revision-panel',hidden:''},focus);
      right.append(bridge);
    }
    for(const launcher of [...right.querySelectorAll('.panel-launcher')]){
      const dialog=launcher.querySelector('dialog');if(!dialog)continue;
      const body=dialog.querySelector('.panel-body'),forms=[...body.querySelectorAll('form')];
      const submit=dialog.querySelector('.panel-footer button[type="submit"]');if(submit&&forms.length===1){submit.removeAttribute('form');forms[0].append(submit);}
      launcher.replaceWith(el('details',{class:'disclosure studio-handoff',...(new URLSearchParams(location.search).get('handoff')==='review'?{open:''}:{})},el('summary',{},launcher.querySelector('button')?.textContent??'核对课程'),...body.children));
    }
    const reviewButton=button('审核与发布',async()=>{if(review){editor.hidden=true;source.hidden=true;reviewHost.hidden=false;const controls=records.find(n=>n.id==='course-submit-review');reviewHost.replaceChildren(...(controls?[controls]:[]));try{await review(reviewHost);}catch(error){reviewHost.replaceChildren(p(error.message,'error'));}return;}extras.open=true;const target=root.querySelector('#course-submit-review');target?.scrollIntoView({block:'start'});target?.focus();},'secondary');
    reviewButton.dataset.studioReview='true';
    if(!review&&!records.some(n=>n.id==='course-submit-review')){reviewButton.disabled=true;reviewButton.title='课程工作稿生成后可审核与发布';}
    const toolbar=el('div',{class:'studio-toolbar'},status,el('div',{class:'actions'},reviewButton,...(preview?[button('学生体验',()=>preview(activities[selections.get(key)??0]),'')]:[])));
    const extras=el('details',{class:'disclosure studio-records'},el('summary',{},'检查、审核与制作记录'),el('div',{class:'studio-record-body'},...records));
    root.replaceChildren(header,toolbar,el('div',{class:'studio-layout'},left,canvas,right),extras);
    choose(Math.min(selections.get(key)??0,Math.max(cards.length-1,0)));
    // Unclassified controls must remain reachable, never silently discard a recovery action.
    const retained=new Set([header,toolbar,left,canvas,right,extras,...records,...assistant,...cards,summary]);
    for(const node of original)if(!root.contains(node)&&!retained.has(node)&&node.querySelector?.('form,button,a')&&!node.matches('.page-heading,.course-steps,a,#authoring-revision-panel')&&!node.querySelector('#authoring-revision-panel')&&!(revisionForm&&node.contains(revisionForm)))extras.lastElementChild.append(node);
  }
  return {mount};
}
