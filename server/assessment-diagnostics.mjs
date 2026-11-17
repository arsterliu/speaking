// Persist codes and bounded counters only. All human-readable text is local.
// Native exceptions, provider messages, transcripts and signed URLs are excluded.
const reasons = {
  assessed: ['已生成反馈', '无需重发本次录音。'],
  'no-match': ['未得到可评测语音', '核对设备录音是否清晰；新录音按正常任务流程验证。'],
  'invalid-assessment': ['返回的评测结果未通过校验', '检查适配器字段和分数范围；不要将此结果记为零分。'],
  'unexpected-result': ['返回的评测结果不符合预期', '检查适配器与当前句子评测模式是否一致。'],
  'incomplete-stream': ['音频发送完成前已结束评测', '检查连接和音频发送流程；本次不重试。'],
  unauthorized: ['供应商拒绝授权', '核对服务账号的评测权限与配置。'],
  'service-rejected': ['供应商拒绝请求', '结合数值错误码检查供应商配置、服务状态和额度。'],
  timeout: ['等待评测结果超时', '检查网络和供应商状态；本次不重试。'],
  canceled: ['评测已取消', '核对服务停止或请求取消的时间；本次不重试。'],
  'connection-failed': ['连接失败', '检查服务端到供应商的网络连接。'],
  'connection-closed': ['连接提前关闭', '检查服务端网络和供应商状态。'],
  'connection-init-failed': ['连接初始化失败', '检查服务端 WebSocket 环境与配置。'],
  'send-failed': ['音频发送失败', '检查连接及音频发送流程。'],
  backpressure: ['音频发送连接拥塞', '检查服务端网络和发送缓冲状态。'],
  'invalid-response': ['供应商响应格式无效', '检查适配器响应格式；原始报文不会写入诊断。'],
  'authorization-unavailable': ['会话或授权复核未通过', '核对授权、身份和会话有效期，以及数据库可用性。'],
  'save-failed': ['评测结果保存失败', '检查数据库写入状态；本次不重试。'],
  'request-failed': ['评测异常，未取得可分类原因', '结合服务运行状态排查；不要推断为某个具体供应商错误。'],
};
const stages = { provider:'调用评测', handshake:'连接握手', streaming:'发送音频／等待结果', validation:'结果校验', authorization:'会话与授权复核', persistence:'结果保存' };
const validationCodes=['audio-duration','sentence-id','words-shape','word-text','word-placeholder','word-match-tag','word-timing','word-timing-order','word-timing-range','word-score','sentence-score','sentence-fluency','normalized-result'];
const validationFields=['durationSeconds','SentenceId','Words','Word','MatchTag','MemBeginTime','MemEndTime','PronAccuracy','PronFluency'];

export function safeAssessmentDiagnostic(value) {
  if (!value || value.version !== 1 || !['succeeded','unassessable','unknown'].includes(value.outcome)
    || typeof value.reason !== 'string' || typeof value.stage !== 'string'
    || !Object.hasOwn(reasons,value.reason) || !Object.hasOwn(stages,value.stage)) return null;
  const result = {version:1,outcome:value.outcome,stage:value.stage,reason:value.reason};
  if (Number.isSafeInteger(value.providerCode) && value.providerCode > 0 && value.providerCode <= 9999) result.providerCode=value.providerCode;
  if (Number.isSafeInteger(value.audioBytesSent) && value.audioBytesSent >= 0 && value.audioBytesSent <= 960000) result.audioBytesSent=value.audioBytesSent;
  if (value.stage==='validation' && value.reason==='invalid-assessment') {
    if (validationCodes.includes(value.validationCode)) result.validationCode=value.validationCode;
    if (validationFields.includes(value.field)) result.field=value.field;
    if (['undefined','null','array','object','string','number','boolean'].includes(value.valueType)) result.valueType=value.valueType;
    if (typeof value.observedValue==='number' && Number.isFinite(value.observedValue) && Math.abs(value.observedValue)<=10000000) result.observedValue=value.observedValue;
    for (const [key,max] of [['wordIndex',499],['wordCount',500],['audioDurationMs',30000]])
      if (Number.isSafeInteger(value[key]) && value[key]>=0 && value[key]<=max) result[key]=value[key];
  }
  return result;
}

export function assessmentDiagnosticView(value, assessment, now=Date.now()) {
  const safe=safeAssessmentDiagnostic(value);
  if (safe) return {...safe, title:reasons[safe.reason][0], stageLabel:stages[safe.stage], nextStep:reasons[safe.reason][1], attention:safe.outcome!=='succeeded'};
  if (assessment?.status==='pending' && new Date(assessment.expiresAt).getTime()>now) return {outcome:'pending',title:'评测处理中',attention:false,nextStep:'等待当前请求结束；不要重复提交。'};
  if (assessment?.status==='succeeded') return {outcome:'succeeded',title:'已生成反馈；此记录未保存诊断',attention:false,nextStep:'无需重发本次录音。'};
  return {outcome:'unrecorded',title:assessment?.status==='pending'?'未记录终态，结果未知':'未记录具体原因',attention:true,nextStep:'旧记录或进程中断可能没有诊断；无法补推失败原因，不重发历史录音。'};
}
