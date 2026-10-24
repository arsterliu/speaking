import { createDesignHelpers } from './workspace-design.js';

export const tokenText = value => `${new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4}).format(value/10000)} 万 token`;
export function createTokenBudgetPanel(ui) {
  const {el,p,field,form,section,api,render,notice}=ui;
  const {actionPanel,disclosure}=createDesignHelpers({el,p});
  return (budget,{url,canManage=false,title='本课 token 预算'}={})=>{
    if(!budget)return null;
    const box=section(title,
      p(`已用 ${tokenText(budget.used)} / ${tokenText(budget.limit)}`,'step-note'),
      el('progress',{max:String(budget.limit),value:String(Math.min(budget.used,budget.limit)),'aria-label':title,style:'width:100%'}),
      p(budget.unresolved?`有 ${budget.unresolved} 条用量待核实，剩余额度暂不能确定。${url?.startsWith('/api/platform')?'请在模型服务的 token 用量中核实后继续。':'请联系平台核对后继续。'}`:budget.used>=budget.limit?'预算已用完。追加预算后，可继续尚未完成的阶段。':`剩余 ${tokenText(budget.remaining)}${budget.running?' · 当前请求的用量尚未返回':''}`,'form-note'),
      p('输入与输出合计，修改和重试持续累计。每次请求前检查预算，最后一次可能超出；调用次数不限。','form-note'));
    if(canManage&&url)box.append(actionPanel({label:'调整 token 预算',title,description:'设置本课的累计总预算，已消耗用量会保留。保存后，回到进度继续当前阶段。',content:form('保存预算',[
      field('总预算（万 token）','limit',{type:'number',min:'0.0001',max:'100000',step:'0.0001',value:String(budget.limit/10000)})
    ],async data=>{await api(url,{method:'PUT',body:{limit:Math.round(Number(data.limit)*10000),version:budget.version}});await render();notice('token 预算已更新，已有用量保留。');})}));
    if(budget.unresolved||budget.used>=budget.limit*.9)return box;
    const compact=disclosure(`${title} · 已用 ${tokenText(budget.used)} / ${tokenText(budget.limit)}`,box);compact.classList.add('budget-summary');return compact;
  };
}
