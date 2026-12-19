import {jobRevisionScope,revisionChangeGroups,revisionChangeSections,changedText} from './course-revision.js';
import {createDesignHelpers} from './workspace-design.js';

function affectsJudgment(path) {
  if(/\.goal\.(?:completionCheck|expectedIntent|meaningZh)(?:\.|$)/u.test(path))return true;
  return path.includes('.goal.practice') && ['practice','variation','meaningZh','prompt','example','alternatives','points','labelZh','terms','id'].includes(path.split('.').at(-1));
}

export function createRevisionView({el,p,button},job,{activityCard,practiceDetails}={}) {
  const filling=job.requirements?.practiceMode==='fill';
  const {disclosure}=createDesignHelpers({el,p}),scope=jobRevisionScope(job),groups=revisionChangeGroups(job.diff??[]);
  const active=['queued','running'].includes(job.status),adopted=job.status==='adopted',known=Array.isArray(job.diff),total=groups.reduce((n,g)=>n+g.items.length,0);
  const root=el('article',{class:'revision-result','aria-label':'本次修改范围与改动'},
    el('header',{class:'revision-result-header'},p(active?'正在修改':adopted?'已采用的修改':job.status==='canceled'?'修改已结束':'修改候选','eyebrow'),el('h2',{},scope.label),
      p(job.requirements?.practiceMode==='fill'?'新增要点会用于判断回答是否完整。请对照原台词，确认没有增加必答条件，其他说法也符合原意。':scope.kind==='stage'?'修改范围仅限这个教学活动，其他活动保留。':'本次按以上范围修改课时内容。','revision-boundary')));
  if(!job.candidate)root.append(p('正在准备修改结果。完成后将在这里逐项展示变化，原工作稿仍保留。'));
  else{
    if(job.requirements?.feedback&&job.requirements.practiceMode!=='fill')root.append(el('section',{class:'revision-request'},el('h3',{},'本次修改要求'),p(job.requirements.feedback)));
    if(!filling)root.append(p('以下对照原工作稿，多次调整时也会包含此前保留的候选改动。','form-note'));
    if(!filling||!total||active)root.append(el('p',{class:'revision-change-count',role:'status'},known?total?`共 ${total} 项内容变化${active?' · 这是最近保存的候选，仍在继续处理':adopted?' · 已采用到当前工作稿':' · 尚未采用到工作稿'}`:'本次没有内容变化，原工作稿保持不变。':'这次记录没有保存差异明细，请对照原工作稿核对。'));
    if(total&&groups.every(g=>g.supporting))root.append(p('对话、目标和活动说明没有变化，只有课时资料更新。','revision-boundary'));
    function change(item){
      const practiceTurn=job.requirements?.practiceMode==='fill'&&item.path.match(/^activity:([^.]+)\.turns\.([^.]+)\.goal\.practice(?:\.|$)/u);
      const line=practiceTurn&&job.candidate.activities.find(a=>a.id===practiceTurn[1])?.package.turns.find(t=>t.id===practiceTurn[2]);
      if(line?.goal?.practice&&practiceDetails)return el('article',{class:'revision-change is-added'},
        el('header',{},el('h4',{},item.label),el('span',{class:'revision-change-kind'},adopted?'已采用':'新增')),
        el('div',{class:'revision-comparison'},
          el('div',{},p('原台词与教学目标','eyebrow'),p(line.text,'course-english'),p(line.goal.meaningZh,'form-note')),
          el('div',{},practiceDetails(line.goal.practice))));
      const parts=changedText(item.before,item.after),copy=(side)=>el('p',{class:`revision-change-copy is-${side}`},
        item[side]==null?(side==='before'?'原稿没有这段内容':'候选中已移除'):parts.prefix, item[side]==null?null:el(side==='before'?'del':'ins',{},parts[side]),item[side]==null?null:parts.suffix);
      return el('article',{class:`revision-change is-${item.kind}`},el('header',{},el('h4',{},item.label),el('span',{class:'revision-change-kind'},({added:'新增',removed:'移除',changed:'修改'})[item.kind])),
        line?p(line.text,'course-english'):null,
        line?p(line.goal.meaningZh,'form-note'):null,
        affectsJudgment(item.path)?p('这项变化可能影响学生回答的通过判定，请核对。','revision-judgment-note'):null,
        el('div',{class:'revision-comparison'},el('div',{},p('修改前','eyebrow'),copy('before')),el('div',{},p(adopted?'已采用内容':'修改候选','eyebrow'),copy('after'))));
    }
    function group(g,index){return el('section',{class:'revision-change-group',id:`revision-group-${index}`,'data-change-key':g.key,tabindex:'-1'},el('h3',{},g.title),
      ...(g.stageId&&!filling?revisionChangeSections(g).map(section=>el('section',{class:`revision-change-section is-${section.key}`},el('h4',{},`${section.title} · ${section.items.length} 项`),section.note?p(section.note,'form-note'):null,...section.items.map(change))):g.items.map(change)));}
    groups.forEach((g,index)=>root.append(g.supporting?disclosure(`同步更新的课时资料 · ${g.items.length} 项`,group(g,index)):group(g,index)));
    if(activityCard)root.append(disclosure(adopted?'查看已采用的完整课时':'查看完整课时（修改候选）',p('这里包含未改动的内容，便于检查整体衔接。','form-note'),...(job.candidate.activities??[]).map(activityCard)));
  }
  return {root,scope,groups,total,known,index:()=>el('nav',{class:'revision-change-index','aria-label':'本次改动位置'},p('本次修改范围','eyebrow'),p(scope.label,'revision-index-scope'),
    ...groups.filter(g=>!g.supporting).map(g=>button(g.title,()=>{const target=root.querySelector(`#revision-group-${groups.indexOf(g)}`);target?.scrollIntoView({block:'start'});target?.focus({preventScroll:true});},'quiet-button')))};
}
