import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import { createDesignHelpers } from './workspace-design.js';
export function createUsageViews({el,p,field,form,section,heading,api,render,notice,dateText}) {
  const {disclosure,searchableList,actionPanel}=createDesignHelpers({el,p});
  const money=value=>value==null?'待核对':`¥${Number(value).toFixed(6)}`;
  const limits=period=>[
    field('练习次数','practiceLimit',{type:'number',min:'0',max:'1000000',step:'1',value:String(period?.practiceLimit??100)}),
    field('发音反馈次数','assessmentLimit',{type:'number',min:'0',max:'1000000',step:'1',value:String(period?.assessmentLimit??300)}),
    field('内部调用上限','callLimit',{type:'number',min:'0',max:'10000000',step:'1',value:String(period?.callLimit??3000)}),
    field('周期状态','enabled',{choices:period?.enabled===false?[['false','停用'],['true','启用']]:[['true','启用'],['false','停用']]})];
  return {async platform(main) {
    document.title='服务额度与账单 · 开口小伙伴';
    const tenants=await api('/api/platform/tenants'),selected=new URLSearchParams(workspacePage().query).get('tenant'),tenant=tenants.find(t=>t.id===selected)??tenants[0];
    main.append(heading('平台管理','服务额度与账单','服务次数与供应商扣费分别记录。这里的估算和预留均不代表实际账单。'),el('a',{href:'/admin'},'← 机构与服务'));
    if(!tenant){main.append(p('先开通一家机构，再配置服务周期。'));return;}
    const selector=el('select',{'aria-label':'查看机构'},...tenants.map(t=>el('option',{value:t.id},t.name)));selector.value=tenant.id;
    selector.addEventListener('change',()=>navigateWorkspace(`/admin?view=usage&tenant=${selector.value}`));main.append(el('label',{class:'field'},el('span',{},'机构'),selector));
    const base=`/api/platform/tenants/${tenant.id}`,data=await api(`${base}/usage`);
    const save=async(input,period)=>{await api(`${base}/periods`,{method:'PUT',body:{...(period?{id:period.id}:{}),startsAt:period?.startsAt??new Date(input.startsAt).toISOString(),endsAt:period?.endsAt??new Date(input.endsAt).toISOString(),enabled:input.enabled==='true',practiceLimit:Number(input.practiceLimit),assessmentLimit:Number(input.assessmentLimit),callLimit:Number(input.callLimit)}});await render();notice('服务额度已保存。');};
    main.append(el('div',{class:'stats usage-stats'},...[[data.totals.calls,'累计调用'],[data.totals.unreconciled,'待核对调用'],[money(data.totals.knownActualCny),'已核对实扣']].map(([value,label])=>el('div',{class:'stat'},el('strong',{},String(value)),el('span',{},label)))),disclosure('服务次数如何计算',p('开始一场练习占用 1 次；一段录音的发音反馈占用 1 次。失败或中断暂不返还，重复请求不重复占用。'),p('每次模型或评测请求另占 1 次内部调用额度，覆盖识别、对话、语音合成和发音反馈；固定音频播放不计入。')));
    for(const period of data.periods) main.append(section(`${dateText(period.startsAt)} — ${dateText(period.endsAt)}`,
      p(`已占用：练习 ${period.practicesUsed} / ${period.practiceLimit} · 反馈 ${period.assessmentsUsed} / ${period.assessmentLimit} · 调用 ${period.callsUsed} / ${period.callLimit}`),
      actionPanel({label:'调整本周期额度',title:'调整本周期额度',description:`${dateText(period.startsAt)} — ${dateText(period.endsAt)}`,content:form('保存额度',limits(period),input=>save(input,period))})));
    main.append(actionPanel({label:'新增服务周期',title:'新增服务周期',variant:'modal',description:'不同周期不能重叠。起止时间保存后固定，可调整额度或停用。',content:form('创建服务周期',[
      field('开始时间','startsAt',{type:'datetime-local'}),field('结束时间','endsAt',{type:'datetime-local'}),...limits()
    ],input=>save(input))}));
    const bill=section('内部用量与账单核对',p(`累计调用 ${data.totals.calls} 次 · 待核对 ${data.totals.unreconciled} 次`),
      p(`已知估算合计 ${money(data.totals.knownEstimatedCny)}，另有 ${data.totals.unknownEstimates} 次无法估算。已核对实扣合计 ${money(data.totals.knownActualCny)}。`),
      p('以下显示最近 100 次。对话估算沿用标注日期的价格表，发音预留使用部署配置；均需以供应商账单核对。失败不推定为零扣费。'));
    const usageRows=[];
    for(const row of data.rows) {
      const card=el('article',{class:'member'},el('h3',{},`${row.provider} · ${row.stage}`),p(`${dateText(row.createdAt)} · ${row.model}`),p(row.actualCny!=null?'已登记核对账单':row.status==='responded'?'已收到响应；实际扣费仍需核对':'响应结果未知；不会自动重试'),
        p(`预留 ${money(row.reservedCny)} · 估算 ${money(row.estimatedCny)} · 实扣 ${money(row.actualCny)}`),p(`依据：${row.priceBasis??'暂无'}`),p(`调用编号：${row.id}`,'usage-id'));
      const diagnostic=row.assessmentDiagnostic;
      if(diagnostic) {
        card.append(p(`评测结果：${diagnostic.title}`),disclosure('查看评测诊断',
          ...(diagnostic.stageLabel?[p(`阶段：${diagnostic.stageLabel}`)]:[]),
          ...(diagnostic.providerCode!=null?[p(`供应商错误码：${diagnostic.providerCode}`)]:[]),
          ...(diagnostic.audioBytesSent!=null?[p(`已交给发送连接的音频：${diagnostic.audioBytesSent} 字节（不代表供应商已收到或扣费）`)]:[]),
          p(diagnostic.nextStep),p('诊断仅用于平台排查，不改变任务成果或账单状态；本次不会自动重试。')));
      }
      if(row.actualCny==null)card.append(actionPanel({label:'登记已核对账单',title:'登记已核对账单',variant:'modal',description:'仅填写可归属到此调用的实际金额。保存后不可覆盖。',content:[p(`${row.provider} · ${row.stage} · ${row.id}`,'form-note'),form('保存实扣金额',[
        field('实扣人民币','actualCny',{type:'number',min:'0',max:'100000',step:'0.00000001'}),field('账单凭据或核对依据','billReference',{maxlength:'200'})
      ],async input=>{await api(`${base}/usage/${row.id}`,{method:'PATCH',body:{actualCny:Number(input.actualCny),billReference:input.billReference}});await render();notice('账单核对记录已保存。');})]}));
      else card.append(p(`核对依据：${row.billReference}`));usageRows.push({node:card,text:`${row.provider} ${row.model} ${row.id} ${row.stage} ${diagnostic?.title??''} ${diagnostic?.providerCode??''}`,tags:[row.actualCny==null?'pending':'reconciled',...(diagnostic?.attention?['assessment-attention']:[])]});
    }
    if(usageRows.length)searchableList(bill,{label:'查找调用',placeholder:'供应商、模型、编号或错误码',rows:usageRows,filters:[['all','最近 100 次'],['assessment-attention','评测待排查'],['pending','待核对'],['reconciled','已核对']]});
    if(!data.rows.length)bill.append(p('尚无外部调用。模拟流程不会产生供应商用量。'));main.append(bill);
  }};
}
