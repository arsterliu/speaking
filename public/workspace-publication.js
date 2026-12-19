import {workspacePage,navigateWorkspace,replaceWorkspaceState} from './workspace-routes.js';
import { createDesignHelpers } from './workspace-design.js';
import { createCourseReviewContent } from './course-review-content.js';
import {createArtImages} from './course-art-images.js';
import {courseWorkflow} from './course-workflow.js';
import {publicationMaterialMessage} from './workspace-curricula.js';

export const contentStates = { unreviewed:'编辑中',pending:'待审核',returned:'已退回',approved:'审核通过',published:'已发布',withdrawn:'已撤回',invalidated:'原审核已失效',active:'已上线',stopped:'已下线',revoked:'已强制撤销' };
export function reviewHandoff(d){
  if(d.writable===false)return '机构服务暂不可用，当前内容和审核记录仍保留。请联系机构负责人核对服务状态，恢复后继续处理。';
  if(d.state==='pending'&&!d.capabilities.review)return '已提交，等待有审核权限的人员处理。审核通过后仍需由有发布权限的人员确认上线。';
  if(d.state==='approved'&&!d.capabilities.publish)return '审核已通过，尚未上线。请由有发布权限的人员进入待发布列表，核对并发布本课时；需要调整权限时联系机构负责人。';
  return '';
}
export function publicationBlockers(d,area){
  const reasons=[];
  if(d.writable===false)reasons.push('机构服务暂不可用，请联系机构负责人恢复服务。');
  else if(!d.capabilities.publish)reasons.push('当前账号没有发布权限，请由有发布权限的人员处理。');
  if(d.publicationReadiness?.ready===false)reasons.push(publicationMaterialMessage(d.publicationReadiness));
  return reasons;
}
export function createPublicationViews(ui) {
  const {el,p,button,field,form,section,heading,api,current,render,notice,dateText}=ui;
  const {disclosure,confirmAction,actionPanel,empty}=createDesignHelpers({el,p});
  const courseContent=createCourseReviewContent(ui);
  const artImages=createArtImages(ui);
  function artPanel(d,published=false){
    const box=section('采用的课程插画',p('核对人物、场景和教学适用性。发布后固定保存这一组图片。','form-note'));
    const endpoint=published?`${base()}/publications/${d.id}/images`:`${base().replace(/content$/u,'authoring')}/drafts/${d.id}/art/assets`;
    for(const a of d.proposal?.activities??[]){const images=d.art?.activities?.[a.id];if(!images)continue;
      box.append(el('h3',{},a.title),artImages.picture(images.background,id=>api(`${endpoint}/${id}`,{binary:true}),{background:true}),el('div',{class:'art-role-picker'},...Object.entries(images.avatars??{}).map(([id,asset])=>{const r=(a.package.roles??a.package.rolePlan?.roles??[]).find(r=>r.id===id);return el('div',{class:'art-role-option'},artImages.picture(asset,id=>api(`${endpoint}/${id}`,{binary:true}),{name:r?.nameZh??id}),p(r?.nameZh??id));})));
    }
    if(!Object.keys(d.art?.activities??{}).length)box.append(p('本课暂未采用插画，练习将使用默认展示。'));
    return box;
  }
  const area=()=>workspacePage().area==='/admin'?'platform':workspacePage().area==='/org'?'org':'teach';
  const base=()=>area()==='platform'?'/api/platform/content':`/api/${area()}/${current().tenant.id}/content`;
  const route=(view='review',extra='')=>{const q=new URLSearchParams(workspacePage().query);return `${workspacePage().area}?view=${view}${extra}${['issue','batch',...(view==='review'?['status','search']:[])].filter(k=>q.get(k)).map(k=>`&${k}=${encodeURIComponent(q.get(k))}`).join('')}`;};
  const check=(label,name)=>el('label',{class:'check-field'},el('input',{type:'checkbox',name,value:'on',required:''}),el('span',{},label));
  const note=(label,name='note',required=true)=>{const id=`note-${crypto.randomUUID()}`;return el('div',{class:'form-field'},el('label',{for:id},label),el('textarea',{id,name,rows:'3',maxlength:'1000',required:required?'':undefined}));};
  function boundRequest(){let fingerprint,requestId;return body=>{const next=JSON.stringify(body);if(next!==fingerprint){fingerprint=next;requestId=crypto.randomUUID();}return{...body,requestId};};}
  const scopeLabel=()=>area()==='platform'?'公共课程 · 各机构可使用':'本机构课程 · 仅本机构可使用';
  function courseUsePanel(d){
    const info=d.publicationReadiness;if(!info)return null;
    const box=section(`发布范围：${scopeLabel()}`,p(publicationMaterialMessage(info),info.ready?'form-note':'step-note'));
    if(d.source?.valid!==false&&d.source?.pages)box.append(p(`引用材料：${d.source.title} · 修订 ${info.revision} · 第 ${d.source.pages.map(p=>p.number).join('、')} 页`,'form-note'));
    if(info.code==='course_use_required'){
      box.append(p('这里只确认本课引用内容的发布用途。整份材料的可见范围和下载权限保持不变。','form-note'));
      if(info.canConfirmCourseUse&&d.writable!==false){const request=boundRequest();box.append(actionPanel({label:'确认本课引用用途',title:'确认公共课程用途',variant:'modal',primary:true,
        description:'请核对上述材料版本和选用页面。确认仅适用于这门课，不会开放整份材料，也不会直接发布课程。',
        content:form('保存用途确认',[p(`课程：${d.proposal?.title??'当前课时'} · 修订 ${d.revision}`),p(`材料：${d.source?.title??'当前引用材料'} · 修订 ${info.revision} · 第 ${(d.source?.pages??[]).map(p=>p.number).join('、')} 页`),p(d.source?.usageNote??'请核对材料使用说明。','form-note'),check('已核对材料使用说明，确认本课选用内容可用于公共课程','confirmed')],async data=>{
          await api(`${base()}/drafts/${d.id}/confirm-use`,{method:'POST',body:request({revision:d.revision,selectionId:info.selectionId,scope:info.scope,confirmed:data.confirmed==='on'})});
          await render();notice('本课引用用途已确认，课程审核和预演记录保留。');
        })}));}else box.append(p('需由平台材料负责人确认本课引用用途。','form-note'));
    }else if(info.code==='source_unavailable')box.append(p('请由材料负责人恢复可用状态，或修改课程引用。已有审核记录保留。','form-note'),...(info.canManageMaterial?[el('a',{class:'button-link secondary',href:`${workspacePage().area}?view=materials&material=${info.materialId}`},'处理材料状态')]:[]));
    return box;
  }
  const stamp=(label)=>p(label,'step-note');
  async function view(main) {
    const query=new URLSearchParams(workspacePage().query),published=query.get('view')==='published';document.title=`${published?'发布课程':'内容审核'} · 开口小伙伴`;
    if(!query.get('draft'))main.append(heading(null,published?'课时正式版':'课时审核',published?'每个课时最多一个正式版在线，历史正式版下线保留。':'按课时核对材料、教学目标和预演，审核通过后再确认发布。'));
    if(query.get('issue'))main.append(el('a',{href:`${workspacePage().area}?view=issues&issue=${encodeURIComponent(query.get('issue'))}`},'← 返回关联课程问题'));
    if(query.get('batch'))main.append(el('a',{href:`${workspacePage().area}?view=authoring&batch=${encodeURIComponent(query.get('batch'))}`},'← 返回多课制作进度'));
    if(published&&query.get('publication'))return publicationView(main,query.get('publication'));
    if(query.get('draft'))return reviewView(main,query.get('draft'));
    if(published){const result=await api(`${base()}/publications`);main.append(p('发布新版时，原正式版自动下线。新布置使用在线正式版，已有学习记录保留原版本。','form-note'));
      const list=section('课时正式版'),groups=new Map();
      for(const item of result.items){if(!groups.has(item.draftId))groups.set(item.draftId,[]);groups.get(item.draftId).push(item);}
      for(const versions of groups.values()){
        versions.sort((a,b)=>b.revision-a.revision);const item=versions.find(v=>v.isLatest)??versions[0],history=versions.filter(v=>v.id!==item.id);
        const card=el('article',{class:'member course-publication-card'},el('div',{class:'member-head'},el('h2',{},item.title),el('span',{class:'badge'},item.sourceState==='retired'&&item.state==='active'?'来源停止新使用':contentStates[item.state])),
          p(`最新正式版 · 修订 ${item.revision} · ${item.visibility==='platform_shared'?'公共课程':'机构私有课程'} · ${dateText(item.publishedAt)}`,'form-note'),
          el('a',{href:route('published',`&publication=${item.id}`)},item.state==='active'?'查看当前正式版':'查看已下线的正式版'));
        if(history.length)card.append(disclosure(`历史正式版（已下线 · ${history.length}）`,...history.map(v=>el('div',{class:'roster-row'},p(`修订 ${v.revision} · ${contentStates[v.state]} · ${dateText(v.publishedAt)}`),el('a',{href:route('published',`&publication=${v.id}`)},'查看历史正式版')))));
        list.append(card);
      }
      if(!result.items.length){
        const state=empty('还没有已发布课时',result.capabilities.canAuthor?'完成工作稿的预演和审核后即可发布。':'课程发布后会出现在这里。需要制作新内容时，请联系机构编课人员。');
        if(result.capabilities.canAuthor)state.append(el('a',{class:'button-link secondary',href:route('authoring')},'查看课程与工作稿'));
        list.append(state);
      }
      main.append(list);return;
    }
    const filters=[['todo','待处理'],['pending','待审核'],['approved','待发布'],['returned','已退回'],['published','已发布'],['all','全部']];
    let selected=filters.some(([id])=>id===query.get('status'))?query.get('status'):'todo',search=query.get('search')??'',offset=0,sequence=0;
    const list=section('审核队列'),count=p('','form-note'),items=el('div',{class:'review-queue-items'}),pages=el('div',{class:'actions'}),tabs=el('div',{class:'review-queue-filters',role:'group','aria-label':'审核状态'});
    count.setAttribute('role','status');count.setAttribute('aria-live','polite');
    const searchInput=el('input',{type:'search',name:'search',maxlength:'100',value:search,placeholder:'输入课时名称'});
    const searchForm=form('搜索',[el('label',{},'课时名称',searchInput)],async()=>{search=searchInput.value.trim();offset=0;await load();});
    const tabButtons=filters.map(([id,label])=>{const b=button(label,async()=>{selected=id;offset=0;await load();},'secondary');b.dataset.status=id;tabs.append(b);return b;});
    list.classList.add('review-queue');
    searchForm.classList.add('queue-search');
    list.append(tabs,searchForm,count,items,pages);main.append(list);
    async function load(){
      const mine=++sequence;tabButtons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.status===selected)));
      count.classList.add('inline-loading');count.textContent='正在读取审核队列…';items.replaceChildren();pages.replaceChildren();
      const params=new URLSearchParams({status:selected,search,offset:String(offset)});
      const address=new URLSearchParams(workspacePage().query);address.set('status',selected);if(search)address.set('search',search);else address.delete('search');replaceWorkspaceState(null,'',`${workspacePage().area}?${address}`);
      try{const result=await api(`${base()}/reviews?${params}`);if(mine!==sequence||main.isConnected===false)return;
        count.textContent=`${filters.find(([id])=>id===selected)[1]} · ${result.items.length?`第 ${offset+1}–${offset+result.items.length} 项`:'0 项'}${result.hasMore?'，还有更多':''}`;
        for(const d of result.items)items.append(el('article',{class:'member'},el('div',{class:'member-head'},el('h2',{},d.title),el('span',{class:'badge'},contentStates[d.approval])),p(`修订 ${d.revision} · ${dateText(d.updated_at)}`,'form-note'),el('a',{href:route('review',`&draft=${d.id}`)},d.approval==='pending'?(result.capabilities.canReview&&result.capabilities.writable?'查看并审核':'查看审核详情'):d.approval==='approved'?(result.capabilities.canPublish&&result.capabilities.writable?'核对发布':'查看审核结果'):d.approval==='returned'?'查看退回意见':'查看记录')));
        if(!result.items.length){
          const state=empty(search?'没有匹配的课时':'当前筛选下没有课时',search?'换个名称试试，或清空搜索查看当前状态下的所有课时。':'新提交的课时会进入待审核，审核通过后进入待发布。');
          if(search)state.append(button('清空搜索',async()=>{
            searchInput.value=search='';offset=0;searchInput.focus();await load();
          }));
          else if(result.capabilities.canAuthor)state.append(el('a',{class:'button-link secondary',href:route('authoring')},'查看课程与工作稿'));
          items.append(state);
        }
        if(offset)pages.append(button('上一页',async()=>{offset=Math.max(0,offset-100);await load();},'secondary'));
        if(result.hasMore)pages.append(button('下一页',async()=>{offset+=100;await load();},'secondary'));
        return result;
      }catch(error){
        if(mine!==sequence)return;
        count.textContent='';
        items.append(el('p',{class:'error',role:'alert'},error.message),button('重新读取审核队列',()=>load(),'secondary'));
      }finally{if(mine===sequence)count.classList.toggle('inline-loading',false);}
    }
    const result=await load();
    if(area()==='org'&&result?.capabilities.manager)main.append(await permissionPanel());
  }
  function activity(a){return courseContent.activity(a);}
  async function sourcePanel(d,isPublished=false){
    const box=section('引用材料',p(`${d.source.title} · 来源修订 ${d.source.revision}`),p(d.source.usageNote));
    for(const page of d.source.pages){const row=el('article',{class:'content-source-page'},el('h3',{},`第 ${page.number} 页`));
      if(page.previewId){const blob=await api(`${base()}/${isPublished?'publications':'drafts'}/${d.id}/preview/${page.previewId}`,{binary:true});const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});row.append(el('img',{src:url,alt:`引用材料第 ${page.number} 页`,class:'content-source-image'}));}
      if(page.text)row.append(el('pre',{class:'material-candidate'},page.text));box.append(row);
    }return box;
  }
  async function reviewView(main,id,{workspace=false}={}){
    const d=await api(`${base()}/drafts/${id}`),cap=d.capabilities;
    if(!main.isConnected)return;
    const preparation=courseUsePanel(d);
    const jumpList=el('nav',{class:'review-jumps','aria-label':'核对课时'});
    const jump=(label,target)=>{
      if(!target||workspace)return;
      const focus=target.tagName==='DETAILS'?target.querySelector('summary'):target;
      focus.setAttribute('tabindex',focus===target?'-1':'0');
      jumpList.append(button(label,()=>{
        if(target.tagName==='DETAILS')target.open=true;
        target.scrollIntoView({block:'start'});
        focus.focus({preventScroll:true});
      },'secondary small'));
    };
    if(!workspace){main.append(el('a',{href:cap.review||cap.publish||cap.manage?route():route('authoring',`&draft=${id}`)},cap.review||cap.publish||cap.manage?'← 审核队列':'← 返回课时工作稿'));
      main.classList.add('review-detail');
      main.append(heading(`课时审核 · 修订 ${d.revision} · ${d.workflow?.label??contentStates[d.state]}`,d.proposal?.title??'课程记录',
        d.proposal?d.proposal.description:'引用材料不可继续使用，课程内容暂不可查看。'),jumpList);
      if(d.state==='unreviewed'){const ready=d.workflow?.key==='submit';main.append(section(ready?'预演已完成，待提交审核':'尚未提交审核',p(ready?'当前修订的必要预演已完成，请回工作稿核对并提交审核。':'请先回到课程处理未完成的准备与预演，再提交审核。'),el('a',{class:'button-link',href:route('authoring',`&draft=${id}`)},ready?'返回工作稿提交审核':'返回工作稿继续准备')));}
    }
    if(preparation&&(!workspace||!['unreviewed','returned'].includes(d.state))){preparation.classList.add('review-use');main.append(preparation);}
    const handoff=reviewHandoff(d);if(handoff)main.append(section('下一步',p(handoff,'step-note')));
    if(!d.proposal&&d.state==='pending'&&cap.review)main.append(section('来源不可用，暂不能通过审核',p('请核对材料状态，或退回编课人处理来源问题。审核记录保留；恢复来源并重新核对前，不可确认通过。','step-note')));
    if(d.state==='returned'&&d.proposal&&!workspace){
      const returned=d.reviews.find(r=>r.revision===d.revision&&r.state==='returned');
      main.append(section('审核不通过 · 已退回修改',p(returned?.decision_note??'请核对审核记录中的修改意见。'),
        p('编课人根据退回意见生成修改候选，采用后重新预演，再提交审核。原课程和本次审核记录保留。','form-note'),
        cap.edit?el('a',{class:'button-link',href:route('authoring',`&draft=${id}&repair=review`)},'按退回意见修改课程'):p('已退回编课人处理。重新提交后会再次进入审核队列。')));
    }
    if(d.proposal){if(!workspace){const objectives=section('教学目标',el('ul',{},...d.proposal.objectives.map(x=>el('li',{},x))),p(d.proposal.learnerNotes),...d.proposal.assumptions.map(x=>p(`教学假设：${x}`)));
        main.append(objectives);jump('教学目标',objectives);
        const source=await sourcePanel(d);
        main.append(source);jump('引用材料',source);
        const activities=d.proposal.activities.map(activity);
        main.append(...activities,courseContent.platformNote(),artPanel(d));
        jump('课时内容',activities[0]);}
      const evidence=d.latestReview?.previews_snapshot??[];
      const previewRecords=disclosure('提交时的预演记录',p('按记录标注核对实际验证范围；旧版文字模拟记录不代表学生体验已验证。','form-note'),...evidence.map((e,index)=>el('article',{class:'member'},el('h3',{},d.proposal.activities.find(a=>a.id===e.activityId)?.title??`预演记录 ${index+1}`),p(e.kind==='student-runtime'?'学生体验仿真 · 对话与语音已验证'+(e.verification?.pronunciation?' · 发音反馈已验证':' · 发音反馈未配置'):'历史有限文字模拟'),p(`修订 ${e.revision} · 全部目标完成 · ${dateText(e.updatedAt)}`),...e.conversation.filter(m=>m.text).map(m=>p(`${m.role==='assistant'?'伙伴':m.role==='user'?'学生':'提示'}：${m.text}`)))));
      main.append(previewRecords);jump('预演记录',previewRecords);
    }
    if(d.state==='pending'&&cap.review&&d.writable!==false){
      const request=boundRequest(),reviewId=d.latestReview.id;
      const decision=section('审核决定',p(d.proposal?'完成内容核对后，选择通过或退回；审核通过后仍需单独发布。':'当前来源不可用，可退回编课人核对处理。','form-note'),el('div',{class:'actions'},d.proposal?actionPanel({label:'审核通过',title:'审核通过',variant:'modal',primary:true,description:'确认当前修订适合发布。通过审核不会立即上线。',content:form('审核通过',[note('审核备注（选填）','note',false),check('已核对材料、必要表达、任务、帮助与反馈，已查看仿真记录与验证范围','confirmed')],async data=>{
        await api(`${base()}/drafts/${id}/decide`,{method:'POST',body:request({revision:d.revision,reviewId,decision:'approve',note:data.note||'已核对材料、必要表达、任务、帮助与反馈，确认当前修订适用。',confirmed:data.confirmed==='on'})});await render();notice('审核通过；尚未发布。');
      })}):null,actionPanel({label:'不通过，退回修改',title:'退回修改',variant:'modal',description:'写明问题和需要调整的活动，编课人可按意见修改后重新提交。',content:form('退回修改',[note('退回原因与修改要求')],async data=>{await api(`${base()}/drafts/${id}/decide`,{method:'POST',body:{requestId:crypto.randomUUID(),revision:d.revision,reviewId,decision:'return',note:data.note}});await render();notice('已退回修改；编课人可按意见修改后重新提交审核。');})})));
      decision.classList.add('review-decision');main.append(decision);jump('审核决定',decision);
    }
    if(d.state==='approved'&&cap.publish&&d.writable!==false){
      const request=boundRequest(),publish=section('确认发布',p(`当前修订 ${d.revision} · ${scopeLabel()}`),p(d.publicationReadiness?.ready===false?'审核已通过。请先处理上方引用用途或材料状态，完成后即可继续发布。':'当前发布条件已满足，请确认上线。'),p('发布后本版成为当前正式版，原正式版自动下线并进入历史。工作稿与历史记录保留。','form-note'),
        p('发布后会在后台准备固定台词的语音。优先复用预演音频，缺少的台词会产生语音合成用量。','form-note'),
        form('发布本课时当前修订',[check('确认本课时的发布范围与当前修订','confirmed')],async data=>{
        const result=await api(`${base()}/drafts/${id}/publish`,{method:'POST',body:request({revision:d.revision,reviewId:d.latestReview.id,confirmed:data.confirmed==='on',visibility:area()==='platform'?'platform_shared':'tenant_private'})});navigateWorkspace(route('published',`&publication=${result.publicationId}`));
      },{canSubmit:()=>d.publicationReadiness?.ready!==false}));
      publish.classList.add('review-decision');main.append(publish);
      if(d.publicationReadiness?.ready===false)jump('发布条件',preparation);
      else jump('确认发布',publish);
    }
    if(cap.edit&&!workspace)main.append(el('a',{class:'button-link secondary',href:route('authoring',`&draft=${id}`)},'返回课程草稿'));
    if(d.publications.length)main.append(disclosure('已发布的固定版本',...d.publications.map(p=>el('a',{class:'content-version-link',href:route('published',`&publication=${p.id}`)},`修订 ${p.revision} · ${contentStates[p.state]}`))));
    if(!workspace)main.append(historyPanel(d));
  }
  function historyPanel(info){return disclosure('审核与操作记录',...(info.reviews??[]).map(r=>el('article',{class:'member'},p(`修订 ${r.revision} · ${contentStates[r.state]} · ${dateText(r.submitted_at)}`),p(r.submission_note),r.decision_note?p(r.decision_note):null)),...(info.history??[]).map(e=>p(`${dateText(e.created_at)} · ${{'content.material_use_confirmed':'确认本课引用用途','content.submitted':'提交审核','content.withdrawn':'撤回审核','content.review_decided':'审核决定','content.published':'发布课程','content.revision_created':'创建修订','content.editors_changed':'协作范围调整'}[e.action]??'内容操作'}`,'form-note')));}
  async function authoringControls(d,{workspace=false}={}){
    const info=await api(`${base()}/drafts/${d.id}`),cap=info.capabilities,box=section('审核与发布'),information=[],headerActions=[];box.id='course-submit-review';box.tabIndex=-1;
    const blockers=publicationBlockers(info,area());
    const publicationTask=info.state==='approved'?section(`审核已通过${blockers.length?` · 发布受阻 ${blockers.length} 项`:' · 待发布'}`,
      p(`当前修订 ${d.revision} · ${scopeLabel()}`),
      ...(blockers.length?[el('ul',{},...blockers.map(reason=>el('li',{},reason)))]:[p('请核对发布范围并确认发布。')]),
      button(blockers.length?'查看发布条件':'前往确认发布',()=>d.openReview?.(),'secondary')):null;
    const status=stamp(`修订 ${d.revision} · ${d.workflow?.label??info.workflow?.label??courseWorkflow({...d,approval:info.state}).label}`);status.classList.add('workflow-status');if(!workspace||!['approved','published'].includes(info.state))box.append(status);else box.hidden=true;
    if(['unreviewed','returned'].includes(info.state)){const use=courseUsePanel(info);if(use)box.append(use);}
    const returned=info.reviews.find(r=>r.revision===d.revision&&r.state==='returned');if(returned&&!d.returnFeedback)box.append(p(returned.decision_note));
    if(['unreviewed','returned'].includes(info.state)&&cap.edit&&d.review.ready){const request=boundRequest(),ready=()=>info.publicationReadiness?.ready!==false&&Boolean(d.previewProgress?.length)&&d.previewProgress.every(a=>a.completed)&&d.artPreparation?.ready!==false&&(!d.workflow||['submit','returned'].includes(d.workflow.key));
      const blocker=el('div',{id:'course-preview-blocker',class:'course-review-blockers','aria-live':'polite'});
      const submission=el('details',{class:'disclosure course-submission-fields'},el('summary',{},'提交说明与人工核对'),p('每个完整情境须完成当前修订的全部对话目标，并验证语音识别、播放和已配置的发音反馈。系统会检查来源、结构与机器复核结果。','form-note'),form(info.state==='returned'?'核对后重新提交审核':'提交审核',[note('给审核者的说明（选填）','note',false),check('已核对实际引用材料及其使用说明','sourceConfirmed'),check('已核对适用学生和教学内容；已查看学生体验仿真记录','teachingConfirmed')],async data=>{
      await api(`${base()}/drafts/${d.id}/submit`,{method:'POST',body:request({revision:d.revision,note:data.note,sourceConfirmed:data.sourceConfirmed==='on',teachingConfirmed:data.teachingConfirmed==='on'})});await render();notice('本课时已提交审核，当前修订只读。');
    },{canSubmit:ready}));
      let wasReady;
      box.updateReadiness=()=>{
        const complete=ready(),progress=d.previewProgress??[],roles=progress.flatMap(a=>a.roles??[]),remainingRoles=roles.filter(r=>!r.completed).length,remainingScenes=progress.filter(a=>!a.completed).length;
        const artMissing=d.artPreparation?.ready===false;
        blocker.hidden=complete;
        const missing=el('ul',{class:'course-review-missing'});
        if(info.publicationReadiness?.ready===false)missing.append(el('li',{},p('引用用途或材料状态尚未确认，请在上方处理。')));
        if(artMissing)missing.append(el('li',{},p(`配图尚未确认：已明确 ${d.artPreparation.resolved} / ${d.artPreparation.total} 处。`),button('去确认配图与声音',()=>d.showArtConfirmation?d.showArtConfirmation():navigateWorkspace(route('authoring',`&draft=${d.id}`)),'secondary')));
        if(remainingRoles||remainingScenes||!progress.length)missing.append(el('li',{},p(remainingRoles?`还需完成 ${remainingRoles} 个角色预演。`:remainingScenes?`还需完成 ${remainingScenes} 个完整情境预演。`:'尚无当前修订的有效预演记录。'),button('去完成正式预演',()=>d.showPreviewOverview&&!artMissing?d.showPreviewOverview():d.showArtConfirmation?d.showArtConfirmation():navigateWorkspace(route('authoring',`&draft=${d.id}`)),'secondary')));
        blocker.replaceChildren(el('h3',{},'提交前待完成'),missing,...(!missing.children.length?[p('请先处理当前修改任务，再核对提交条件。')]:[]));
        submission.querySelector('button[type="submit"]').disabled=!complete;
        if(wasReady===undefined||complete&&!wasReady)submission.open=complete;
        wasReady=complete;
      };
      box.append(blocker,submission);box.updateReadiness();
    }
    if(info.state==='pending'&&cap.edit)box.append(button('撤回并继续修改',async()=>{if(!await confirmAction('撤回审核？','当前提交保留为撤回记录，草稿恢复编辑。','撤回审核'))return;await api(`${base()}/drafts/${d.id}/withdraw`,{method:'POST',body:{requestId:crypto.randomUUID(),revision:d.revision,note:'编写者撤回修改'}});await render();},'secondary'));
    if(info.state==='published'&&cap.edit&&!d.revisionTask){const edit=button('编辑工作稿',async()=>{if(!await confirmAction('编辑课程工作稿？','从当前内容继续修改，正式版仍保持上线。工作稿重新预演、审核并发布后，新版才替换原正式版。','开始编辑'))return;await api(`${base()}/drafts/${d.id}/revision`,{method:'POST',body:{requestId:crypto.randomUUID(),revision:d.revision}});await render();},'secondary');if(workspace)headerActions.push(edit);else box.append(edit);}
    if((cap.review||cap.publish)&&info.state!=='unreviewed'&&!workspace)box.append(el('a',{href:route('review',`&draft=${d.id}`)},'查看审核与发布记录'));
    if(info.publications.length)box.append(el('a',{href:route('published',`&publication=${info.publications[0].id}`)},'查看最近发布版'));
    if(cap.manage&&area()==='org'){
      const authors=(await api(base().replace(/content$/u,'materials')+'/authors')).filter(p=>p.enabled),controls=authors.map(a=>el('label',{class:'check-field'},el('input',{type:'checkbox',name:`editor-${a.id}`,value:'on',checked:info.editorIds?.includes(a.id)?'':undefined}),el('span',{},a.displayName)));
      if(authors.length){const collaboration=disclosure('分配协作教师',p('协作范围仅允许本机构获编课授权的教师，保存时以本次选择为准。','form-note'),form('保存协作范围',controls,async data=>{await api(`${base()}/drafts/${d.id}/editors`,{method:'POST',body:{requestId:crypto.randomUUID(),revision:d.revision,membershipIds:authors.filter(a=>data[`editor-${a.id}`]==='on').map(a=>a.id)}});notice('协作范围已保存。');}));if(workspace)information.push(collaboration);else box.append(collaboration);}
    }return workspace?{controls:box,information,headerActions,canEdit:cap.edit,publicationTask,scopeLabel:d.approval==='published'?scopeLabel():(area()==='platform'?'发布后各机构可使用':'发布后仅本机构可使用'),history:historyPanel(info),publications:info.publications}:box;
  }
  async function permissionPanel(){const people=await api(`${base()}/permissions`),box=section('教师内容权限');box.append(p('编课、审核和发布分别授权。教师可以只审核，不必同时开放编课。'));
    for(const person of people){const review=el('input',{type:'checkbox',name:'canReview',value:'on',checked:person.canReview?'':undefined}),publish=el('input',{type:'checkbox',name:'canPublish',value:'on',checked:person.canPublish?'':undefined});
      box.append(disclosure(person.displayName,form('保存权限',[el('label',{class:'check-field'},review,el('span',{},'课程审核')),el('label',{class:'check-field'},publish,el('span',{},'课程发布'))],async data=>{await api(`${base()}/permissions`,{method:'PUT',body:{requestId:crypto.randomUUID(),membershipId:person.id,canReview:data.canReview==='on',canPublish:data.canPublish==='on'}});await render();notice('审核与发布权限已更新。');})));
    }if(!people.length)box.append(p('先邀请教师加入机构，再按职责开放权限。'));return box;
  }
  function speechCheck({id,title,revision}){
    const result=el('div',{class:'speech-check-result','aria-live':'polite'});
    const url=`${base()}/publications/${id}/speech-check`;
    const refillURL=`${base()}/publications/${id}/speech-refill`;
    let timer,sequence=0;
    const active=job=>['queued','running'].includes(job?.status);
    const usage=job=>`复用 ${job.reused} 条，已合成 ${job.generated} 条，发起 ${job.calls} 次调用（${job.characters} 字符）`;
    function follow(job,version){
      if(version!==sequence)return;
      result.replaceChildren(p(job.status==='queued'?'语音准备已排队。':`正在准备语音。${usage(job)}。`),
        p('离开此页后后台会继续处理。可返回本页检查结果。','form-note'));
      timer=setTimeout(async()=>{
        if(!result.isConnected||sequence!==version)return;
        try{
          const {progress}=await api(refillURL);
          if(sequence!==version)return;
          if(active(progress))follow(progress,version);
          else await inspect();
        }catch{
          if(sequence===version)result.replaceChildren(p('进度暂时不可用，请重新检查语音。','step-note'));
        }
      },3000);
    }
    function offerRefill(plan,missing,version){
      const {reusable,calls,characters,deferred,token,available}=plan;
      const estimate=`可复用同一修订的预演语音 ${reusable} 条。本次最多合成 ${calls} 条，共 ${characters} 个输入字符。`;
      result.append(el('dl',{class:'speech-check-estimate'},
        ...[['可复用',reusable+' 条'],['最多合成',calls+' 条'],['输入字符',characters]].map(([name,value])=>
          el('div',{},el('dt',{},name),el('dd',{},String(value))))));
      if(deferred)result.append(p(available?`受单次调用上限影响，另有 ${deferred} 条需分批处理。`:
        `当前语音服务未配置，${deferred} 条暂时无法合成。`,'step-note'));
      if(!token)return;
      const cost=calls?'将把缺失的固定台词和音色发送到平台配置的语音服务，可能产生费用。实际费用以服务商账单为准。':'本次只复制已有音频，不调用合成服务。';
      const label=calls?'确认补齐语音':'确认复用语音';
      const refill=button(calls?'补齐缺失语音':'复用预演语音',async()=>{
        if(!await confirmAction(`${title} · 修订 ${revision}`,`缺少 ${missing} 条。${estimate}${cost}`,label))return;
        if(version!==sequence||!result.isConnected)return;
        const pending=++sequence;
        result.replaceChildren(p('正在提交语音准备请求…'));
        try{
          const response=await api(refillURL,{method:'POST',body:{requestId:crypto.randomUUID(),confirmed:true,token}});
          if(sequence===pending)follow({id:response.jobId,status:'queued'},pending);
        }catch(error){
          if(sequence===pending)result.replaceChildren(p(error.message||'未能确认提交结果。','step-note'),p('请重新检查语音，确认剩余缺口后再操作。'));
        }
      },'speech-refill');
      result.append(p(cost,'form-note'),refill);
    }
    async function inspect(){
      const version=++sequence;
      clearTimeout(timer);
      run.disabled=true;
      result.replaceChildren(p('正在核对发布版语音…'));
      try{
        const {cache,examples,refill,progress}=await api(url);
        if(version!==sequence)return;
        if(active(progress))return follow(progress,version);
        const message={
          unconfigured:'这个版本未保存音色配置，无法核对发布版缓存。',
          mismatch:'发布时的语音服务与当前配置不匹配，请核对平台语音设置。',
          unavailable:'暂时无法读取语音缓存，请稍后再试。'
        }[cache.status];
        if(message)result.replaceChildren(p(message,'step-note'));
        else {
          const missing=cache.total-cache.ready;
          result.replaceChildren(el('strong',{},`本机发布版固定语音已就绪 ${cache.ready} / ${cache.total} 条。`));
          if(progress?.manual){
            const state={finished:'上次补齐任务已结束',interrupted:'上次补齐中断，请核对剩余缺口和已发生的用量',stopped:'发布状态已变化，补齐已停止'};
            result.append(p(`${state[progress.status]}。${usage(progress)}。`,'form-note'));
          }
          if(missing)result.append(p(`还有 ${missing} 条未就绪。机构缓存也缺少时，学生可能需要等待合成。`,'form-note'));
          if(missing&&refill)offerRefill(refill,missing,version);
        }
        result.append(courseContent.exampleReview(examples));
      }catch(error){
        result.replaceChildren(p(error.message||'未能完成检查，请稍后重试。','step-note'));
      }finally{run.disabled=false;}
    }
    const run=button('检查语音',inspect,'secondary');
    return section('语音检查',p('核对本版本的固定台词缓存和发音参考文本。检查不会合成语音或调用模型。','form-note'),run,result);
  }
  async function publicationView(main,id){
    const d=await api(`${base()}/publications/${id}`);main.append(el('a',{href:route('published')},'← 发布课程'));
    main.append(section(d.title,stamp(`${d.isHistorical?'历史正式版':'最新正式版'} · 修订 ${d.revision} · ${contentStates[d.state]}`),p(`${d.visibility==='platform_shared'?'公共课程':'机构私有课程'} · ${dateText(d.publishedAt)}`),d.reason?p(`处理原因：${d.reason}`):null,
      p(d.isHistorical?'这是已下线的历史正式版，仅供核对，不再用于新的布置。历史学习记录仍关联原版本。':'正式版只读。要更新内容，请编辑本课程唯一的工作稿，审核发布后自动替换当前正式版。','form-note')));
    if(d.canCreateRevision)main.append(el('a',{class:'button-link secondary',href:`${workspacePage().area}?view=authoring&draft=${d.draftId}`},'打开当前工作稿'));
    if(d.isHistorical&&d.currentPublicationId)main.append(el('a',{class:'button-link',href:route('published',`&publication=${d.currentPublicationId}`)},'查看当前上线正式版'));
    if(d.assignable&&area()!=='platform'&&current()?.serviceAvailable)main.append(el('a',{class:'button-link',href:area()==='org'?'/org?view=classes':'/teach'},'选择班级并布置课时'));
    if(ui.issues)main.append(ui.issues.reportForm({publicationId:d.id,activities:d.proposal?.activities??[],recipient:d.visibility==='platform_shared'?'platform':'institution'}));
    if(d.canManage&&d.proposal&&d.state!=='revoked')main.append(speechCheck(d));
    if(d.sourceState==='retired')main.append(stamp('引用材料已停止新使用，本课不能用于新的布置；原版本和记录保留。'));
    if(d.proposal){main.append(section('固定教学目标',p(d.proposal.description),el('ul',{},...d.proposal.objectives.map(x=>el('li',{},x)))));for(const a of d.proposal.activities)main.append(activity(a));main.append(courseContent.platformNote(),artPanel(d,true),await sourcePanel(d,true));}
    else main.append(p('该版本已撤销或引用来源不可使用；保留版本及处置记录。来源撤销后，可选用有效材料制作新草稿。','step-note'));
    if(d.canManage&&d.state!=='revoked'){
      for(const [action,label,explanation]of [...(d.state==='active'?[['stop','下线当前正式版','停止新的布置，保留原发布快照和历史记录。']]:d.canRestore?[['restore','重新上线当前正式版','重新核对来源，恢复这门课程最新正式版的使用。']]:[]),['revoke','强制撤销','阻断该版本后续使用，保留历史和原因。撤销后须发布经审核的新修订。']])main.append(disclosure(label,form(label,[note('处理原因','reason')],async data=>{if(!await confirmAction(`${label}？`,explanation,label))return;await api(`${base()}/publications/${id}/state`,{method:'POST',body:{requestId:crypto.randomUUID(),version:d.version,action,reason:data.reason,confirmed:true}});await render();notice('正式版状态已更新。');})));
    }
    if(d.history?.some(v=>v.id!==d.id))main.append(disclosure('历史正式版（已下线）',...d.history.filter(v=>v.id!==d.id).map(v=>el('div',{class:'roster-row'},p(`修订 ${v.revision} · ${contentStates[v.state]}`),el('a',{href:route('published',`&publication=${v.id}`)},'查看历史正式版')))));
  }
  return { view,authoringControls,reviewInWorkspace:reviewView };
}
