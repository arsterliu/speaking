const priceSource='https://help.aliyun.com/zh/model-studio/model-pricing';
const realtimeBeijing=entry=>entry.stage==='asr' && entry.model==='qwen3-asr-flash-realtime' && entry.pricingRegion==='China-Beijing';

export function summarizeCosts(entries=[], {scope='practice-only'} = {}) {
  const stages={};
  let knownEstimatedCny=0;
  let unknownCalls=0;
  for(const entry of entries) {
    const stage=stages[entry.stage] ??= {calls:0,unknownCalls:0,knownEstimatedCny:0};
    stage.calls++;
    let amount=null;
    if(entry.pricingRegion !== 'unsupported' && entry.ok !== false) {
      if(entry.model === 'qwen-plus' && ['understand','generate','check','translation'].includes(entry.stage)
        && Number.isSafeInteger(entry.usage?.prompt_tokens) && entry.usage.prompt_tokens >= 0 && entry.usage.prompt_tokens <= 128000
        && Number.isSafeInteger(entry.usage?.completion_tokens) && entry.usage.completion_tokens >= 0) amount=(entry.usage.prompt_tokens*0.8+entry.usage.completion_tokens*2)/1000000;
      if(entry.stage === 'asr' && entry.model === 'qwen3-asr-flash' && Number.isFinite(entry.inputSeconds) && entry.inputSeconds > 0) amount=entry.inputSeconds*0.00022;
      if(realtimeBeijing(entry) && Number.isFinite(entry.inputSeconds) && entry.inputSeconds>0) amount=entry.inputSeconds*0.00033;
      if(entry.stage === 'tts' && entry.model === 'qwen3-tts-flash' && Number.isSafeInteger(entry.usage?.characters) && entry.usage.characters > 0) amount=entry.usage.characters*0.00008;
    }
    if(amount === null) {unknownCalls++;stage.unknownCalls++;}
    else {knownEstimatedCny+=amount;stage.knownEstimatedCny+=amount;}
  }
  for(const stage of Object.values(stages)) stage.knownEstimatedCny=Number(stage.knownEstimatedCny.toFixed(8));
  return {scope,status:'estimate-not-account-bill',estimatedCny:unknownCalls ? null : Number(knownEstimatedCny.toFixed(8)),
    knownEstimatedCny:Number(knownEstimatedCny.toFixed(8)),unknownCalls,actualBilledCny:null,calls:entries.length,stages,priceSource,
    priceCheckedOn:entries.length && entries.every(realtimeBeijing)?'2026-12-13':'2026-10-03',
    exclusions:scope === 'fixed-audio-production' ? ['Codex及人工试听','一次性教材整理','实际练习'] : ['Codex及人工审核','一次性教材整理','固定音频制作'],discountAssumed:false};
}
