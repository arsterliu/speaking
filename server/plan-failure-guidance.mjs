// Public guidance is built from trusted state and diagnostic categories only.
// Never expose provider responses, prompts or raw error messages here.
export function planFailureGuidance(job,chunks,diagnostic){
  if(job.status!=='failed')return null;
  if(job.reason==='拆课范围或摘要超过容量，请缩小材料范围；已完成片段保留。')return null;
  const scan=job.stage==='scan',segment=job.cursor+1,pages=chunks[job.cursor]?.pages??[];
  const step=scan?`第 ${segment} 段材料`:'拆课方案汇总';
  const location=scan&&pages.length?`（来源第 ${pages.join('、')} 页）`:'';
  const cause={schema:'模型返回的内容不符合分析结果格式，未能保存为有效结果。',json:'模型返回的内容无法读取为完整分析结果。',truncated:'模型返回的内容被截断，未能取得完整分析结果。',empty:'模型没有返回可用的分析结果。'}[diagnostic?.kind]
    ??'本步骤未完成，旧记录未保存足够的具体原因。';
  const kept=job.cursor?`已完成的 ${job.cursor} 段材料已保存。`:'任务与材料已保留。';
  const retryLabel=scan?`重试第 ${segment} 段`:'重新汇总拆课方案';
  return{title:scan?`第 ${segment} 段材料分析未完成`:'拆课方案汇总未完成',reason:`${step}${location}：${cause}${kept}重试会从当前步骤继续，完成后接着处理后续步骤，并消耗 token。`,retryLabel};
}
