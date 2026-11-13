import {goalResultSummary} from './practice-results.js';
import {reviewCandidates} from './learning-review.js';

export function learningRecordDate(value,now=Date.now()) {
  const date=new Date(value),today=new Date(now);if(!Number.isFinite(date.getTime()))return '时间未知';
  const dayKey=d=>`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const yesterday=new Date(today);yesterday.setDate(today.getDate()-1);
  if(dayKey(date)===dayKey(today))return '今天';
  if(dayKey(date)===dayKey(yesterday))return '昨天';
  return date.toLocaleDateString('zh-CN',{...(date.getFullYear()!==today.getFullYear()?{year:'numeric'}:{}),month:'long',day:'numeric'});
}

export function learningHistory(ui,data,{reviewOnly=false,now=Date.now(),pathname='/learn'}={}) {
  const {el,p,field,empty,dateText}=ui;
  const stateLabels={active:'练习中',starting:'准备中',completed:'已完成',ended:'提前结束',stopped:'未完成 · 已结束',failed:'未开始'};
  const root=el('section',{class:'learning-history'}),results=el('div',{class:'learning-history-results'}),count=p('','form-note');count.setAttribute('role','status');
  const courseName=t=>t.courseTitle??t.title;
  const course=field('选择课程','historyCourse',{choices:[['','全部课程'],...[...new Set(data.tasks.map(courseName))].map(name=>[name,name])]}),period=field('时间范围','historyPeriod',{choices:[['all','全部保留记录'],['7','最近 7 天'],['30','最近 30 天']]});
  course.querySelector('select').value='';period.querySelector('select').value='all';
  const records=reviewOnly?reviewCandidates(data.records):data.records;
  const filterLabel=el('summary',{},'筛选记录'),filters=el('details',{class:'disclosure learning-history-filter-menu'},filterLabel,el('div',{class:'learning-history-filters'},course,period));
  function draw(){
    const name=course.querySelector('select').value,days=period.querySelector('select').value;
    filterLabel.textContent=`筛选 · ${name||'全部课程'} · ${days==='all'?'全部时间':`最近 ${days} 天`}`;
    const taskIds=new Set(data.tasks.filter(t=>courseName(t)===name).map(t=>t.id));
    const selected=records.filter(r=>(!name||taskIds.has(r.taskId))&&(days==='all'||Date.parse(r.startedAt)>=now-Number(days)*86400000)).sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt));
    count.textContent=`${selected.length} ${reviewOnly?'项待复习':'条练习记录'}`;
    results.replaceChildren(...selected.map(r=>{
      const task=data.tasks.find(t=>t.id===r.taskId),activity=task?.progress?.activities.find(a=>a.id===r.activityId),o=r.outcome??{},review=r.review;
      const suggestion=review?.pendingGoals?.length?`还可以练：${review.pendingGoals.slice(0,3).join('、')}`:review?.words?.length?`可以再练的词：${review.words.join('、')}`:o.help>0?'试着不用提示，再说一遍。':null;
      return el('article',{class:'learning-record'},el('div',{class:'member-head'},el('h3',{},task?.title??'历史练习'),el('span',{class:'badge'},`${r.rehearsal?'单句练习 · ':''}${stateLabels[r.status]??'已结束'}`)),
        activity&&activity.title!==task?.title?p(activity.title,'form-note'):null,el('time',{class:'form-note',datetime:r.startedAt,title:dateText(r.startedAt),'aria-label':dateText(r.startedAt)},learningRecordDate(r.startedAt,now)),
        p(`语音 ${o.spoken??0} 次${o.written?' · 历史文字 '+o.written+' 次':''} · 求助 ${o.help??0} 次`),review?.goalResults?p(goalResultSummary(review.goalResults)):null,suggestion?p(suggestion):null,
        el('a',{class:'button-link secondary',href:`${pathname}?session=${encodeURIComponent(r.id)}`},r.status==='active'?'查看当前练习':reviewOnly?'查看回顾并选择练习':'查看这次回顾'));
    }));
    if(!selected.length)results.append(empty(reviewOnly?'暂时没有待复习内容':'没有符合条件的记录',reviewOnly?'根据每个情境最近一次整课记录整理；没有建议不代表已经掌握全部内容。':'可以调整筛选条件，或回到我的练习开始一次练习。'));
  }
  course.querySelector('select').addEventListener('change',draw);period.querySelector('select').addEventListener('change',draw);
  root.append(el('h2',{},reviewOnly?'待复习':'练习记录'),p(reviewOnly?'根据最近一次整课的目标、提示和已有反馈整理。打开回顾后，可以选择当前可用的练习。':'按时间从近到远展示，语音、文字和单句练习分别记录。','form-note'),filters,count,results);draw();return root;
}
