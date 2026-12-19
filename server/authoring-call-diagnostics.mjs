import {randomUUID} from 'node:crypto';

const reasons={
  timeout:['模型在等待上限内未完成，本次制作已暂停。','可继续尝试；如反复超时，请在模型服务中调长等待上限。'],
  codex:['无法启动 Codex 客户端。','检查服务所在机器的 Codex 安装、程序路径和运行账号。'],
  network:['连接中断或超时，未取得完整响应。','检查服务地址、网络与超时设置；先核实远端请求结果和用量。'],
  response:['未能读取完整的模型响应。','核实供应商请求结果和用量后，再决定是否手动重试。'],
  http:['模型服务返回了 HTTP 错误。','核对服务地址、模型 ID、密钥所属平台及账户状态。'],
  auth:['模型服务拒绝了身份或权限验证。','检查密钥、地域及模型访问权限。'],
  missing:['模型服务未找到请求的接口或模型。','检查 Base URL 和该服务支持的模型 ID。'],
  limit:['模型服务限流或额度不足。','检查供应商账户额度及调用限制。'],
  truncated:['模型输出被长度限制截断，无法解析完整结果。','检查输出与推理 token 限制，调整后再手动测试。'],
  empty:['响应中没有可用的文本结果。','核对模型协议和返回格式，确认服务返回最终文本。'],
  json:['模型返回内容不是所需的完整 JSON 对象。','检查模型结构化输出能力及返回格式。'],
  schema:['模型返回结果未通过课程结构校验。','根据失败字段检查模型输出格式，调整后再手动测试。'],
  source:['返回的材料事实缺少有效来源或来源标记。','检查事实的 sourceId 和 certainty 是否符合本次材料。'],
  vision:['图像样本校验未通过：没有识别出样本中的红色。','确认模型真正支持图片输入，不能仅勾选图像能力。'],
  questions:['平台样本被模型判为有阻断问题，未通过测试。','检查材料理解结果；样本测试需要完整、可继续的理解结果。'],
  review:['平台样本未通过模型复核。','检查复核能力及输出格式，不能将失败结果直接启用。'],
  unknown:['本次处理失败，尚无可用的具体诊断。','核对调用状态与用量后，再决定是否手动测试。'],
};
const paths=new Set(['summary','facts','facts.source','questions','assumptions','review','review.ready','review.issues','review.summary','review.consistency','scan','scan.summary','scan.questions','scan.questions.pages','scan.candidates','scan.candidates.title','scan.candidates.pages','scan.candidates.goals','scan.candidates.note']);
export function callDiagnostic(error){
  let kind=error?.outputIssue;
  if(!['truncated','empty','json'].includes(kind)){
    if(error?.code==='AUTHORING_OUTCOME_UNKNOWN')kind=error?.timedOut?'timeout':error?.responseUnreadable?'response':Number.isInteger(error?.providerHttpStatus)?'http':'network';
    else kind=({AUTHORING_CODEX_UNAVAILABLE:'codex',AUTHORING_INVALID:'schema',BATCH_INVALID:'schema',INVALID_COURSE:'schema',AUTHORING_OUTPUT_INVALID:'json',SOURCE_INVALID:'source',AUTHORING_VALIDATION_VISION:'vision',AUTHORING_VALIDATION_QUESTIONS:'questions',AUTHORING_VALIDATION_REVIEW:'review'})[error?.code]??'unknown';
  }
  const httpStatus=Number.isInteger(error?.providerHttpStatus)&&error.providerHttpStatus>=100&&error.providerHttpStatus<=599?error.providerHttpStatus:null;
  if(httpStatus===401||httpStatus===403)kind='auth';else if(httpStatus===404)kind='missing';else if(httpStatus===429||httpStatus===402)kind='limit';
  const [reason,nextStep]=reasons[kind];
  const path=error?.validationPath;
  const field=typeof path==='string'&&(paths.has(path)
    || /^proposal(?:\.package\.(?:structure|sources|facts|tasks|identifiers|goals|feedback|platform))?$/u.test(path)
    || /^review\.findings(?:\.(?:[0-9]|1[0-4])(?:\.(?:category|severity|path|quote|problem|impact|suggestion))?)?$/u.test(path))?path:null;
  const ref=error?.pageReferenceIssue;
  const pageReference=ref&&['type','empty','duplicate','count','outside'].includes(ref.issue)&&[ref.allowed,ref.received].every(v=>Array.isArray(v)&&v.length<=500&&v.every(Number.isSafeInteger))?{issue:ref.issue,allowed:ref.allowed,received:ref.received}:null;
  return{kind,reason,nextStep,...(httpStatus?{httpStatus}:{}),...(field?{field}:{}),...(pageReference?{pageReference}:{})};
}
export async function recordCallDiagnostic(tx,id,error){
  const c=(await tx.query('SELECT actor_id,tenant_id FROM speaking.authoring_calls WHERE id=$1',[id])).rows[0];
  if(!c)return null;const diagnostic=callDiagnostic(error);
  await tx.query('INSERT INTO speaking.audit_events(id,actor_id,tenant_id,action,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[randomUUID(),c.actor_id,c.tenant_id,'authoring.call_failed',id,JSON.stringify(diagnostic)]);
  return diagnostic;
}
export async function readCallDiagnostic(tx,id){return(await tx.query("SELECT details FROM speaking.audit_events WHERE action='authoring.call_failed' AND target_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[id])).rows[0]?.details??null;}
