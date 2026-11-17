import { createDesignHelpers } from './workspace-design.js';

export const tokenText = value => `${new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4}).format(value/10000)} 万 token`;
export function budgetRecoveryMessage({canManage=false,running=0}={}){
  if(running)return '当前请求仍在处理，请等待用量返回后再核对预算。';
  return canManage?'请打开预算设置，调整累计总预算，再回到进度继续；已完成内容和用量会保留。':'请联系机构负责人或教务管理员调整累计总预算，之后回到本页继续；已完成内容和用量会保留。';
}
export function createTokenBudgetPanel(ui) {
  const {el,p,field,form,section,api,render,notice}=ui;
  const {actionPanel,disclosure}=createDesignHelpers({el,p});
  return (budget,{url,canManage=false,title='本课 token 预算'}={})=>{
    if(!budget)return null;
    const box=section(title,
      p(`已用 ${tokenText(budget.used)} / ${tokenText(budget.limit)}`,'step-note'),
      el('progress',{class:'token-budget-progress',max:String(budget.limit),value:String(Math.min(budget.used,budget.limit)),'aria-label':title}),
      budget.reserved?p(`另有 ${tokenText(budget.reserved)} 暂占预算，用于尚未返回用量的请求；这不是实际用量，无需填写核实。`,'form-note'):null,
      p((budget.charged??budget.used)>=budget.limit?`预算已用完（含预留）。${budgetRecoveryMessage({canManage,running:budget.running})}`:`可用 ${tokenText(budget.remaining)}${budget.running?' · 正在处理当前请求':''}`,'form-note'),
      p('输入与输出合计，修改和重试持续累计。每次请求前检查预算，最后一次可能超出；调用次数不限。','form-note'));
    if(canManage&&url)box.append(actionPanel({label:'调整 token 预算',title,description:'设置本课的累计总预算，已消耗用量会保留。保存后，回到进度继续当前阶段。',content:form('保存预算',[
      field('总预算（万 token）','limit',{type:'number',min:'0.0001',max:'100000',step:'0.0001',value:String(budget.limit/10000)})
    ],async data=>{await api(url,{method:'PUT',body:{limit:Math.round(Number(data.limit)*10000),version:budget.version}});await render();notice('token 预算已更新，已有用量保留。');})}));
    if(budget.unresolved||(budget.charged??budget.used)>=budget.limit*.9)return box;
    const compact=disclosure(`${title} · 已用 ${tokenText(budget.used)} / ${tokenText(budget.limit)}`,box);compact.classList.add('budget-summary');return compact;
  };
}
