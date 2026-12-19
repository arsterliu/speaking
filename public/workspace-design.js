import { accountGuidance } from './workspace-guidance.js';
export function recordingStatus(auth) {
  return ({active:'已授权',not_recorded:'尚未授权',expired:'授权已到期',revoked:'已停止授权',superseded:'需要重新确认',outdated:'需要重新确认'})[auth.status]??'请核对授权状态';
}
// Presentation helpers only. Authorization stays in the workspace API.
export function singleWorkspace(context) {
  // Selecting an institution is forbidden until the initial password is changed.
  if(context.mustChangePassword)return {tenantId:null,path:'/account'};
  if(context.guardianLinks?.length)return !context.isPlatformAdmin&&context.memberships.length===0?{tenantId:null,path:'/learn?view=children'}:null;
  if (context.isPlatformAdmin || context.memberships.length !== 1) return null;
  const access = context.memberships[0], roles = access.membership.roles;
  const paths = [roles.some(r => ['org_owner','org_admin'].includes(r)) && '/org', roles.includes('teacher') && '/teach', roles.includes('student') && '/learn'].filter(Boolean);
  return paths.length === 1 ? { tenantId: access.tenant.id, path: paths[0]==='/learn'?'/learn':`/workspaces?area=${paths[0].slice(1)}` } : null;
}

// Shared learning pages keep the student shell even when no institution is selected.
// Mixed-role accounts continue to use the workspace picker.
export function usesLearningShell(context,path) {
  return path==='/learn' || ['/account','/workspaces'].includes(path)
    && !context.isPlatformAdmin && (context.memberships.length>0||context.guardianLinks?.length>0)
    && context.memberships.every(access=>access.membership.roles.length===1&&access.membership.roles[0]==='student');
}

export function pageRecovery(error={}, {context={},path='/workspaces'}={}) {
  if(error.status===403)return {title:'当前账号无法查看这个页面',detail:context.isPlatformAdmin&&['/org','/teach','/learn'].includes(path)?'请确认当前机构是否授予了所需身份。平台管理员身份不会自动获得机构教学权限。':`请返回工作台核对可用身份与功能。${accountGuidance(context).help}`,retry:false};
  if(error.status===404)return {title:'这项内容暂不可用',detail:context.isPlatformAdmin&&path==='/admin'?'内容可能已撤回，或不属于平台管理范围。请返回平台工作台查看。':'内容可能已收回，或不属于当前访问范围。请返回工作台查看最新安排。',retry:false};
  if(error.code==='TENANT_SELECTION_CHANGED')return {title:'当前机构已切换',detail:'请重新打开页面，确认机构后继续。',retry:true};
  return {title:'暂时无法打开页面',detail:error.message||'连接出了点问题，请稍后重新打开。',retry:true};
}

export function createDesignHelpers({el,p}) {
  const empty=(title,detail)=>el('div',{class:'empty'},el('h3',{},title),p(detail));
  const disclosure = (title,...children) => el('details',{class:'disclosure'},el('summary',{},title),el('div',{class:'disclosure-body'},...children));
  const icon = name => el('img',{class:'ui-icon',src:`/assets/icons/${name}.svg`,alt:'','aria-hidden':'true'});
  function confirmAction(title,detail,label='确认',danger=false) {
    return new Promise(resolve=>{
      const previous=document.activeElement,id=`confirm-${crypto.randomUUID()}`;
      let accepted=false;
      const cancel=el('button',{type:'button',class:'secondary',autofocus:'',onclick:()=>dialog.close()},'取消');
      const confirm=el('button',{type:'button',class:danger?'danger':'',onclick:()=>{accepted=true;dialog.close();}},label);
      const dialog=el('dialog',{class:'confirm-dialog','aria-labelledby':`${id}-title`,'aria-describedby':`${id}-detail`},
        el('h2',{id:`${id}-title`},title),el('p',{id:`${id}-detail`,class:'hint'},detail),el('div',{class:'actions'},cancel,confirm));
      dialog.addEventListener('close',()=>{dialog.remove();if(previous?.isConnected)previous.focus();resolve(accepted);},{once:true});
      document.body.append(dialog);dialog.showModal();
    });
  }
  function actionPanel({label,title=label,ariaLabel,description='',content,variant='drawer',primary=false,onDiscard=()=>{},autoOpen=false}) {
    const id=`panel-${crypto.randomUUID()}`,body=el('div',{class:'panel-body'},...(Array.isArray(content)?content:[content]));
    const feedback=p('','panel-feedback');feedback.hidden=true;feedback.setAttribute('role','status');
    const titleNode=el('h2',{id:`${id}-title`,tabindex:'-1'},title);
    const launch=el('button',{type:'button',class:primary?'':'secondary','aria-label':ariaLabel,'aria-haspopup':'dialog','aria-controls':id},label);
    const close=el('button',{type:'button',class:'quiet-button panel-close','aria-label':`关闭${title}`},'关闭');
    const cancel=el('button',{type:'button',class:'secondary'},body.querySelector('form')?'取消':'完成');
    const footer=el('footer',{class:'panel-footer'},cancel);
    const dialog=el('dialog',{id,class:`config-panel ${variant==='modal'?'panel-modal':'panel-drawer'}`,'aria-labelledby':`${id}-title`,'aria-describedby':description?`${id}-description`:undefined},
      el('header',{class:'panel-header'},el('div',{},titleNode,description?p(description,'form-note'):null),close),body,feedback,footer);
    if(description)dialog.querySelector('.panel-header p').id=`${id}-description`;
    const forms=[...body.querySelectorAll('form')];
    // Keep the actual submit button and its loading state, associated with its form.
    if(forms.length===1){const form=forms[0],submit=form.querySelector('button[type=submit]');if(submit){form.id||=`${id}-form`;submit.setAttribute('form',form.id);footer.append(submit);}}
    const controls=()=>[...body.querySelectorAll('input,select,textarea')];
    const value=node=>JSON.stringify(node.type==='file'?[...node.files].map(f=>[f.name,f.size,f.lastModified]):[node.value,node.checked,node.tagName==='SELECT'?[...node.options].map(o=>o.selected):null]);
    let baseline=[],closing=false;
    const busy=()=>Boolean(dialog.querySelector('[aria-busy=true]'));
    const changed=()=>baseline.some(item=>value(item.node)!==item.fingerprint);
    function restore(){for(const item of baseline){if(item.node.type==='file')item.node.value='';else item.node.value=item.value;if('checked'in item.node)item.node.checked=item.checked;if(item.selected)item.selected.forEach((selected,i)=>{item.node.options[i].selected=selected;});item.node.dispatchEvent(new Event('change',{bubbles:true}));}}
    async function requestClose(){
      if(closing)return;
      if(busy()){feedback.textContent='正在处理，请等待本次操作完成。';feedback.hidden=false;return;}
      closing=true;
      try{if(changed()){if(!await confirmAction('放弃未保存的修改？','关闭后，本次尚未保存的输入将被放弃。','放弃修改',true))return;restore();}onDiscard();if(dialog.isConnected)dialog.close();}
      finally{closing=false;}
    }
    launch.addEventListener('click',()=>{
      baseline=controls().map(node=>({node,value:node.value,checked:node.checked,selected:node.tagName==='SELECT'?[...node.options].map(o=>o.selected):null,fingerprint:value(node)}));
      feedback.hidden=true;for(const error of body.querySelectorAll('.error'))error.hidden=true;dialog.showModal();titleNode.focus();
    });
    close.addEventListener('click',requestClose);cancel.addEventListener('click',requestClose);
    dialog.addEventListener('keydown',event=>{
      if(event.key!=='Tab')return;
      const items=[...dialog.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')].filter(node=>node.getClientRects().length&&getComputedStyle(node).visibility!=='hidden');
      const first=items[0],last=items.at(-1),active=document.activeElement;
      if(!first){event.preventDefault();titleNode.focus();}
      else if(event.shiftKey&&(active===first||!items.includes(active))){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&(active===last||!items.includes(active))){event.preventDefault();first.focus();}
    });
    dialog.addEventListener('cancel',event=>{event.preventDefault();void requestClose();});
    dialog.addEventListener('click',event=>{if(event.target!==dialog)return;const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)void requestClose();});
    dialog.addEventListener('close',()=>{feedback.hidden=true;if(launch.isConnected)launch.focus({preventScroll:true});});
    for(const form of forms)form.addEventListener('reset',()=>queueMicrotask(()=>{baseline=controls().map(node=>({node,value:node.value,checked:node.checked,selected:node.tagName==='SELECT'?[...node.options].map(o=>o.selected):null,fingerprint:value(node)}));}));
    if(autoOpen)queueMicrotask(()=>{if(dialog.isConnected)launch.click();});
    return el('div',{class:'panel-launcher'},launch,dialog);
  }
  function searchableList(container,{label,rows,filters=[['all','全部']],placeholder='输入姓名或关键词',onFilter}) {
    const search=el('input',{type:'search','aria-label':label,placeholder});
    const filter=el('select',{'aria-label':`${label}范围`},...filters.map(([value,text])=>el('option',{value},text)));
    const count=p('', 'form-note');count.setAttribute('role','status');
    const none=p('没有匹配的结果，试试其他关键词或筛选条件。');none.hidden=true;
    const update=()=>{
      const keyword=search.value.trim().toLocaleLowerCase();
      let n=0;
      for(const row of rows){
        row.node.hidden=!(row.text.toLocaleLowerCase().includes(keyword)&&(filter.value==='all'||row.tags.includes(filter.value)));
        if(!row.node.hidden)n++;
      }
      count.textContent=`显示 ${n} / ${rows.length} 项`;none.hidden=n>0||rows.length===0;
      onFilter?.(rows.filter(row=>!row.node.hidden),filter.value!=='all'||!!keyword);
    };
    search.addEventListener('input',update);filter.addEventListener('change',update);
    container.append(el('div',{class:`list-tools${filters.length===1?' single-search':''}`},el('label',{},label,search),filters.length>1?el('label',{},'筛选',filter):null),count,...rows.map(r=>r.node),none);update();
    return {
      append(items){rows.push(...items);for(const item of items)container.insertBefore(item.node,none);update();},
      show(value){search.value='';filter.value=value;update();filter.focus({preventScroll:true});container.scrollIntoView({block:'start'});}
    };
  }
  return {disclosure,icon,empty,searchableList,confirmAction,actionPanel};
}

export const adminLinks=[
  ['/admin?view=authoring','课程制作','内容管理'],
  ['/admin?view=review','审核发布'],['/admin?view=published','课程库'],
  ['/admin?view=issues','问题反馈'],['/admin?view=materials','材料库'],
  ['/admin','机构与服务','机构运营'],['/admin?view=usage','服务额度'],
  ['/admin?view=models','模型与制作预算','系统设置'],['/admin?view=speech','音色设置'],['/admin?view=recordings','录音留存'],['/admin?view=operations','系统运维']
];
export function adminDestination(query){
  const view=query.get('intent')==='create-course'?'authoring':query.get('view')??'tenants';
  if(['review','published','speech','recordings','issues','models','usage','materials','operations'].includes(view))return `/admin?view=${view}`;
  if(view==='legacy')return '/admin?view=published';
  if(['authoring','courses'].includes(view))return '/admin?view=authoring';
  return '/admin';
}
