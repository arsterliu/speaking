import {workspacePage} from './workspace-routes.js';
import {memberLabels} from './workspace-organization.js';
// Classroom views share the authenticated shell; no identity is read from browser storage.
import {createDesignHelpers,recordingStatus} from './workspace-design.js';
export function createTeachingViews(ui) {
  const { el, p, button, field, form, empty, section, heading, api, current, render, notice, dateText } = ui;
  const {disclosure,searchableList,confirmAction}=createDesignHelpers({el,p});
  const query = new URLSearchParams(workspacePage().query);
  const labels = { active:'已确认',not_recorded:'待学生确认',expired:'已到期',revoked:'已停止',superseded:'待重新确认',outdated:'待重新确认' };
  const consentBadge = auth => el('span',{class:`badge ${auth.allowed?'':'dim'}`},labels[auth.status] || '待核对');
  const areaLinks=(area,view,items)=>{
    const selected=query.get('intent')==='create-course'?'authoring':view;
    return el('div',{class:'nav-group-links',role:'group','aria-label':area==='org'?'机构管理内容':'教学内容'},
      ...items.map(([value,label])=>el('a',{href:area==='teach'&&value==='classes'?'/teach':`/${area}?view=${value}`,'aria-current':selected===value?'page':undefined},label)));
  };
  const teacherTabs=(view,{canAuthor,canReview,canPublish}={})=>areaLinks('teach',view??'classes',[
    ['classes','我的班级'],['students','学生档案'],['profile','我的资料'],
    ...(canAuthor?[['materials','我的编课材料'],['authoring','课程制作']]:[]),
    ...(canReview||canPublish?[['review','内容审核']]:[]),['published','发布课程'],['issues','课程问题']
  ]);
  const orgTabs = view => areaLinks('org',view,[
    ['classes','班级管理'],['teachers','教师档案'],['students','学生档案'],['members','角色与权限'],['courses','可用课程'],['materials','课件材料'],['authoring','课程制作'],['review','内容审核'],['published','发布课程'],['issues','课程问题']
  ]);
  const check = text => el('label',{class:'check-field'},el('input',{type:'checkbox',name:'confirmed',required:'',value:'yes'}),el('span',{},text));
  const base = area => `/api/${area}/${current().tenant.id}`;
  const canManage=()=>current()?.membership.roles.some(role=>['org_owner','org_admin'].includes(role));
  async function stopConsent(area, pupil) {
    if(!await confirmAction(`停止 ${pupil.displayName} 的录音授权？`,'请核对学生姓名后再停止授权。','停止授权')) return;
    await api(`${base(area)}/students/${pupil.id}/authorization`,{method:'DELETE',body:{reason:'learner_request'}});
    await render(); notice('录音授权已停止，已开启的学生模式同时失效。');
  }
  async function organization(main) {
    const access=current(),view=['students','courses'].includes(query.get('view'))?query.get('view'):'classes';
    document.title=`${{classes:'班级管理',students:'学生与授权',courses:'可用课程'}[view]} · ${access.tenant.name}`;
    main.append(heading(null,{classes:'班级管理',students:'学生档案',courses:'可用课程'}[view],{classes:'安排教师和学生，查看班级任务。',students:'维护学生档案，逐人核对录音授权。',courses:'选择课程，安排适合学生的练习。'}[view]));
    ui.organizationViews.service(main,view==='classes'&&!query.get('class'));
    return view==='classes'?classes(main):view==='courses'?courses(main):students(main);
  }
  async function courses(main) {
    const items=await api(`${base('org')}/courses`),list=section('本机构可用课程');
    if(!items.length)list.append(empty('还没有可用课程','本机构发布的私有课程和平台发布的公共课程会出现在这里。可先准备并审核本机构课程，或联系平台管理员确认公共课程。'),el('a',{href:'/org?view=authoring'},'准备本机构课程'));
    else searchableList(list,{label:'查找课程',placeholder:'课程名称或练习目标',rows:items.map(item=>({
      node:el('article',{class:'member'},el('div',{class:'member-head'},el('h2',{},item.title),el('span',{class:'badge'},`${item.steps} 步练习`)),p(item.description),
        p(`课程版本发布于 ${dateText(item.publishedAt)}`,'form-note'),disclosure('查看练习步骤',el('ol',{class:'course-outline'},...(item.preview??[]).map(step=>el('li',{},p(step.instruction),step.opening?p(step.opening,'course-english'):null)))),
        el('a',{href:'/org?view=classes'},'选择班级并布置')),
      text:`${item.title} ${item.description}`,tags:[]
    }))});
    main.append(list);
  }
  async function classes(main) {
    const selected=query.get('class');
    if(selected)return manageClass(main,selected);
    const [groups,members]=await Promise.all([api(`${base('org')}/classes`),current().serviceAvailable?api(`${base('org')}/members`):[]]);
    const memberName=memberLabels(members);
    let directory=groups.length?ui.organizationViews.classList(groups):
      empty('还没有班级',current().serviceAvailable?'有教师账号后，即可建班并添加学生。':'机构服务恢复后可新建班级。');
    if(current().serviceAvailable){
      const teachers=members.filter(m=>m.status==='active'&&m.roles.includes('teacher'));
      const output=el('div',{class:'directory-output'});
      const create=disclosure('新建班级',teachers.length?form('建立班级',[
        field('班级名称','name',{maxlength:'80'}),
        field('授课教师','teacherId',{required:'',choices:[['','请选择'],...teachers.map(t=>[t.id,memberName(t)])]}),
        el('label',{class:'form-field'},el('span',{},'新学生名单（可选，每行一位，最多 20 位）'),el('textarea',{name:'names',rows:'5',maxlength:'1620'})),
        p('此处会创建新学生账号。同名不会自动合并；已有学生请建班后从现有名单加入。','form-note')
      ],async data=>{
        const studentNames=data.names.split(/\r?\n/u).map(n=>n.trim()).filter(Boolean);
        const result=await api(`${base('org')}/class-setup`,{method:'POST',body:{name:data.name,teacherId:data.teacherId,studentNames}});
        create.hidden=true;
        const next=button('继续新建班级',async()=>{
          if(result.accounts.length&&!await confirmAction('已保存新学生的初始密码？','继续后将清除本页显示的临时登录信息。','已保存，继续'))return;
          output.replaceChildren();
          create.querySelector('form').reset();create.hidden=false;create.open=true;
          create.querySelector('[name=name]').focus();
        });
        const success=section(`${result.group.name} 已创建`,
          ...result.accounts.map(a=>p(`${a.name} · 账号 ${a.login} · 初始密码 ${a.temporaryPassword}`)),
          result.accounts.length?p('初始密码仅本次显示，请先分别保存并交给学生，勿发到班级群。','step-note'):null,
          el('div',{class:'actions'},el('a',{href:`/org/classes?class=${result.group.id}`},'管理这个班级 →'),next));
        output.replaceChildren(success);
        // The setup endpoint creates a single teacher relationship and only new, unconfirmed students.
        const teacher=teachers.find(t=>t.id===data.teacherId);
        groups.push({...result.group,teachers:[{...teacher,eligible:true}],studentCount:result.accounts.length,authorizedCount:0});
        const updated=ui.organizationViews.classList(groups);
        directory.replaceWith(updated);directory=updated;
        success.tabIndex=-1;success.focus();
      }):el('a',{href:'/org/teachers'},'先创建教师账号 →'));
      create.open=!groups.length;main.append(create,output);
    }
    main.append(directory);
  }

  async function manageClass(main,id) {
    const [group,members]=await Promise.all([api(`${base('org')}/classes/${id}`),api(`${base('org')}/members`)]);
    const memberName=memberLabels(members);
    const byId=new Map(members.map(m=>[m.id,m]));
    main.append(el('a',{class:'class-return',href:'/org/classes'},'← 所有班级'));
    const info=section(group.name,p(group.status==='active'?'在读班级':'此班级已归档，成员关系保留。'));
    if(current().serviceAvailable) {
      const editor=form('保存班级',[field('班级名称','name',{value:group.name,maxlength:'80'}),field('班级状态','status',{choices:[['active','在读'],['archived','归档']]})],async data=>{
        if(data.status==='archived'&&group.status==='active'&&!await confirmAction(`归档 ${group.name}？`,'将暂停本班教学，师生关系和已保存的记录保留。恢复班级后可继续安排练习。','确认归档',true))return;
        await api(`${base('org')}/classes/${id}`,{method:'PATCH',body:data}); await render(); notice('班级已更新。',{transient:true});
      }); editor.elements.status.value=group.status; info.append(disclosure('编辑班级信息',editor));
    }
    main.append(info);
    for(const [kind,title,role] of [['teachers','任教教师','teacher'],['students','班级学生','student']]) {
      const list=section(`${title} · ${group[kind].length}`);
      list.classList.add('org-roster');
      const assigned=new Set(group[kind].map(x=>x.id));
      const candidates=members.filter(m=>m.status==='active'&&m.roles.includes(role)&&!assigned.has(m.id));
      const eligibleCount=group[kind].filter(person=>person.eligible).length;
      if(!eligibleCount&&group.status==='active')list.append(p(`暂无可用的${title}。`,'org-warning'));
      if(current().serviceAvailable&&group.status==='active') {
        if(candidates.length)list.append(form(kind==='teachers'?'安排任教':'加入班级',[
          field(kind==='teachers'?'选择教师':'选择学生','membershipId',{required:'',choices:[['','请选择'],...candidates.map(m=>[m.id,memberName(m)])]})
        ],async data=>{await api(`${base('org')}/classes/${id}/${kind}`,{method:'PUT',body:{...data,status:'active'}});await render();notice('已加入班级。',{transient:true});}));
        else list.append(el('a',{href:`/org/${kind}`},kind==='teachers'?'前往教师档案添加教师 →':'前往学生档案添加学生 →'));
      }
      const rows=group[kind].map(person=>{
        const member=byId.get(person.id),name=memberName(person);
        const reason=member?.status==='suspended'?'成员已停用':member?.status==='removed'?'成员已移除':
          !member?.roles.includes(role)?'角色与班级安排不符':'账号不可用，请联系平台管理员核对';
        const facts=el('div',{},el('h3',{},name),person.eligible?
          p(kind==='students'?`${person.studentNumber||'未填学号'} · ${person.grade||'未填年级'}`:'已分配任教','form-note'):p(reason,'org-warning'));
        const last=kind==='teachers'&&person.eligible&&eligibleCount===1&&group.status==='active';
        const node=el('article',{class:'roster-row'},facts,kind==='students'&&person.eligible?consentBadge(person.authorization):null,
          el('a',{href:person.eligible?`/org/${kind}?person=${person.id}`:`/org/members?member=${person.id}&fromClass=${id}`},person.eligible?'查看档案':'核对成员'),
          button('移出班级',async()=>{
            if(!await confirmAction(`将 ${name} 移出${group.name}？`,(last?'移出后本班将没有可用的任教教师。':'')+'仅移出本班，保留机构成员身份和已保存的记录。','移出班级',true))return;
            await api(`${base('org')}/classes/${id}/${kind}`,{method:'PUT',body:{membershipId:person.id,status:'removed'}});await render();notice('班级关系已更新。',{transient:true});
          },'danger small'));
        return {node,text:[person.displayName,person.id,person.studentNumber].join(' '),tags:[person.eligible?'eligible':'unavailable']};
      });
      rows.sort((a,b)=>Number(a.tags[0]==='eligible')-Number(b.tags[0]==='eligible'));
      if(rows.length>5)searchableList(list,{label:`查找${title}`,rows,filters:[['all','全部'],['unavailable','身份待核对'],['eligible','身份可用']]});
      else list.append(...rows.map(row=>row.node));
      main.append(list);
    }
    await ui.learningViews.assignments(main,group,'org');
  }
  async function students(main){return ui.profileViews.directory(main,'student');}
  async function teacher(main) {
    const access=current(),groups=await api(`${base('teach')}/classes`),id=query.get('class');
    document.title='教学工作台 · 开口小伙伴';
    if(!id)main.append(heading(null,'我的班级','选择班级，布置练习或查看班级报告。'));
    if(!access.serviceAvailable) main.append(p('机构服务暂未开放，仍可查看名单和停止录音授权。','step-note'));
    if(id) {
      const group=await api(`${base('teach')}/classes/${id}`);
      main.append(el('a',{class:'class-return',href:'/teach'},'← 我的班级'));
      main.append(heading(null,group.name,`${group.students.length} 位学生`));
      await ui.learningViews.assignments(main,group);
      const list=section('班级学生');
      for(const pupil of group.students)list.append(el('article',{class:'roster-row'},el('div',{},el('h3',{},pupil.displayName),p(`${pupil.studentNumber||'未填学号'} · ${pupil.grade||'未填年级'}`)),consentBadge(pupil.authorization),el('a',{href:`/teach?view=students&person=${pupil.id}`},'查看档案')));
      if(!group.students.length) list.append(...[empty('等待学生加入',canManage()?'请在班级管理中安排学生入班。':'请联系机构管理员安排学生入班。'),canManage()?el('a',{href:`/org?view=classes&class=${group.id}`},'安排班级学生'):null].filter(Boolean));
      main.append(list);return;
    }
    const cards=el('div',{class:'workspace-grid'});
    for(const group of groups) cards.append(el('a',{class:'workspace-card class-link',href:`/teach?class=${group.id}`},
      el('h2',{},group.name),p(`${group.studentCount} 位学生 · ${group.authorizedCount} 位已确认`),el('span',{},'查看班级 →')));
    main.append(cards.children.length?cards:empty('还没有任教班级',canManage()?'请在班级管理中为自己安排任教班级。':'机构管理员安排好班级后，会显示在这里。','◇'));
    if(!cards.children.length&&canManage())main.append(el('a',{href:'/org?view=classes'},'管理任教班级'));
  }
  async function learner(main) {
    const data=await api(`${base('learn')}/learning`),pupil=data.student;
    if(document.hidden||!main.isConnected)return;
    document.title='我的学习 · 开口小伙伴';
    const learningPage=query.get('view');
    if(learningPage==='profile')return ui.profileViews.detail(main,pupil.id,'learn');
    if(learningPage==='family')return ui.profileViews.studentFamily(main);
    if(learningPage==='voice')return ui.profileViews.voice(main,pupil);
    if(!query.has('session')){
      const title=learningPage==='history'?'练习记录':learningPage==='review'?'待复习':`你好，${pupil.displayName}`;
      main.append(heading(current().tenant.name,title));
      if(!learningPage&&data.familyConfirmationDueAt)main.append(el('a',{class:'step-note family-pending',href:'/learn?view=family'},
        el('strong',{},'有家长申请关联，去确认 →'),el('span',{},`请在 ${dateText(data.familyConfirmationDueAt)} 前完成确认和机构核对`)));
      if(!pupil.authorization.allowed)main.append(section(`录音授权 · ${recordingStatus(pupil.authorization)}`,el('a',{href:'/learn?view=voice',class:'button-link secondary'},'前往语音与设备')));
    }
    await ui.learningViews.learner(main);
    if(!query.has('session'))main.append(disclosure('我的班级',...data.classes.map(c=>p(c.name))));
  }
  return {organization,orgTabs,teacherTabs,teacher,learner};
}
