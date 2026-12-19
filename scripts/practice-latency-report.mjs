import {safeAssessmentDiagnostic} from '../server/assessment-diagnostics.mjs';

// The three cases are a fixed acceptance contract, not a statistical sample.
const cases = [
  {id:'cold', label:'首次练习', expected:true},
  {id:'warm', label:'重复练习', expected:true},
  {id:'partial', label:'表达不完整', expected:false},
];
const serverSteps = {submit:'提交', asr:'语音识别', understand:'理解', verify:'复核', voice:'伙伴音频准备'};
const elapsed = value => Number.isFinite(value) && value >= 0;

export function latencyCall({stage,status,ms,matched,diagnostic}, realtimeModel) {
  const call={stage,status,ms};
  if(realtimeModel && stage==='asr') call.model=matched?realtimeModel:'unexpected';
  if(stage==='pronunciation' && diagnostic?.outcome!=='succeeded'){
    const safe=safeAssessmentDiagnostic(diagnostic);
    if(safe) call.diagnostic=safe;
  }
  return call;
}

// Never subtract a Node timestamp from a browser timestamp. Browser durations
// enclose both Node durations. The residual is an upper bound on delivery:
// it also contains the outbound loopback hop from requestStart to the server.
export function assessmentBreakdown(trace, sendToSubmitMs, totalMs) {
  const {received,started,ended,waitRequests,waitApplied,recorded}=trace;
  if(![received,started,ended,sendToSubmitMs,totalMs].every(elapsed))return null;
  const ms=value=>Math.round(value*10)/10;
  return {
    recorded,waitRequests,waitApplied,...(trace.simulatedDelayMs?{simulatedDelayMs:trace.simulatedDelayMs}:{}),
    sendToSubmitMs:ms(sendToSubmitMs),
    submitToProviderMs:ms(started-received),providerMs:ms(ended-started),
    providerToDisplayUpperMs:ms(totalMs-sendToSubmitMs-(ended-received))
  };
}

function validate(row, {expected}, baseline, requireAssessmentTiming) {
  const issues = [];
  if (row.expected !== expected || row.completed !== expected)
    issues.push(expected ? '完整表达应当通过' : '不完整的表达不能通过');
  if (row.technical !== false) issues.push('有技术异常或未确认处理状态');
  if (row.partnerMatches !== true) issues.push('伙伴接话和任务进度不一致');
  if (row.asrMatch !== true) issues.push('未确认转写与样本一致');

  const calls = Array.isArray(row.usage) ? row.usage : [];
  const count = stage => calls.filter(call => call?.stage === stage).length;
  if (calls.some(call => call?.status !== 'responded' || !elapsed(call.ms)))
    issues.push('有调用未确认成功或缺少有效耗时');
  for (const stage of ['asr','understand']) {
    if (count(stage) !== 1) issues.push(`${stage} 应实际调用一次`);
  }
  if (calls.some(call=>!['asr','understand','check','tts','pronunciation'].includes(call?.stage)))
    issues.push('存在预期外的服务调用');
  if (expected && !baseline) {
    // The local timer is nested inside verify. A missing check alone is not proof.
    if (!elapsed(row.server?.localEvidence) || row.server.localEvidence > row.server.verify)
      issues.push('未确认复核步骤内的本地证据审核');
    if (count('check')) issues.push('完整样例仍调用了模型复核');
  } else {
    if (count('check') !== 1) issues.push('应调用一次模型复核');
    if (Object.hasOwn(row.server ?? {}, 'localEvidence')) issues.push('不应使用本地证据审核');
  }
  if (row.id === 'cold' && count('tts') !== 1) issues.push('首次回复应合成一次');
  if (row.id === 'warm' && count('tts')) issues.push('重复回复未命中语音缓存');
  for (const [step, label] of Object.entries(serverSteps)) {
    if (!elapsed(row.server?.[step])) issues.push(`缺少有效的${label}计时`);
  }

  const {transcript, partner, assessment} = row.timing ?? {};
  if (!elapsed(transcript)) issues.push('缺少有效的转写显示计时');
  if ((expected || count('tts') || partner != null) && !elapsed(partner))
    issues.push('缺少有效的伙伴首音计时');
  if (expected) {
    if (row.assessment !== 'succeeded' || count('pronunciation') !== 1)
      issues.push('应完成一次发音测评');
    if (row.assessment==='succeeded' && !elapsed(assessment)) issues.push('缺少有效的测评反馈计时');
    const trace=row.assessmentTiming;
    if (row.assessment==='succeeded' && (requireAssessmentTiming || trace!=null)) {
      const parts=[trace?.sendToSubmitMs,trace?.submitToProviderMs,trace?.providerMs,trace?.providerToDisplayUpperMs];
      const provider=calls.find(call=>call?.stage==='pronunciation');
      if (!parts.every(elapsed) || Math.abs(parts.reduce((sum,value)=>sum+value,0)-assessment)>0.21 ||
          !elapsed(provider?.ms) || Math.abs(trace.providerMs-provider.ms)>2 ||
          !Number.isSafeInteger(trace.waitRequests) || !Number.isSafeInteger(trace.waitApplied) ||
          trace.waitApplied<0 || trace.waitApplied>trace.waitRequests)
        issues.push('测评反馈分段计时缺失或与页面及账本不一致');
      if (trace?.recorded!==true) issues.push('未确认录音评测参数');
    }
  } else if (row.assessment !== 'not_expected' || count('pronunciation') || assessment != null || row.server?.assessmentInit != null || row.assessmentTiming!=null) {
    issues.push('不完整的表达不应触发发音测评');
  }
  return issues;
}

function describe(values) {
  const count = values.length;
  const meanMs = count ? values.reduce((sum, ms) => sum + ms, 0) / count : null;
  return {count, meanMs, maxMs:count ? Math.max(...values) : null};
}

export function summarizeLatency(rows, {baseline=false,requireAssessmentTiming=false}={}) {
  const samples = Array.isArray(rows) ? rows : [];
  const issues = [], successes = [];
  if (samples.length !== cases.length || samples.some(row => !cases.some(c => row?.id === c.id)))
    issues.push('需要首次练习、重复练习和表达不完整各一条记录');
  for (const entry of cases) {
    const matches = samples.filter(row => row?.id === entry.id);
    if (matches.length !== 1) {
      issues.push(entry.label + (matches.length ? '记录重复' : '记录缺失'));
      continue;
    }
    const [row] = matches;
    const errors = validate(row, entry, baseline, requireAssessmentTiming);
    issues.push(...errors.map(error => `${entry.label}，${error}`));
    if (entry.expected && !errors.length) successes.push(row);
  }

  // Keep the negative control separate. A bad rejection is a functional
  // failure, and a slow but correct answer is still valid measurement data.
  const metrics = {};
  for (const name of ['transcript','partner','assessment'])
    metrics[name] = describe(successes.map(row => row.timing[name]));
  for (const name of Object.keys(serverSteps))
    metrics[name] = describe(successes.map(row => row.server[name]));
  const targetsMet = successes.length === 2
    ? metrics.transcript.maxMs <= 500 && metrics.partner.maxMs <= 3000 : null;
  return {valid:issues.length === 0, targetsMet, issues, successSamples:successes.length, metrics};
}

function comparable(report, baseline) {
  if (report?.mode !== 'live' || report.valid !== true || report.failedAt ||
      !summarizeLatency(report.rows,{baseline}).valid) return false;
  let calls = 0;
  for (const row of report.rows) {
    if (!Array.isArray(row.opening) || row.opening.length !== (row.id === 'cold' ? 1 : 0) ||
        row.opening.some(c=>c?.stage !== 'tts' || c.status !== 'responded' || !elapsed(c.ms))) return false;
    calls += row.opening.length + row.usage.length;
  }
  return report.calls === calls && report.assessments === 2;
}

// Paired observations only. Negative values mean this run was slower.
export function compareLatency(baseline, current, {baselineUsesLocalEvidence=false}={}) {
  if (!comparable(baseline,!baselineUsesLocalEvidence) || !comparable(current,false) ||
      !(Date.parse(baseline.recordedAt) < Date.parse(current.recordedAt))) return null;
  const difference = (before,after)=>Math.round((before-after)*10)/10;
  const rows = cases.filter(c=>c.expected).map(({id})=>{
    const old = baseline.rows.find(row=>row.id===id);
    const now = current.rows.find(row=>row.id===id);
    const savedMs = {};
    for (const key of ['transcript','partner','assessment'])
      savedMs[key] = difference(old.timing[key],now.timing[key]);
    for (const key of ['submit','verify',...(baselineUsesLocalEvidence?['asr']:[])])
      savedMs[key] = difference(old.server[key],now.server[key]);
    savedMs.semantics = difference(old.server.understand+old.server.verify,now.server.understand+now.server.verify);
    return {id,callsSaved:old.usage.length-now.usage.length,savedMs};
  });
  return {baselineAt:new Date(baseline.recordedAt).toISOString(),rows};
}
