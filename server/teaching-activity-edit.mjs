import { isDeepStrictEqual } from 'node:util';
import { requireValue } from './errors.mjs';

export function assertTeachingScope(proposal,activityId,stageId) {
  requireValue(stageId==null||typeof stageId==='string'&&stageId.length>0,'AUTHORING_INVALID','教学活动范围无效。');
  requireValue(!activityId||proposal?.activities.some(a=>a.id===activityId),'AUTHORING_INVALID','没有这个完整情境。');
  if(stageId!=null)requireValue(proposal?.activities.some(a=>a.id===activityId&&a.package.schemaVersion==='oral-scene-package-v1'&&a.package.stages.some(s=>s.id===stageId)),'AUTHORING_INVALID','没有这个教学活动，请重新选择修改范围。');
}

// Merge before validation: ignore any model changes outside the chosen stage.
// Roles, vocabulary and lesson settings are shared; editing those requires a
// whole-lesson revision. The normal sample remains an example, never evidence.
export function mergeTeachingActivity(input,existing,activityId,stageId) {
  assertTeachingScope(existing,activityId,stageId);
  const base=existing.activities.find(a=>a.id===activityId),candidate=Array.isArray(input?.activities)?input.activities.find(a=>a?.id===activityId):null;
  requireValue(Array.isArray(candidate?.package?.stages)&&Array.isArray(candidate?.package?.turns),'AUTHORING_INVALID','局部修改需要完整的教学活动及对话列表。');
  const stage=candidate.package.stages.find(s=>s?.id===stageId),turns=candidate.package.turns.filter(t=>t?.stageId===stageId);
  requireValue(stage&&turns?.length,'AUTHORING_INVALID','局部修改必须保留所选教学活动及其对话。');
  const merged=structuredClone(existing),pkg=merged.activities.find(a=>a.id===activityId).package;
  pkg.stages=pkg.stages.map(s=>s.id===stageId?structuredClone(stage):s);
  const first=pkg.turns.findIndex(t=>t.stageId===stageId);
  pkg.turns.splice(first,pkg.turns.filter(t=>t.stageId===stageId).length,...structuredClone(turns));
  // Keep facts outside the selected activity, including their original sources.
  requireValue(Array.isArray(candidate.package.facts),'AUTHORING_INVALID','教学活动的材料事实不完整。');
  const facts=candidate.package.facts.filter(f=>f?.phase===stageId);
  // Facts from different stages can be interleaved in source order.
  if(!isDeepStrictEqual(facts,pkg.facts.filter(f=>f.phase===stageId))){
    const factIndex=pkg.facts.findIndex(f=>f.phase===stageId),kept=pkg.facts.filter(f=>f.phase!==stageId);
    kept.splice(factIndex<0?kept.length:factIndex,0,...structuredClone(facts));pkg.facts=kept;
  }
  // Vocabulary entries can be phrases. Never expand an existing lesson into
  // individual words just because a teaching note or practice plan changed.
  const tokens=v=>String(v??'').match(/[A-Za-z]+(?:['’][A-Za-z]+)*/gu)??[];
  const turnWords=t=>[t.text,t.goal?.help?.keyword,t.goal?.help?.starter].flatMap(tokens);
  const key=word=>word.toLowerCase().replaceAll('’',"'");
  const known=new Set([...pkg.outputVocabulary.flatMap(tokens),
    ...base.package.turns.filter(t=>t.stageId===stageId).flatMap(turnWords)].map(key));
  for(const word of turns.flatMap(turnWords))if(!known.has(key(word))){known.add(key(word));pkg.outputVocabulary.push(word);}
  for(const sample of merged.samples.filter(s=>s.activityId===activityId&&s.kind==='normal')){
    const old=base.package.turns.filter(t=>t.speakerRoleId===sample.roleId),selected=old.filter(t=>t.stageId===stageId);
    const earlier=new Set(base.package.stages.slice(0,base.package.stages.findIndex(s=>s.id===stageId)).map(s=>s.id));
    if(sample.inputs.length!==old.length)continue;
    // Samples may intentionally paraphrase the script. Preserve them by role
    // and turn ID through insertions, removals and reordering.
    const start=old.filter(t=>earlier.has(t.stageId)).length;
    const previous=new Map(selected.map((t,i)=>[t.id,{text:t.text,input:sample.inputs[start+i]}]));
    const updated=turns.filter(t=>t.speakerRoleId===sample.roleId).map(t=>{
      const prior=previous.get(t.id);
      return prior&&prior.text===t.text?prior.input:t.text;
    });
    sample.inputs.splice(start,selected.length,...updated);
  }
  return merged;
}
