// Derived only from saved scope and actual before/after values, never model claims.
const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const same=(a,b)=>canonical(a)===canonical(b);
export function describeRevisionScope(proposal,activityId,stageId) {
  const activity=proposal?.activities?.find(a=>a.id===activityId),stage=activity?.package?.stages?.find(s=>s.id===stageId);
  if(stageId)return {kind:'stage',activityId,stageId,title:stage?.titleZh??'已选教学活动',label:stage?`教学活动「${stage.titleZh}」`:'已选教学活动',lessonTitle:proposal?.title??'',activityTitle:activity?.title??''};
  if(activityId)return {kind:'scene',activityId,title:activity?.title??'已选完整情境',label:activity?`完整情境「${activity.title}」`:'已选完整情境',lessonTitle:proposal?.title??''};
  return {kind:'lesson',title:proposal?.title??'当前课时',label:'本课时全部内容',lessonTitle:proposal?.title??''};
}
export function jobRevisionScope(job) {
  if(job.requirements?.practiceMode==='fill')return {kind:'lesson',label:'本课时的表达要点',title:'完善表达要点'};
  return job.revisionScope??describeRevisionScope(job.candidate??{activities:(job.diff??[]).filter(d=>d.field.startsWith('activity:')).map(d=>d.before??d.after)},job.targetActivity,job.targetStage??job.requirements?.targetStage);
}

const labels={help:'帮助提示',goal:'目标与帮助',title:'名称',description:'介绍',objectives:'教学目标',learnerNotes:'学生基础说明',assumptions:'教学假设',minutes:'建议时长',prerequisites:'前置情境',
  practice:'目标练习',points:'表达要点',terms:'参考表达',hintZh:'按需提示',alternatives:'其他完整说法',variation:'换情境练习',prompt:'伙伴开场',
  titleZh:'活动名称',contextZh:'情境说明',nameZh:'角色名称',relationshipZh:'人物关系',playable:'是否可扮演',text:'台词',labelZh:'目标名称',meaningZh:'目标含义',expectedIntent:'交流意图',keyword:'关键词提示',starter:'句子开头提示',example:'完整示范',instruction:'任务引导',complete:'完成反馈',skipped:'未完成反馈',range:'范围引导',sourceIds:'材料来源',sources:'引用材料',textEn:'材料事实',certainty:'事实说明',phase:'所属活动',stageId:'所属活动',speakerRoleId:'说话人',addresseeRoleId:'交流对象',outputVocabulary:'练习词汇',samples:'预演样例',fixed:'整课反馈',facts:'材料事实',roles:'人物设定',prerequisiteNoteZh:'先备说明',versionLabel:'版本说明',published:'发布状态',reviewStatus:'审核状态',schemaVersion:'课程格式',platformTextVersion:'平台提示版本',id:'内容标识',sceneId:'情境标识',completionCheck:'完成条件',speechAct:'表达意图',concepts:'表达要点',entryText:'伙伴开场',continueText:'伙伴引导',instructionZh:'任务说明',learnerRoleZh:'学生角色',partnerRoleZh:'伙伴角色',roleTransitionZh:'人物衔接',partnerReply:'伙伴回应',demoRules:'模拟识别规则',demoFullRules:'完整表达模拟规则',rolePlan:'人物安排'};
function fieldLabel(key,parent) {
  if(parent==='variation')return ({titleZh:'情境名称',meaningZh:'学生任务',id:'情境标识'})[key]??labels[key];
  if(parent==='points')return ({labelZh:'要点名称',id:'要点标识'})[key]??labels[key];
  return labels[key];
}
export function practiceFieldPath(path) {
  let parent;
  return path.split('.').map(key=>{
    if(/^\d+$/u.test(key))return String(Number(key)+1);
    const label=Object.hasOwn(labels,key)?fieldLabel(key,parent):'设置';
    parent=key;
    return label;
  }).join(' · ');
}
function value(v,parent){
  if(v==null)return '';
  if(typeof v==='boolean')return v?'是':'否';
  if(typeof v==='string'||typeof v==='number')return String(v).replace(/^page-(\d+)$/u,'第 $1 页');
  if(Array.isArray(v))return v.map(item=>value(item,parent)).join('\n');
  if(Array.isArray(v.inputs))return `${({normal:'正常交流',negative:'否定或偏题',help:'求助',clarification:'澄清'})[v.kind]??'预演'}：${v.inputs.join(' → ')}\n预期：${v.expected}`;
  if(v.kind==='material-page')return v.page?`第 ${v.page} 页`:'所选材料';
  return Object.entries(v).filter(([k])=>!['id','activityId','roleId','materialId','schemaVersion','platformTextVersion'].includes(k)).map(([k,x])=>`${fieldLabel(k,parent)??({expected:'预期',inputs:'输入示例',exact:'表达示例'})[k]??'设置'}：${value(x,k)}`).join('\n');
}
export function revisionChangeGroups(differences=[]) {
  const groups=[],group=(key,title,extra={})=>{let g=groups.find(g=>g.key===key);if(!g){g={key,title,items:[],...extra};groups.push(g);}return g;};
  function add(g,label,before,after,path){if(same(before,after))return;const key=path.split('.').at(-1);g.items.push({label,before:before==null?null:value(before,key),after:after==null?null:value(after,key),path,kind:before==null?'added':after==null?'removed':'changed'});}
  function leaves(g,before,after,path='',prefix='',parent) {
    if(same(before,after))return;
    if(parent==='points'&&Array.isArray(before)&&Array.isArray(after)&&before.length===after.length){
      // Separate wording changes to a help message from changes to the evidence
      // used for this point. Keep the visible order when points are reordered.
      after.forEach((point,i)=>leaves(g,before[i],point,`${path}.${i}`,`${prefix} ${i+1} · ${point.labelZh}`,'points'));
      return;
    }
    if(before&&after&&typeof before==='object'&&typeof after==='object'&&!Array.isArray(before)&&!Array.isArray(after)){
      for(const key of new Set([...Object.keys(before),...Object.keys(after)]))leaves(g,before[key],after[key],path?`${path}.${key}`:key,[prefix,key==='help'?'':fieldLabel(key,parent)??'其他设置'].filter(Boolean).join(' · '),key);
    }else add(g,prefix||'内容',before,after,path);
  }
  for(const d of differences){
    if(!d.field.startsWith('activity:')){
      const support=d.field==='samples';add(group(support?'support':'lesson',support?'同步更新的课时资料':'课时信息',{supporting:support}),labels[d.field]??'课时设置',d.before,d.after,d.field);continue;
    }
    const a=d.before,b=d.after,id=b?.id??a?.id??d.field.slice(9),before=a?.package,after=b?.package;
    if(!a||!b){add(group(`scene:${id}`,`${b?'新增':'移除'}完整情境：${(b??a).title}`,{activityId:id}),'情境内容',a&&sceneText(a),b&&sceneText(b),d.field);continue;}
    if(before?.schemaVersion==='oral-scene-package-v1'&&after?.schemaVersion==='oral-scene-package-v1'){
      for(const stageId of new Set([...before.stages,...after.stages].map(s=>s.id))){
        const oldStage=before.stages.find(s=>s.id===stageId),newStage=after.stages.find(s=>s.id===stageId),title=(newStage??oldStage).titleZh;
        const g=group(`stage:${id}:${stageId}`,`教学活动 · ${title}`,{activityId:id,stageId});
        leaves(g,oldStage,newStage,`${d.field}.stages.${stageId}`);
        const oldTurns=before.turns.filter(t=>t.stageId===stageId),newTurns=after.turns.filter(t=>t.stageId===stageId);
        for(const turnId of new Set([...oldTurns,...newTurns].map(t=>t.id))){
          const old=oldTurns.find(t=>t.id===turnId),next=newTurns.find(t=>t.id===turnId),turn=next??old,roles=(next?after:before).roles;
          const speaker=roles.find(r=>r.id===turn.speakerRoleId)?.nameZh??'人物';
          if(!old||!next)add(g,`${speaker} · ${next?'新增对话':'移除对话'}`,old&&turnText(old,before),next&&turnText(next,after),`${d.field}.turns.${turnId}`);
          else{
            for(const key of ['text','speakerRoleId','addresseeRoleId','sourceIds','goal']){
              if(['speakerRoleId','addresseeRoleId'].includes(key))add(g,`${speaker} · ${labels[key]}`,before.roles.find(r=>r.id===old[key])?.nameZh,after.roles.find(r=>r.id===next[key])?.nameZh,`${d.field}.turns.${turnId}.${key}`);
              else leaves(g,old[key],next[key],`${d.field}.turns.${turnId}.${key}`,`${speaker} · ${labels[key]??'目标与帮助'}`);
            }
          }
        }
        if(oldTurns.length===newTurns.length&&oldTurns.every(t=>newTurns.some(n=>n.id===t.id))&&!same(oldTurns.map(t=>t.id),newTurns.map(t=>t.id)))add(g,'对话顺序',oldTurns.map(t=>t.text),newTurns.map(t=>t.text),`${d.field}.turnOrder.${stageId}`);
        add(g,'材料事实',before.facts.filter(f=>f.phase===stageId),after.facts.filter(f=>f.phase===stageId),`${d.field}.facts.${stageId}`);
      }
      const shared=group(`scene:${id}`,`完整情境 · ${b.title}`,{activityId:id});
      for(const key of new Set([...Object.keys(a),...Object.keys(b)]))if(key!=='package')leaves(shared,a[key],b[key],`${d.field}.${key}`,labels[key]??'情境设置');
      for(const key of new Set([...Object.keys(before),...Object.keys(after)]))if(!['stages','turns','facts','outputVocabulary'].includes(key))leaves(shared,before[key],after[key],`${d.field}.package.${key}`,labels[key]??'情境设置');
      if(!same(before.stages.map(s=>s.id),after.stages.map(s=>s.id)))add(shared,'教学活动顺序',before.stages.map(s=>s.titleZh),after.stages.map(s=>s.titleZh),`${d.field}.stageOrder`);
      add(group('support','同步更新的课时资料',{supporting:true}),'练习词汇',before.outputVocabulary,after.outputVocabulary,`${d.field}.outputVocabulary`);
    }else leaves(group(`scene:${id}`,`完整情境 · ${b.title}`,{activityId:id}),a,b,d.field);
  }
  return groups.filter(g=>g.items.length).sort((a,b)=>Number(!!a.supporting)-Number(!!b.supporting));
}
function turnText(t,pkg){return [pkg.roles.find(r=>r.id===t.speakerRoleId)?.nameZh+' → '+pkg.roles.find(r=>r.id===t.addresseeRoleId)?.nameZh,t.text,t.goal?value(t.goal):null].filter(Boolean).join('\n');}
function sceneText(a){const pkg=a.package;return [a.title,pkg.description,...(pkg.turns??[]).map(t=>turnText(t,pkg)),...(pkg.tasks??[]).map(t=>value(t))].filter(Boolean).join('\n');}
// Describe structural proximity, not whether a change was requested or necessary.
export function revisionChangeSections(group){
  const dialogue=[],related=[],other=[];
  const turnPath=path=>path.match(/^(.*\.turns\.[^.]+)(?:\.(.*))?$/u);
  const changedTurns=new Set(group.items.flatMap(item=>{const match=turnPath(item.path);return match&&(!match[2]||match[2]==='text')?[match[1]]:[];}));
  for(const item of group.items){
    const match=turnPath(item.path);
    if(match&&(!match[2]||match[2]==='text')||item.path.includes('.turnOrder.'))dialogue.push(item);
    else if(match&&changedTurns.has(match[1]))related.push(item);
    else other.push(item);
  }
  return [
    {key:'dialogue',title:'台词变化',items:dialogue},
    {key:'related',title:'同句关联调整',note:'这些字段属于台词已变化的话轮；请核对是否确有必要。',items:related},
    {key:'other',title:'其他变化',note:'这些改动不属于上述台词的同句话轮，采用候选时也会一并生效。',items:other}
  ].filter(section=>section.items.length);
}
export function changedText(before,after){
  const a=Array.from(before??''),b=Array.from(after??'');let start=0,end=0;
  while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
  return {prefix:a.slice(0,start).join(''),before:a.slice(start,a.length-end).join(''),after:b.slice(start,b.length-end).join(''),suffix:end?a.slice(-end).join(''):''};
}
