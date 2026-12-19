import {requireValue} from './errors.mjs';
import {shape,stableJson,validateProposal} from './authoring-contract.mjs';
import {goalVariation} from './goal-variation.mjs';

const reasons={
  simple:'简短寒暄或回应，保留整体判断',
  open:'允许自由表达，不限定具体答案',
  context:'需要结合前文判断',
  legacy:'保留原有的换情境练习'
};
const key=({activityId,turnId})=>JSON.stringify([activityId,turnId]);
const scene=activity=>activity?.package?.schemaVersion==='oral-scene-package-v1';
export const sceneOnly=proposal=>!!proposal?.activities?.length && proposal.activities.every(scene);

// Use the same compatibility rule as the learner. Adding practice to an old
// exchange would otherwise silently disable its built-in variation.
function goals(proposal){
  return proposal.activities.flatMap(({id:activityId,package:pkg})=>
    pkg.turns.flatMap((turn,index)=>{
      if(!turn.goal)return [];
      const legacy=!turn.goal.practice && !!goalVariation({sceneDefinition:pkg,selectedRoleId:turn.speakerRoleId},turn.id);
      return [{activityId,turnId:turn.id,index,goal:turn.goal,legacy}];
    }));
}
export function practiceTargets(proposal){
  return goals(proposal).filter(item=>!item.goal.practice&&!item.legacy)
    .map(({activityId,turnId,index})=>({activityId,turnId,index}));
}

export function practiceSummary(proposal,outputs={}){
  if(!sceneOnly(proposal))return undefined;
  const all=goals(proposal);
  const prior=new Set(sceneOnly(outputs.base)?goals(outputs.base).filter(t=>t.goal.practice).map(key):[]);
  const skippedByKey=new Map((outputs.practicePlan??[]).map(item=>[key(item),item.skipReason]));
  const configured=all.filter(t=>t.goal.practice);
  const skipped=[];
  for(const item of all){
    if(item.goal.practice)continue;
    const reason=reasons[item.legacy?'legacy':skippedByKey.get(key(item))];
    if(reason)skipped.push({activityId:item.activityId,turnId:item.turnId,reason});
  }
  return {total:all.length,configured:configured.length,added:outputs.practicePlan?
    configured.filter(t=>!prior.has(key(t))).length:0,skipped};
}

function check(value,rule,path='practicePlan'){
  if(!value)throw Object.assign(new Error(rule),{code:'AUTHORING_INVALID',validationPath:path});
}

// A fill job can only return decisions for the explicit missing targets. The
// server rebuilds the full candidate from its immutable base on every repair.
export function validatePracticeGeneration(data,sources,base,mode){
  const fill=mode==='fill';
  if(fill){
    check(sceneOnly(base),'只能完善完整的情境课。');
    shape(data,['practicePlan']);
  }
  const {practicePlan=[],...content}=data??{};
  const candidate=fill?structuredClone(base):validateProposal(content,sources,{generated:true});
  check(sceneOnly(candidate),'需要完整的情境课。');
  const remaining=new Map(goals(candidate).filter(t=>!t.goal.practice&&!t.legacy).map(t=>[key(t),t]));
  check(Array.isArray(practicePlan)&&practicePlan.length<=remaining.size,'只对未配置的目标各给出一次处理结果。');
  const skipped=[];
  for(const [i,row] of practicePlan.entries()){
    const path='practicePlan.'+i;
    shape(row,['activityId','turnId','practice','skipReason']);
    const target=remaining.get(key(row));
    check(target,'目标重复、已有配置、受保护或不在本次范围内。',path);
    remaining.delete(key(row));
    const {activityId,turnId,goal}=target;
    if(Object.hasOwn(row,'practice')){
      check(!Object.hasOwn(row,'skipReason')&&row.practice,'请在补充练习和保留整体判断中二选一。',path);
      if(fill)shape(row.practice,['points','alternatives']);
      goal.practice=structuredClone(row.practice);
    }else{
      check(['simple','open','context'].includes(row.skipReason),'请说明保留整体判断的理由。',path);
      check(!goal.completionCheck?.concepts?.length,'已有明确完成条件，须按原概念编号配置要点。',path);
      skipped.push({activityId,turnId,skipReason:row.skipReason});
    }
  }
  check(!remaining.size,'遗漏以下表达目标，请逐项生成要点或说明保留整体判断的理由。'+
    [...remaining.values()].map(t=>t.activityId+'/'+t.turnId).join('、'));
  const normalized=validateProposal(candidate,sources);
  // Sources were already checked. Never rewrite historical source descriptors
  // or platform fields just because current generation defaults changed.
  if(fill)assertPracticeOnly(base,candidate);
  return {...(fill?candidate:normalized),practicePlan:skipped};
}

export function assertPracticeOnly(base,candidate){
  const copy=structuredClone(candidate);
  for(const {activityId,turnId,index} of practiceTargets(base)){
    const turn=copy.activities.find(a=>a.id===activityId)?.package.turns[index];
    if(turn?.id===turnId&&turn.goal?.practice){
      shape(turn.goal.practice,['points','alternatives']);
      delete turn.goal.practice;
    }
  }
  requireValue(stableJson(copy)===stableJson(base),'AUTHORING_CHANGED','完善表达要点不能修改原课稿或已有练习。',409);
}
