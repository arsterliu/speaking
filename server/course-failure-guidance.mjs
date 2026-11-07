import {proposalRepairIssues} from './authoring-contract.mjs';
// Only trusted diagnostic categories cross the public boundary. Raw responses stay private.
export function courseFailureGuidance(job,diagnostic){
  if(job.status!=='failed')return null;
  const reason={schema:'模型生成的内容没有符合课程格式，尚未保存为工作稿。',source:'生成内容引用的材料依据未通过检查，尚未保存为工作稿。',json:'模型未返回可读取的完整内容。',truncated:'本次返回内容被截断，未能形成完整结果。',empty:'模型没有返回可用内容。',auth:'模型服务的访问验证未通过，需要检查模型设置。',missing:'当前模型或服务地址不可用，需要检查模型设置。',limit:'模型服务暂时限制了请求，需要检查服务额度。'}[diagnostic?.kind];
  if(!reason)return null;
  const repair=job.stage==='generate'&&job.outputs.failedResponse;
  const areas={structure:'课程基本信息',sources:'材料引用',facts:'教材事实依据',tasks:'对话任务设置',identifiers:'任务与目标编号',goals:'目标、帮助或对话回答规则',feedback:'课程反馈语',platform:'平台话术设置'};
  const area=areas[(repair?.field??diagnostic?.field??'').split('.').at(-1)];
  const issues=repair?proposalRepairIssues(repair,job.source_snapshot?.sources):[];
  const specifics=[...new Set(issues.map(x=>{
    const taskIndex=Number.isInteger(x.taskIndex)?x.taskIndex:x.path?.match(/\.tasks\.(\d+)(?:\.|$)/u)?.[1];
    const location=[Number.isInteger(x.activityIndex)?`第 ${x.activityIndex+1} 个场景`:null,taskIndex!==undefined?`第 ${Number(taskIndex)+1} 个任务`:null].filter(Boolean).join('、');
    return `${location?location+'：':''}${x.summary.replaceAll('nameZh','中文名称').replace(/[。；]+$/u,'')}`;
  }))].slice(0,5);
  const revising=job.operation==='revise';
  return {
    detail:specifics.length?`具体问题：${specifics.join('；')}。${revising?'本次修改尚未形成可采用的候选。':'课程尚未形成可运行工作稿。'}`:repair?`课程的${area??'内容结构'}未通过检查，自动修正后仍未解决。失败内容和具体问题已保留。`:job.stage==='generate'&&diagnostic?.kind==='schema'?'模型已返回内容，但系统未能将它转换成可运行课程。这条旧记录未保留具体失败项，无法判断是哪一项内容有误。':reason,
    saved:revising?'原工作稿和上次修改意见已保留。本次修改尚未完成，也未覆盖原工作稿。':job.stage==='review'?'材料理解和课程候选已保存，尚未完成内容复核。':job.outputs.understand?'已完成：材料理解。尚未完成：课程生成、内容复核和工作稿保存。':'原始材料和制作要求已保留。',
    nextStep:job.stage==='generate'?revising?'可以先“调整修改意见”再继续，也可沿用上次意见重试。生成后仍需复核，再由你确认采用。':repair?'无需重新上传或填写技术配置。点击“修复并继续”，系统会带着具体问题修正课程，再复核；完成后可进入预演。':'无需重新上传材料。点击“继续生成课程”，系统会沿用材料理解重新生成，遇到内容格式问题先自动修正一次，再进行复核。':'继续当前步骤后，系统会保留已完成成果并推进后续制作。',
    action:job.stage==='generate'?(repair?'修复并继续':'继续生成课程'):null,
    notice:'继续会消耗本课 token 预算；若仍未成功会暂停，不会无限重试。'
  };
}
