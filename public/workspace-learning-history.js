import {goalResultSummary} from './practice-results.js';
import {reviewCandidates} from './learning-review.js';

// One card per assigned goal. A newer whole-lesson session can move a
// reminder to a different source, so prefer the role over the session ID.
export function reviewQueue(data){
  const delayed=[...(data.delayedReviews??[])];
  const assigned=(data.goalAssignments??[]).map(item=>{
    const roleId=item.roleId??data.records.find(r=>r.id===item.sessionId)?.learnerRoleId;
    const match=delayed.findIndex(r=>r.taskId===item.taskId&&r.activityId===item.activityId&&r.goalId===item.goalId
      &&(roleId?r.roleId===roleId:r.sessionId===item.sessionId));
    const due=match===-1?null:delayed.splice(match,1)[0];
    return {...item,roleId,assigned:true,...(due?{days:due.days}:{})};
  });
  return {assigned,delayed};
}

export function rehearsalSummary(record) {
  if(record.rehearsalKind!=='goal')return {kind:record.rehearsal?'单句练习':null};
  if(record.variantTitle)return {kind:'换情境练习',title:record.variantTitle};
  return {kind:'目标练习',title:record.review?.completedGoals?.[0]??record.review?.pendingGoals?.[0]};
}

export function learningRecordDate(value,now=Date.now()) {
  const date=new Date(value),today=new Date(now);if(!Number.isFinite(date.getTime()))return '时间未知';
  const dayKey=d=>`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const yesterday=new Date(today);yesterday.setDate(today.getDate()-1);
  if(dayKey(date)===dayKey(today))return '今天';
  if(dayKey(date)===dayKey(yesterday))return '昨天';
  return date.toLocaleDateString('zh-CN',{...(date.getFullYear()!==today.getFullYear()?{year:'numeric'}:{}),month:'long',day:'numeric'});
}

export function learningHistory(ui,data,{reviewOnly=false,now=Date.now(),pathname='/learn',hasHeading=false,reviewCard}={}) {
  const {el,p,field,empty,dateText}=ui;
  const stateLabels={active:'练习中',starting:'准备中',completed:'已完成',ended:'提前结束',stopped:'未完成 · 已结束',failed:'未开始'};
  const root=el('section',{class:'learning-history'}),results=el('div',{class:'learning-history-results'}),count=p('','form-note');count.setAttribute('role','status');
  const courseName=t=>t.courseTitle??t.title;
  const course=field('选择课程','historyCourse',{choices:[['','全部课程'],...[...new Set(data.tasks.map(courseName))].map(name=>[name,name])]}),period=field('时间范围','historyPeriod',{choices:[['all','全部保留记录'],['7','最近 7 天'],['30','最近 30 天']]});
  course.querySelector('select').value='';period.querySelector('select').value='all';
  const records=reviewOnly?reviewCandidates(data.records):data.records;
  const {assigned,delayed}=reviewOnly&&reviewCard?reviewQueue(data):{assigned:[],delayed:[]};
  const types=[['all','全部类型'],['lesson','整课'],['goal','目标练习'],['variant','换情境练习'],['sentence','单句练习']];
  const typeOf=r=>!r.rehearsal?'lesson':r.rehearsalKind!=='goal'?'sentence':r.variantTitle?'variant':'goal';
  const type=reviewOnly?null:field('练习类型','historyType',{choices:types});
  const typeInput=type?.querySelector('select');
  if(typeInput)typeInput.value='all';
  const filterLabel=el('summary',{},'筛选记录'),filters=el('details',{class:'disclosure learning-history-filter-menu'},filterLabel,el('div',{class:'learning-history-filters'},course,period,type));
  const reset=el('button',{type:'button',class:'secondary small'},'清除筛选');
  reset.addEventListener('click',()=>{
    course.querySelector('select').value='';period.querySelector('select').value='all';
    if(typeInput)typeInput.value='all';
    draw();filterLabel.focus();
  });
  function draw(){
    const name=course.querySelector('select').value,days=period.querySelector('select').value;
    const kindFilter=typeInput?.value??'all';
    const filtering=!!name||days!=='all'||kindFilter!=='all';
    const active=[name,days==='all'?'':`最近 ${days} 天`,kindFilter==='all'?'':types.find(([k])=>k===kindFilter)?.[1]].filter(Boolean);
    filterLabel.textContent=filtering?`筛选 · ${active.join(' · ')}`:reviewOnly?'按课程或时间筛选':'按课程、时间或练习类型筛选';
    const taskIds=new Set(data.tasks.filter(t=>courseName(t)===name).map(t=>t.id));
    const selected=records.filter(r=>(!name||taskIds.has(r.taskId))&&(days==='all'||Date.parse(r.startedAt)>=now-Number(days)*86400000)&&(kindFilter==='all'||typeOf(r)===kindFilter)).sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt));
    // A teacher's open assignment has no practice date. A record-date filter
    // must not hide it before the student has practised.
    const due=[...assigned.filter(r=>!name||taskIds.has(r.taskId)),
      ...delayed.filter(r=>(!name||taskIds.has(r.taskId))&&(days==='all'||Date.parse(r.practicedAt)>=now-Number(days)*86400000))];
    count.textContent=`${selected.length+due.length} ${reviewOnly?'项待复习':'条练习记录'}`;
    results.replaceChildren(...due.map(item=>reviewCard(item)),...selected.map(r=>{
      const task=data.tasks.find(t=>t.id===r.taskId),activity=task?.progress?.activities.find(a=>a.id===r.activityId),o=r.outcome??{},review=r.review;
      const pending=review?.focusGoals??review?.pendingGoals,role=activity?.roles?.find(a=>a.id===r.learnerRoleId);
      const {kind,title}=rehearsalSummary(r);
      const words=review?.words??[];
      const suggestion=pending?.length?(r.variantTitle?'可以再练这个情境。':`再练目标 · ${pending.slice(0,3).join('、')}`):
        !words.length&&!review?.focusGoals&&o.help>0?'试着不用提示，再说一遍。':null;
      const focus=r.status!=='active'&&(suggestion||words.length>0)?el('div',{class:'learning-suggestion'},
        suggestion?p(suggestion):null,words.length?el('div',{class:'review-words'},'再练的词',...words.map(word=>el('strong',{lang:'en'},word))):null):null;
      const context=[title,role&&`扮演${role.nameZh}`,activity?.title!==task?.title&&activity?.title].filter(Boolean);
      const facts=[o.spoken&&`语音 ${o.spoken} 次`,o.written&&`打字 ${o.written} 次`,o.help&&`求助 ${o.help} 次`].filter(Boolean);
      return el('article',{class:'learning-record'},
        el('div',{class:'record-meta'},el('span',{class:'badge'},[kind??'整课',stateLabels[r.status]??'已结束'].join(' · ')),
          el('time',{class:'form-note',datetime:r.startedAt,title:dateText(r.startedAt),'aria-label':dateText(r.startedAt)},learningRecordDate(r.startedAt,now))),
        el('h3',{},task?.title??'历史练习'),context.length?p(context.join(' · '),'form-note'):null,
        !reviewOnly&&facts.length?p(facts.join(' · '),'record-facts'):null,
        !reviewOnly&&review?.goalResults?el('details',{class:'record-goals'},el('summary',{},'目标完成情况'),p(goalResultSummary(review.goalResults),'form-note')):null,
        focus,el('a',{class:reviewOnly?'button-link':'button-link secondary',href:`${pathname}?session=${encodeURIComponent(r.id)}${reviewOnly?'&from=review':''}`},r.status==='active'?'查看当前练习':reviewOnly?'查看回顾并选择练习':'查看这次回顾'));
    }));
    if(!selected.length&&!due.length)results.append(empty(filtering?'没有符合条件的记录':reviewOnly?'暂时没有待复习内容':'还没有练习记录',
      filtering?'换个筛选条件，或清除筛选查看全部。':reviewOnly?'有新的复习建议时，会显示在这里。':'完成第一次练习后，可以在这里回看。'));
    reset.hidden=!filtering;
  }
  course.querySelector('select').addEventListener('change',draw);period.querySelector('select').addEventListener('change',draw);
  typeInput?.addEventListener('change',draw);
  if(!hasHeading)root.append(el('h2',{},reviewOnly?'待复习':'练习记录'));
  const intro=assigned.length?'先练老师布置的目标。按时间筛选时，老师布置的待办仍会保留。':
    delayed.length?'先试试之前独立说过的目标，也可以回顾整课。':'按情境和角色，整理最近一次整课的复习建议。';
  root.append(p(reviewOnly?intro:'整课和单独复练分开记录。','form-note'),filters,el('div',{class:'history-count'},count,reset),results);draw();return root;
}
