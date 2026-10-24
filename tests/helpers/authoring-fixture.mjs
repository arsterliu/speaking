import { readFile } from 'node:fs/promises';
const pkg = JSON.parse(await readFile(new URL('../../fixtures/oral-authoring-example.json',import.meta.url),'utf8'));
export function syntheticProposal(sources=[{id:'page-1',kind:'self-authored'}]) {
  const pack=JSON.parse(JSON.stringify(pkg).replaceAll('self-1',sources[0].id)); pack.sources=sources;
  return {schemaVersion:'course-proposal-v1',title:'教室对话',description:'合成课程制作验证',objectives:['描述动作','主动询问'],learnerNotes:'小学英语基础',assumptions:['电话设定为教学模拟'],
    activities:[{id:'first',title:'教室对话',type:'dialogue',minutes:10,prerequisites:[],package:pack}],samples:[{activityId:'first',kind:'normal',inputs:['The robot is drawing.','Where are you?','What are you doing?'],expected:'完成三个目标'}]};
}
export const syntheticUnderstanding={summary:'自编教室材料',facts:[{text:'The robot is drawing.',sourceId:'page-1',certainty:'explicit'}],questions:[],assumptions:['电话场景为模拟']};
export const syntheticReview={ready:true,issues:[],summary:'来源与流程检查通过，仍需人工审阅。'};
