import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import {tenantName,tenantState} from './workspace-platform.js';
import { createDesignHelpers } from './workspace-design.js';
const stages={asr:'语音识别',understand:'对话理解',check:'对话复核',tts:'语音合成',pronunciation:'发音测评',
  dialogue:'对话',generate:'对话生成',translation:'翻译'};
function callDuration(ms){
  if(!Number.isFinite(ms)||ms<0)return '调用耗时未记录';
  return `调用耗时 ${ms<1000?ms+' 毫秒':ms/1000+' 秒'}`;
}

export function formatCny(value){
  if(value==null)return '待核对';
  const exact=typeof value==='string'&&/^\d+(\.\d+)?$/u.test(value)?value:Number(value).toFixed(8);
  const [integer,fraction='']=exact.split('.');
  return `¥${integer}.${fraction.replace(/0+$/u,'').padEnd(2,'0')}`;
}

export function periodInfo(period,now=Date.now()){
  const ended=Date.parse(period.endsAt)<=now,future=Date.parse(period.startsAt)>now;
  const current=!ended&&!future&&period.enabled;
  const label=ended?'已结束':!period.enabled?'已停用':future?'未开始':'当前周期';
  const quotas=[['练习',period.practiceLimit,period.practicesUsed],['发音反馈',period.assessmentLimit,period.assessmentsUsed],['内部调用',period.callLimit,period.callsUsed]]
    .map(([name,limit,used])=>({name,limit,used,left:Math.max(0,limit-used),low:current&&limit-used<=limit*0.1}));
  return {label,current,quotas};
}

export function createUsageViews({el,p,button,field,form,section,heading,api,render,notice,dateText}) {
  const {disclosure,searchableList,actionPanel,confirmAction}=createDesignHelpers({el,p});
  const money=formatCny;
  const limits=period=>[
    field('练习次数','practiceLimit',{type:'number',min:'0',max:'1000000',step:'1',value:String(period?.practiceLimit??100)}),
    field('发音反馈次数','assessmentLimit',{type:'number',min:'0',max:'1000000',step:'1',value:String(period?.assessmentLimit??300)}),
    field('内部调用上限','callLimit',{type:'number',min:'0',max:'10000000',step:'1',value:String(period?.callLimit??3000)}),
    field('周期状态','enabled',{choices:period?.enabled===false?[['false','停用'],['true','启用']]:[['true','启用'],['false','停用']]})];
  return {async platform(main) {
    document.title='服务额度与账单 · 开口小伙伴';
    const tenants=await api('/api/platform/tenants'),query=workspacePage().query,selected=query.get('tenant');
    const tenant=selected===null&&tenants.length===1?tenants[0]:tenants.find(t=>t.id===selected);
    const scopes=[['all','全部调用'],['pending','待核对'],['unknown','近 7 天结果未知且待核对'],['reconciled','已核对']];
    const scope=scopes.find(([value])=>value===query.get('scope'))?.[0]??'all';
    const title=heading(null,'服务额度与账单','学生练习按机构管理。制作课程的 token 用量单独记录。');
    title.append(el('a',{class:'class-return',href:'/admin/models?usage=1'},'课程制作用量 →'));
    main.append(title);
    if(!tenants.length){main.append(el('a',{href:'/admin'},'先开通机构 →'));return;}
    const selector=el('select',{'aria-label':'查看机构'},el('option',{value:''},'请选择机构'),
      ...tenants.map(t=>el('option',{value:t.id},tenantName(t,tenants))));
    selector.value=tenant?.id??'';
    selector.addEventListener('change',()=>navigateWorkspace('/admin/usage'+(selector.value?'?tenant='+selector.value:'')));
    main.append(el('div',{class:'platform-picker'},el('label',{},'查看机构',selector),
      el('a',{href:tenant?`/admin?tenant=${tenant.id}`:'/admin'},'← 机构与服务')));
    if(!tenant){main.append(p(selected!==null?'未找到指定机构，请重新选择。':'选择机构后可查看练习额度和核对供应商账单。','step-note'));return;}
    const name=tenantName(tenant,tenants),base=`/api/platform/tenants/${tenant.id}`;
    const read=before=>api(`${base}/usage?scope=${scope}${before?'&before='+before:''}`);
    let data;
    try{data=await read();}catch(error){
      main.append(section('未能读取额度与账单',p(error.message),button('重新读取',render)));return;
    }
    const save=async(input,period)=>{
      const startsAt=period?.startsAt??new Date(input.startsAt).toISOString(),endsAt=period?.endsAt??new Date(input.endsAt).toISOString();
      if(Date.parse(endsAt)<=Date.parse(startsAt))throw Error('结束时间须晚于开始时间。');
      if(!period&&data.periods.some(item=>Date.parse(item.endsAt)>Date.parse(startsAt)&&Date.parse(item.startsAt)<Date.parse(endsAt)))
        throw Error('与已有周期重叠，停用的周期也保留原时间。请调整起止时间。');
      const enabled=input.enabled==='true';
      const values={practiceLimit:Number(input.practiceLimit),assessmentLimit:Number(input.assessmentLimit),callLimit:Number(input.callLimit)};
      if(period?.enabled&&!enabled&&!await confirmAction(`停用 ${name} 的服务周期？`,`${dateText(startsAt)} 至 ${dateText(endsAt)} 的额度将无法继续使用，原有记录保留。`,'确认停用',true))return;
      await api(`${base}/periods`,{method:'PUT',body:{...(period?{id:period.id}:{}),startsAt,endsAt,enabled,...values}});
      await render();notice(`${name} 的服务额度已保存。`);
    };
    const now=Date.now(),state=tenantState(tenant,now);
    const periods=data.periods.map(item=>({item,...periodInfo(item,now)}));
    const current=periods.find(entry=>entry.current);
    const quotaCard=({item,label,quotas})=>{
      const range=`${dateText(item.startsAt)} 至 ${dateText(item.endsAt)}`;
      return el('article',{class:'platform-period'},el('div',{class:'platform-name'},el('h3',{},label),p(range,'form-note')),
        el('div',{class:'platform-quotas'},...quotas.map(q=>el('div',{class:q.low?'quota-low':''},
          el('strong',{},q.name),el('span',{},q.left?`剩余 ${q.left} 次`:q.limit?'已用完':'未分配'),
          el('meter',{min:'0',max:String(q.limit||1),value:String(q.used),'aria-label':`${q.name}已占用`,'aria-valuetext':`已占用 ${q.used} 次，共 ${q.limit} 次`}),
          p(`已占用 ${q.used} / ${q.limit}`,'form-note')))),
        actionPanel({label:'调整本周期额度',title:`${name} · 调整额度`,description:range,content:form('保存额度',limits(item),input=>save(input,item))}));
    };
    const other=periods.filter(entry=>!entry.current);
    const summary=section('练习服务',
      state.expired||state.inactive?p(`机构${state.label}，设置额度不会恢复机构服务。请先核对机构状态。`,'step-note'):null,
      current?quotaCard(current):p('当前没有生效的服务周期。请核对已有周期或新增周期。','step-note'),
      other.length?disclosure(`其他周期（${other.length}）`,...other.map(quotaCard)):null,
      actionPanel({label:'新增服务周期',title:`${name} · 新增服务周期`,variant:'modal',description:'周期不能重叠。保存后起止时间固定，可调整额度或停用。',content:form('创建服务周期',[
        field('开始时间','startsAt',{type:'datetime-local'}),field('结束时间','endsAt',{type:'datetime-local'}),...limits()
      ],input=>save(input))}),
      disclosure('服务次数如何计算',p('开始一次练习占用 1 次练习额度，一段录音的发音反馈占用 1 次反馈额度。失败或中断暂不返还，重复请求不重复占用。'),
        p('语音识别、对话、语音合成和发音反馈等请求另占内部调用额度，固定音频播放不计入。')));
    main.append(summary);
    const bill=section('调用与账单核对');
    bill.id='billing';bill.tabIndex=-1;bill.classList.add('platform-bill');
    const {totals}=data;
    const scopeLink=value=>`/admin/usage?tenant=${tenant.id}&scope=${value}#billing`;
    const known=totals.calls>totals.unreconciled?money(totals.knownActualCny):'暂无';
    const estimate=totals.calls>totals.unknownEstimates?`已知估算合计 ${money(totals.knownEstimatedCny)}。`:'';
    bill.append(p(name,'form-note'),el('div',{class:'platform-totals'},
      ...[[totals.calls,'累计调用','all'],[totals.unreconciled,'待核对','pending'],[known,'已核对实扣','reconciled']].map(([value,label,key])=>
        el('a',{href:scopeLink(key),'aria-current':key===scope?'page':undefined},el('span',{},label),el('strong',{},String(value))))),
      p(`${estimate}${totals.unknownEstimates?`有 ${totals.unknownEstimates} 次无法估算。`:''}预留和估算均不代表实际扣费，调用失败也可能产生费用。`,'form-note'));
    const range=el('select',{'aria-label':'账单范围'},...scopes.map(([key,text])=>el('option',{value:key},text)));
    range.value=scope;range.addEventListener('change',()=>navigateWorkspace(scopeLink(range.value)));
    bill.append(el('label',{},'账单范围',range));
    const usageRow=row=>{
      const stage=Object.hasOwn(stages,row.stage)?stages[row.stage]:row.stage;
      const card=el('article',{class:'platform-call'},el('div',{class:'platform-name'},
        el('h3',{},`${row.provider} · ${stage}`),el('span',{class:row.actualCny==null?'org-warning':'badge'},row.actualCny==null?'待核对':'已核对')),
        p(`${dateText(row.createdAt)} · ${row.model}`,'form-note'),
        p(`${row.status==='responded'?'已收到响应':'响应结果未知，系统不会自动重试'} · ${callDuration(row.metrics?.latencyMs)}`),
        p(`预留 ${row.reservedCny==null?'未记录':money(row.reservedCny)} · 估算 ${row.estimatedCny==null?'未知':money(row.estimatedCny)} · 实扣 ${money(row.actualCny)}`),
        p(`计价依据 ${row.priceBasis??'暂无'}`,'form-note'),p(`调用编号 ${row.id}`,'usage-id'));
      const diagnostic=row.assessmentDiagnostic;
      if(diagnostic) {
        card.append(p(`评测结果：${diagnostic.title}`),disclosure('查看评测诊断',
          ...(diagnostic.stageLabel?[p(`阶段：${diagnostic.stageLabel}`)]:[]),
          ...(diagnostic.providerCode!=null?[p(`供应商错误码：${diagnostic.providerCode}`)]:[]),
          ...(diagnostic.audioBytesSent!=null?[p(`已交给发送连接的音频：${diagnostic.audioBytesSent} 字节（不代表供应商已收到或扣费）`)]:[]),
          p(diagnostic.nextStep),p('诊断仅用于平台排查，不改变任务成果或账单状态；本次不会自动重试。')));
      }
      if(row.actualCny==null)card.append(actionPanel({label:'登记已核对账单',title:'登记已核对账单',variant:'modal',description:'仅填写可归属到此调用的实际金额。保存后不可覆盖。',content:[
        p(`${name} · ${row.provider} · ${stage} · ${row.id}`,'usage-id'),
        form('保存实扣金额',[
          field('实扣人民币','actualCny',{type:'number',min:'0',max:'100000',step:'0.00000001'}),
          field('账单凭据或核对依据','billReference',{maxlength:'200'})
        ],async input=>{
          const actualCny=Number(input.actualCny),billReference=input.billReference.trim();
          if(!billReference)throw Error('请填写核对依据。');
          if(!await confirmAction(`确认登记 ${money(actualCny)}？`,`${name} · ${row.provider} · ${stage} · ${dateText(row.createdAt)}。核对依据 ${billReference}。保存后不能覆盖。`,'确认登记'))return;
          await api(`${base}/usage/${row.id}`,{method:'PATCH',body:{actualCny,billReference}});
          await render();document.getElementById('billing')?.focus();notice(`已为 ${name} 登记实扣 ${money(actualCny)}。`);
        })]}));
      else card.append(p(`核对依据 ${row.billReference}`));
      const aliases=row.stage==='pronunciation'?'发音评测 语音测评':'';
      return {node:card,text:[row.provider,row.model,row.id,row.stage,stage,aliases,row.billReference,diagnostic?.title,diagnostic?.providerCode].join(' '),
        tags:[...(diagnostic?.attention?['assessment-attention']:[]),row.status]};
    };
    if(data.rows.length){
      bill.append(p('每条记录显示单次调用耗时。语音合成不含音频下载，自动发音测评在后台进行。各项相加无法反映学生实际等待时间。','form-note'));
      const search=searchableList(bill,{label:'在已加载记录中查找',placeholder:'调用环节、模型、编号、核对依据或错误码',rows:data.rows.map(usageRow),
        filters:[['all','全部结果'],['assessment-attention','评测待排查'],['unknown','响应未知'],['responded','已响应']]});
      if(data.nextBefore){
        let before=data.nextBefore;
        const more=button('加载更早的调用',async()=>{
          const next=await read(before);
          search.append(next.rows.map(usageRow));before=next.nextBefore;
          if(!before)more.hidden=true;
        });
        bill.append(more);
      }
    }else bill.append(p(scope==='all'?'尚无外部调用。':'当前范围内没有记录。'));
    main.append(bill);
    if(location.hash==='#billing')bill.focus();
  }};
}
