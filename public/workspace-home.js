import { homeGuidance } from './workspace-guidance.js';
export function createWorkspaceHomeViews({el,p,section,heading,api}) {
  async function view(main,area) {
    const data=await api(`/api/workspace/home?area=${area}`);
    const guidance=homeGuidance(data);
    const quietTeaching=area==='teach'&&!data.alerts.length&&!data.todo.some(item=>item.count>0)&&!(data.courseTodos??[]).length;
    document.title='我的工作台 · 开口小伙伴';
    const header=heading(data.scopeLabel,'我的工作台','集中处理课程待办；完整课程请进入课程管理。');
    if(!quietTeaching)header.append(el('div',{class:'actions home-top-actions'},...data.quickLinks.slice(0,2).map(link=>el('a',{class:'button-link secondary',href:link.href},link.title))));main.append(header);
    const find=key=>data.todo.find(t=>t.key===key);
    const candidates=[...data.todo.filter(t=>t.count>0),...(area==='teach'?[{key:'classes',title:'在读班级',count:data.classes,href:'/teach'}]:[]),find('review'),find('issues'),find('authoring')].filter(Boolean);
    const metrics=[...new Map(candidates.map(t=>[t.key,t])).values()].slice(0,3);
    const tiles=el('div',{class:`home-metrics metric-count-${metrics.length+(data.alerts.length?1:0)}`});
    for(const metric of metrics)tiles.append(el('a',{class:`home-metric${metric.count?' has-work':''}`,href:metric.count>0&&['authoring','returned','preview','review','publish'].includes(metric.key)?'#home-tasks':metric.href},p(metric.title,'form-note'),el('strong',{},String(metric.count)),p(metric.key==='classes'?'查看班级 →':metric.count?'打开处理 →':'暂无待处理','form-note')));
    if(data.alerts.length)tiles.append(el('a',{class:`home-metric${data.alerts.length?' has-work':''}`,href:'#home-alerts'},p('运行提醒','form-note'),el('strong',{},String(data.alerts.length)),p(data.alerts.length?'类提醒，查看详情 ↓':'当前没有提醒','form-note')));
    if(!quietTeaching&&(metrics.length||data.alerts.length))main.append(tiles);
    const tasks=section('待处理事项'),courseTodos=data.courseTodos??[],active=data.todo.filter(t=>t.count>0&&(!data.courseTodos||!['authoring','returned','preview','review','publish'].includes(t.key)));
    tasks.id='home-tasks';if(!active.length&&!courseTodos.length)tasks.append(el('div',{class:'home-empty'},el('h3',{},'目前没有待处理事项'),p(guidance.todo)));
    for(const group of courseTodos){
      const counts=[group.lessonCount?`${group.lessonCount} 个课时待处理`:null,group.courseCount?`${group.courseCount} 项课程准备待处理`:null].filter(Boolean).join(' · ');
      const box=el('details',{class:'home-task-group home-course-todo',open:''},
        el('summary',{class:'home-course-toggle'},el('span',{class:'home-course-chevron','aria-hidden':'true'},'›'),
          el('div',{class:'home-course-heading'},el('span',{class:'home-course-label'},'课程'),el('h3',{},group.title)),
          el('div',{class:'home-course-summary'},el('span',{class:'badge'},counts),el('span',{class:'home-course-toggle-label','aria-hidden':'true'},el('span',{class:'when-open'},'收起课时'),el('span',{class:'when-closed'},'展开课时')))));
      const row=item=>el('a',{class:'home-work-link home-lesson-todo',href:item.href},el('div',{},
        el('span',{class:'home-lesson-label'},item.kind==='course'?'课程准备':'课时'),el('strong',{},item.title),
        el('span',{class:`home-lesson-status${['生成未完成','需要核对问题','退回待修改','规划尚未完成'].includes(item.status)?' needs-attention':''}`},item.status)),
        el('span',{class:'home-lesson-action'},item.action?.replaceAll('小节','课时')??'查看详情',el('span',{'aria-hidden':'true'},' →')));
      const lessons=el('div',{class:'home-course-lessons'},...group.items.slice(0,3).map(row));
      if(group.items.length>3)lessons.append(el('details',{class:'home-course-more'},el('summary',{},`查看全部待办（另有 ${group.items.length-3} 项）`),...group.items.slice(3).map(row)));
      if(group.href)lessons.append(el('div',{class:'home-course-footer'},el('a',{href:group.href},group.overviewLabel?.replaceAll('小节','课时')??'查看全部课时',el('span',{'aria-hidden':'true'},' →'))));
      box.append(lessons);
      tasks.append(box);
    }
    for(const group of active){
      const box=el('article',{class:'home-task-group'},el('div',{class:'member-head'},el('h3',{},group.title),el('span',{class:'badge'},`${group.count} 项`)));
      for(const item of group.items)box.append(el('a',{class:'home-work-link',href:item.href},el('div',{},el('strong',{},item.title),p(item.status,'form-note')),el('span',{},item.action?.replaceAll('小节','课时')??'查看详情')));
      if(group.count>group.items.length)box.append(p(`还有 ${group.count-group.items.length} 项；处理后返回工作台可查看后续事项。`,'form-note'));
      tasks.append(box);
    }
    const reminders=section('运行提醒');reminders.id='home-alerts';reminders.tabIndex=-1;
    for(const alert of data.alerts){
      const row=el('article',{class:'home-alert'},el('h3',{},alert.title),p(alert.detail,'form-note'));
      for(const item of alert.items)row.append(el('a',{href:item.href,class:'home-alert-item'},el('strong',{},item.title),p(item.detail,'form-note')));
      row.append(el('a',{href:alert.href},'查看与处理 →'));reminders.append(row);
    }
    if(quietTeaching)main.append(el('section',{class:'home-clear',id:'home-tasks','aria-label':'待处理事项'},el('strong',{},'目前没有待处理事项'),p(guidance.emptyDetail,'form-note')));
    else main.append(data.alerts.length?el('div',{class:'home-columns'},tasks,reminders):tasks);
    const quickLinks=quietTeaching?[...data.quickLinks].sort((a,b)=>Number(b.href==='/teach')-Number(a.href==='/teach')):data.quickLinks;
    main.append(section('常用操作',el('div',{class:'home-shortcuts'},...quickLinks.map(link=>el('a',{class:'home-shortcut',href:link.href},el('strong',{},link.title),p(link.detail,'form-note'),el('span',{'aria-hidden':'true'},'→'))))));
  }
  return {view};
}
