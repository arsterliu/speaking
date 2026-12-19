import test from 'node:test';
import assert from 'node:assert/strict';
import {assessmentBreakdown,compareLatency,latencyCall,summarizeLatency} from '../scripts/practice-latency-report.mjs';

const call = stage => ({stage,status:'responded',ms:50});
function sample(id) {
  const pass = id !== 'partial';
  const stages = ['asr','understand'];
  if (!pass) stages.push('check');
  if (id === 'cold') stages.push('tts');
  if (pass) stages.push('pronunciation');
  return {
    id,expected:pass,completed:pass,technical:false,asrMatch:true,partnerMatches:true,
    assessment:pass ? 'succeeded' : 'not_expected',
    timing:pass ? {transcript:500,partner:3000,assessment:7000}
      : {transcript:1200,partner:null,assessment:null},
    server:{submit:pass ? 2100 : 9000,asr:180,understand:250,verify:pass ? 0.5 : 800,
      ...(pass ? {localEvidence:0} : {}),voice:id === 'cold' ? 490 : 0},
    opening:id === 'cold' ? [call('tts')] : [],
    usage:stages.map(call),
  };
}
const run = () => ['cold','warm','partial'].map(sample);

test('测评失败仅保留允许的诊断字段，隐藏原话、地址和供应商报文',()=>{
  const base={stage:'pronunciation',status:'unknown',ms:15000};
  const diagnostic={version:1,outcome:'unknown',reason:'timeout',stage:'streaming',audioBytesSent:1800};
  assert.deepEqual(latencyCall({...base,transcript:'private',diagnostic:{...diagnostic,url:'signed',message:'private'}}),
    {...base,diagnostic});
  assert.deepEqual(latencyCall({...base,diagnostic:{...diagnostic,reason:'private'}}),base);
  assert.deepEqual(latencyCall({...call('pronunciation'),diagnostic:{...diagnostic,outcome:'succeeded',reason:'assessed'}}),call('pronunciation'));
  assert.deepEqual(latencyCall({...call('asr'),matched:true,diagnostic},'expected'),{...call('asr'),model:'expected'});
});

test('未知结果仍判失败，不将缺少成功反馈归因于录音评测参数',()=>{
  const rows=run(),warm=rows[1];
  warm.assessment='unknown';
  warm.timing.assessment=null;
  warm.usage.at(-1).status='unknown';
  const result=summarizeLatency(rows,{requireAssessmentTiming:true});
  assert.equal(result.valid,false);
  assert.equal(result.targetsMet,null);
  const issues=result.issues.filter(issue=>issue.startsWith('重复练习'));
  assert.match(issues.join(),/应完成一次发音测评/);
  assert.doesNotMatch(issues.join(),/反馈计时|分段计时|录音评测参数/);
});

test('发音反馈分段只组合时长，服务端计时原点不影响剩余等待上界',()=>{
  const trace={received:3,started:2203,ended:6903,waitRequests:3,waitApplied:2,recorded:true};
  const parts={sendToSubmitMs:300,submitToProviderMs:2200,providerMs:4700,providerToDisplayUpperMs:51,
    waitRequests:3,waitApplied:2,recorded:true};
  assert.deepEqual(assessmentBreakdown(trace,300,7251),parts);
  const shifted={...trace,received:100003,started:102203,ended:106903};
  assert.deepEqual(assessmentBreakdown(shifted,300,7251),parts);
  assert.equal(assessmentBreakdown(trace,null,7251),null);
  assert.equal(assessmentBreakdown({...trace,started:undefined},300,7251),null);
  assert.equal(assessmentBreakdown(trace,300,null),null);
});

test('新验收检查测评参数、账本、反馈等待次数和页面总时长，历史记录仍能读取',()=>{
  const rows=run(),options={requireAssessmentTiming:true};
  assert.equal(summarizeLatency(rows).valid,true);
  assert.equal(summarizeLatency(rows,options).valid,false);
  for(const row of rows.filter(row=>row.expected)){
    row.assessmentTiming=assessmentBreakdown({received:1,started:2001,ended:2051,
      recorded:true,waitRequests:1,waitApplied:1},100,row.timing.assessment);
  }
  assert.equal(summarizeLatency(rows,options).valid,true);
  for(const change of [
    {recorded:false},{waitRequests:0},{waitApplied:-1},{providerMs:Infinity},
    {providerMs:40,submitToProviderMs:2010},{submitToProviderMs:2300},
    {providerToDisplayUpperMs:-1},{sendToSubmitMs:null},
  ]){
    const bad=structuredClone(rows);
    Object.assign(bad[0].assessmentTiming,change);
    assert.equal(summarizeLatency(bad,options).valid,false);
  }
  rows[2].assessmentTiming=rows[0].assessmentTiming;
  assert.equal(summarizeLatency(rows,options).valid,false);
});

test('首次和复练分别计入速度目标，边界值通过，不完整回答可无伙伴音频',()=>{
  const rows = run();
  rows[1].timing.partner = 1500;
  const before = structuredClone(rows);
  const report = summarizeLatency(rows);
  assert.deepEqual(rows,before);
  assert.equal(report.valid,true);
  assert.deepEqual(report.issues,[]);
  assert.equal(report.targetsMet,true);
  assert.equal(report.successSamples,2);
  assert.deepEqual(report.metrics.partner,{count:2,meanMs:2250,maxMs:3000});
  assert.deepEqual(report.metrics.transcript,{count:2,meanMs:500,maxMs:500});
  assert.deepEqual(report.metrics.voice,{count:2,meanMs:245,maxMs:490});
  assert.deepEqual(report.metrics.submit,{count:2,meanMs:2100,maxMs:2100});
  rows[2].timing.partner = 8000;
  rows[2].usage.push(call('tts'));
  assert.deepEqual(summarizeLatency(rows),report);
});

test('有一条正例超时即不能满足目标，功能仍可通过，不能用均值掩盖慢的一轮',()=>{
  for (const key of ['transcript','partner']) {
    const rows = run();
    rows[0].timing[key] += 0.01;
    rows[1].timing[key] = 50;
    const report = summarizeLatency(rows);
    assert.equal(report.valid,true);
    assert.equal(report.targetsMet,false);
    assert.equal(report.successSamples,2);
  }
});

test('缺失、重复或意外输入不能冒充完整验收，报告不泄漏原始值',()=>{
  for (const rows of [null,[],[null],run().slice(0,2),[...run(),{id:'private-input'}],
    [sample('cold'),sample('cold'),sample('partial')]]) {
    const report = summarizeLatency(rows);
    assert.equal(report.valid,false);
    assert.ok(report.issues.length);
    assert.doesNotMatch(JSON.stringify(report),/private-input/);
  }
  const none = summarizeLatency([]);
  assert.equal(none.targetsMet,null);
  assert.deepEqual(none.metrics.submit,{count:0,meanMs:null,maxMs:null});
  const duplicate = summarizeLatency([...run(),sample('cold')]);
  assert.equal(duplicate.successSamples,1);
  assert.equal(duplicate.targetsMet,null);
});

test('正例的计时、识别、初判、本地证据审核、测评、缓存任一异常均排除该例，缺失不能按零统计',()=>{
  for (const change of [
    r=>{r.completed=false;}, r=>{r.expected=false;}, r=>{r.technical=true;}, r=>{r.asrMatch=false;}, r=>{r.partnerMatches=false;},
    r=>{r.timing.partner=null;}, r=>{r.timing.transcript=-1;}, r=>{r.timing.assessment=NaN;},
    r=>{r.server.asr=Infinity;}, r=>{delete r.server.verify;}, r=>{r.server.submit='100';},
    r=>{delete r.server.localEvidence;}, r=>{r.server.localEvidence=null;}, r=>{r.server.localEvidence=0.6;},
    r=>{r.usage[0].status='unknown';}, r=>{r.usage[1].ms=null;}, r=>{r.usage.push(call('check'));},
    r=>{r.usage.push(call('tts'));}, r=>{r.usage.push(call('unknown'));},
    ...['asr','understand','tts','pronunciation'].map(stage=>r=>{r.usage=r.usage.filter(c=>c.stage!==stage);}),
    ...['unknown','unassessable','missing','not_expected'].map(status=>r=>{r.assessment=status;}),
  ]) {
    const rows=run();
    change(rows[0]);
    const report=summarizeLatency(rows);
    assert.equal(report.valid,false,String(change));
    assert.equal(report.targetsMet,null);
    assert.equal(report.successSamples,1);
    assert.equal(report.metrics.submit.meanMs,2100);
  }
  const rows=run();
  rows[1].usage.push(call('tts'));
  assert.equal(summarizeLatency(rows).valid,false);
});

test('反例必须实际判定且未送评，误放行或技术失败时不能当作正确拒绝',()=>{
  for (const change of [
    r=>{r.completed=true;}, r=>{r.expected=true;}, r=>{r.technical=true;}, r=>{r.asrMatch=false;},
    r=>{r.server.assessmentInit=12;}, r=>{r.partnerMatches=false;},
    r=>{r.server.localEvidence=0;}, r=>{r.usage.push(call('check'));},
    r=>{r.assessment='missing';}, r=>{r.timing.assessment=123;}, r=>{r.usage.push(call('pronunciation'));},
    r=>{r.usage.pop();}, r=>{r.timing.transcript=null;}, r=>{r.usage.push(call('tts'));},
  ]) {
    const rows=run();
    change(rows[2]);
    const report=summarizeLatency(rows);
    assert.equal(report.valid,false,String(change));
    assert.equal(report.successSamples,2);
    assert.equal(report.targetsMet,true);
  }
});

function live(baseline=false) {
  const rows = run();
  if (baseline) for (const row of rows.filter(r=>r.expected)) {
    delete row.server.localEvidence;
    row.usage.splice(2,0,call('check'));
    row.server.verify = 800;
    row.server.understand = 300;
    row.server.submit += 700;
    row.timing.partner += row.id==='cold' ? 740.28 : 630;
    row.timing.assessment -= 100;
  }
  return {mode:'live',valid:true,recordedAt:baseline?'2026-12-12T16:21:58.880Z':'2026-12-12T17:30:00.000Z',
    calls:baseline?13:11,assessments:2,rows};
}

test('新旧真实记录按场景配对，保留变慢的项目，不重复累加本地审核耗时',()=>{
  const old=live(true),now=live();
  now.rows.reverse();
  now.rows[2].server.localEvidence=0.4;
  const before=structuredClone(old);
  const result=compareLatency(old,now);
  assert.deepEqual(old,before);
  assert.equal(result.baselineAt,old.recordedAt);
  assert.deepEqual(result.rows,['cold','warm'].map(id=>({id,callsSaved:1,
    savedMs:{transcript:0,partner:id==='cold'?740.3:630,assessment:-100,submit:700,semantics:849.5,verify:799.5}})));
  assert.equal(summarizeLatency(old.rows).valid,false);
});

test('不拿离线、缺失、审核证据不全或用量不一致的运行计算真实收益',()=>{
  assert.equal(compareLatency(null,live()),null);
  assert.equal(compareLatency(live(),live()),null);
  for (const change of [
    r=>{r.mode='offline';}, r=>{r.valid=false;}, r=>{r.recordedAt=null;}, r=>{r.failedAt='清理';},
    r=>{r.calls--;}, r=>{r.assessments--;}, r=>{delete r.rows[0].opening;}, r=>{r.rows.pop();},
    r=>{r.rows[2].completed=true;}, r=>{r.rows[0].timing.partner=null;},
    r=>{delete r.rows[1].server.verify;}, r=>{r.rows[0].usage.pop();},
  ]) {
    const old=live(true),now=live();
    change(old);
    assert.equal(compareLatency(old,now),null,String(change));
    change(now);
    assert.equal(compareLatency(live(true),now),null,String(change));
  }
  const now=live();
  delete now.rows[0].server.localEvidence;
  assert.equal(compareLatency(live(true),now),null);
});

test('转写优化与上一轮本地复核逐次对照，区分识别用时和页面显示用时',()=>{
  const prior=live(),now=live();
  prior.recordedAt='2026-12-12T16:34:08.734Z';
  prior.rows[0].timing.transcript+=450;
  prior.rows[0].server.asr-=50;
  const options={baselineUsesLocalEvidence:true};
  const [cold]=compareLatency(prior,now,options).rows;
  assert.equal(cold.callsSaved,0);
  assert.equal(cold.savedMs.transcript,450);
  assert.equal(cold.savedMs.asr,-50);
  assert.equal(compareLatency(live(true),now,options),null);
});
