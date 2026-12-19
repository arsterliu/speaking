import {createDesignHelpers} from './workspace-design.js';
import {workspacePage} from './workspace-routes.js';

export function tenantState(row,now=Date.now()){
  const days=row.serviceUntil?(Date.parse(row.serviceUntil)-now)/86400000:Infinity;
  const inactive=['closed','suspended'].includes(row.status);
  const expired=!inactive&&days<=0;
  const due=!inactive&&days<=7;
  const missing=!inactive&&!expired&&row.hasCurrentPeriod===false;
  const label=inactive?(row.status==='closed'?'已关闭':'已暂停'):expired?'已到期':row.status==='trial'?'试用中':'已启用';
  return {label,due,expired,missing,inactive,attention:due||missing};
}

export function tenantName(row,tenants){
  return tenants.some(other=>other.id!==row.id&&other.name===row.name)?`${row.name} · ${row.slug}`:row.name;
}

export function localMinute(value){
  if(!value)return '';
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

export async function platformDirectory(main,ui,credentials){
  const {el,p,button,field,form,section,heading,api,notice,dateText}=ui;
  const {disclosure,confirmAction,searchableList,actionPanel}=createDesignHelpers({el,p});
  const endpoint='/api/platform/tenants';
  const tenants=await api(endpoint);
  let selected=workspacePage().query.get('tenant');
  document.title='机构与服务 · 平台管理';
  const header=heading(null,'机构与服务','核对机构有效期、负责人和练习周期。');
  const output=el('div',{class:'directory-output'});
  const list=section('机构列表');list.classList.add('org-directory','platform-directory');
  const link=row=>el('a',{href:`/admin/usage?tenant=${row.id}`},row.hasCurrentPeriod===false?'配置服务周期 →':'额度与账单 →');
  async function issueAccount(url,body,receive){
    if(output.children.length||list.inert)return;
    list.inert=create.inert=true;
    try{receive(await api(url,{method:'POST',body}));draw();}
    finally{list.inert=create.inert=false;}
  }
  function showAccount(row,data,reset=false){
    const title=reset?'负责人密码已重置':'机构已开通';
    const info=credentials(data,`${tenantName(row,tenants)} · ${title}`,'负责人遗失密码时，请联系平台管理员重置。');
    info.append(p(reset?'请将新的初始密码单独交付给负责人。':'下一步，为学生练习配置服务周期和额度。','form-note'),
      el('div',{class:'actions'},button('已保存，收起登录信息',()=>{
        output.replaceChildren();create.hidden=false;create.open=false;draw();create.querySelector('summary').focus();
      }),reset?null:button('已保存，配置服务周期',()=>location.assign(`/admin/usage?tenant=${row.id}`),'secondary')));
    create.hidden=true;output.replaceChildren(info);info.tabIndex=-1;info.focus();
  }
  const create=disclosure('添加机构',form('开通机构',[
    field('机构名称','name',{maxlength:'80'}),field('负责人姓名','ownerName',{maxlength:'80'}),
    field('负责人手机号','ownerPhone',{type:'tel',pattern:'1[3-9][0-9]{9}',maxlength:'11',hint:'用于登录和联系负责人。'}),
    p('开通后会显示一次初始密码。学生练习额度需单独配置。','form-note')
  ],async(data,node)=>{
    await issueAccount(endpoint,data,result=>{
      const row={...result.tenant,ownerPhone:data.ownerPhone,hasCurrentPeriod:false};
      tenants.push(row);selected=row.id;node.reset();
      showAccount(row,result.credentials);
    });
  }));
  main.append(header,create,output,list);
  function settings(row,name){
    const originalTime=localMinute(row.serviceUntil);
    const edit=form('保存服务设置',[
      field('服务状态','status',{choices:[['active','启用'],['trial','试用'],['suspended','暂停'],['closed','关闭']]}),
      field('服务到期时间','serviceUntil',{required:undefined,type:'datetime-local',value:originalTime,hint:'使用本机时区。试用必须填写到期时间，启用时留空表示长期有效。'}),
      p('机构服务期限与学生练习额度分别设置。延长服务期限不会自动延长练习周期。','form-note')
    ],async data=>{
      const serviceUntil=data.serviceUntil===originalTime?row.serviceUntil:data.serviceUntil?new Date(data.serviceUntil).toISOString():null;
      const closed=data.status==='closed',pause=data.status==='suspended',expired=serviceUntil&&Date.parse(serviceUntil)<=Date.now();
      const warning=closed?'关闭后不能在此页面恢复，已有资料和记录保留。':pause?'暂停后将无法开展新的练习。已有资料保留，可重新启用。':expired?'该到期时间已过，保存后服务将不可用。':null;
      if(warning&&!await confirmAction(`${closed?'关闭':pause?'暂停':'更新'} ${name}？`,warning,'确认保存',true))return;
      const updated=await api(`${endpoint}/${row.id}`,{method:'PATCH',body:{status:data.status,serviceUntil}});
      Object.assign(row,updated);selected=row.id;draw();notice(`${name} 的服务设置已保存。`,{transient:true});
      list.querySelector('.platform-selected')?.focus();
    });
    edit.elements.status.value=row.status;
    const sync=()=>{edit.elements.serviceUntil.required=edit.elements.status.value==='trial';};
    edit.elements.status.addEventListener('change',sync);sync();
    return actionPanel({label:'服务设置',ariaLabel:`${name}的服务设置`,title:`${name} · 服务设置`,content:edit});
  }
  function draw(){
    const now=Date.now();
    const summary=tenants.map(row=>({row,...tenantState(row,now)}));
    const rank=item=>item.row.id===selected?-1:item.attention?0:item.inactive?2:1;
    summary.sort((a,b)=>rank(a)-rank(b));
    list.replaceChildren(el('h2',{},`机构列表 · ${tenants.length}`));
    if(selected&&!tenants.some(row=>row.id===selected))list.append(p('找不到指定机构，请重新选择。','step-note'));
    if(!tenants.length){list.append(p('还没有机构。请先添加机构和负责人。'));return;}
    const rows=summary.map(({row,label,attention,inactive,expired,due,missing})=>{
      const name=tenantName(row,tenants);
      const actions=el('div',{class:'actions'},row.status==='closed'?null:settings(row,name),link(row));
      const phone=row.ownerPhone||'待补充';
      const card=el('article',{class:`platform-tenant${selected===row.id?' platform-selected':''}`,tabindex:'-1'},
        el('div',{},el('div',{class:'platform-name'},el('h3',{},name),
          el('span',{class:attention?'org-warning':inactive?'badge dim':'badge'},label)),
          p(`负责人电话 ${phone}`,'form-note'),
          p(row.serviceUntil?`服务${expired?'已于 ':'至 '}${dateText(row.serviceUntil)}${expired?' 到期':''}`:'未设置到期时间','form-note'),
          due&&!expired?p('7 天内到期','org-warning'):null,missing?p('当前没有生效的练习周期','org-warning'):null),
        actions);
      if(!output.children.length)actions.append(disclosure('账号操作',
        button('重置负责人登录密码',async()=>{
          if(output.children.length||!await confirmAction(`重置 ${name} 的负责人密码？`,'当前密码和已有登录将失效。请先核对本人身份。','确认重置',true))return;
          await issueAccount(`${endpoint}/${row.id}/owner-password`,{},result=>{
            selected=row.id;showAccount(row,result,true);
          });
        },'danger small')));
      return {node:card,text:[row.name,row.slug,row.ownerPhone].join(' '),
        tags:[row.status,...(attention?['attention']:[]),...(due?['due']:[]),...(missing?['missing']:[])]};
    });
    const filters=[['all','全部机构'],['attention','待跟进'],['due','到期或即将到期'],['missing','缺少练习周期'],['trial','试用机构'],['suspended','已暂停'],['closed','已关闭']];
    searchableList(list,{label:'查找机构',placeholder:'机构名称、编号或手机号',rows,filters:filters.map(([key,title])=>
      [key,`${title}（${rows.filter(r=>key==='all'||r.tags.includes(key)).length}）`])});
  }
  draw();
}
