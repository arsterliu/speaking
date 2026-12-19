import {inspectTencentReference} from './pronunciation-tencent.mjs';
import {createOralCourse} from './oral-course.mjs';
import {sceneExampleIssues} from './scene-example-check.mjs';

// Author diagnostics only. Automatic assessment uses the actual transcript.
export function courseExampleReview(proposal){
  const issues=[],references=[];
  let checked=0;
  for(const {title,package:pkg} of proposal.activities){
    const inspect=(text,label)=>{
      if(!text)return;
      const {issue,count}=inspectTencentReference(text);
      if(!issue)return;
      const problem={
        long:`共 ${count} 个英文单词，超过 30 词。建议分句练习。`,
        length:'文本过长，建议分句练习。',
        digits:'含数字，建议核对英文读法。',
        characters:'含不支持的字符或缺少英文单词，请检查分隔符和拼写。'
      }[issue];
      references.push({label:`${title} · ${label}`,text,problem});
    };
    if(pkg.schemaVersion==='oral-scene-package-v1'){
      const root=createOralCourse(pkg);
      for(const issue of sceneExampleIssues(root))issues.push({...issue,activity:title});
      const roles=new Map(root.availableRoles.map(r=>[r.id,r.nameZh]));
      for(const t of pkg.turns)if(roles.has(t.speakerRoleId)){
        checked++;
        inspect(t.text,`${roles.get(t.speakerRoleId)} · ${t.goal.labelZh}（${t.id}）`);
      }
    }else{
      for(const task of pkg.tasks)for(const goal of task.goals)
        inspect(goal.help?.example,`${task.titleZh} · ${goal.id}`);
    }
  }
  return {checked,issues,references};
}
