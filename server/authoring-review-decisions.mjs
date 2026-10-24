import {shape} from './authoring-contract.mjs';
import {requireValue} from './errors.mjs';
export function reviewDecisions(input,review){
  if(input===undefined)return [];
  requireValue(Array.isArray(input)&&input.length<=15,'AUTHORING_INVALID','复核处理意见无效。');
  const seen=new Set();
  return input.map(item=>{
    shape(item,['issueIndex','action']);
    requireValue(Number.isInteger(item.issueIndex)&&item.issueIndex>=0&&item.issueIndex<review.issues.length&&!seen.has(item.issueIndex)&&['verify','fix','keep'].includes(item.action),'AUTHORING_INVALID','复核意见已变化或处理方式无效。');
    seen.add(item.issueIndex);
    return {issueIndex:item.issueIndex,issue:review.issues[item.issueIndex],action:item.action};
  });
}
