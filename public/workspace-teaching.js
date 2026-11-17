import {workspaceLocation as location} from './workspace-routes.js';
// Classroom views share the authenticated shell; no identity is read from browser storage.
import { createDesignHelpers } from './workspace-design.js';
export function createTeachingViews(ui) {
  const { el, p, button, field, form, empty, section, heading, api, current, render, notice, dateText } = ui;
  const {disclosure,searchableList,confirmAction}=createDesignHelpers({el,p});
  const query = new URLSearchParams(location.search);
  const labels = { active:'已确认',not_recorded:'待学生确认',expired:'已到期',revoked:'已停止',superseded:'待重新确认',outdated:'待重新确认' };
  const consentBadge = auth => el('span',{class:`badge ${auth.allowed?'':'dim'}`},labels[auth.status] || '待核对');
  const orgTabs = view => el('nav',{class:'subnav','aria-label':'机构管理内容'},...[
    ['classes','班级管理'],['teachers','教师档案'],['students','学生档案'],['members','角色与权限'],['courses','可用课程'],['materials','课件材料'],['authoring','课程制作'],['review','内容审核'],['published','发布课程'],['issues','课程问题']
  ].map(([value,label])=>el('a',{href:`/org?view=${value}`,'aria-current':view===value?'page':undefined},label)));
  const check = text => el('label',{class:'check-field'},el('input',{type:'checkbox',name:'confirmed',required:'',value:'yes'}),el('span',{},text));
  const base = area => `/api/${area}/${current().tenant.id}`;
  const canManage=()=>current()?.membership.roles.some(role=>['org_owner','org_admin'].includes(role));
  async function stopConsent(area, pupil) {
    if(!await confirmAction(`停止 ${pupil.displayName} 的录音授权？`,'已开启的学生模式会同时结束。重新授权需由机构核对材料后登记。','停止授权')) return;
    await api(`${base(area)}/students/${pupil.id}/authorization`,{method:'DELETE',body:{reason:'learner_request'}});
    await render(); notice('录音授权已停止，已开启的学生模式同时失效。');
  }
  async function organization(main) {
    const access=current(),view=['students','courses'].includes(query.get('view'))?query.get('view'):'classes';
    document.title=`${{classes:'班级管理',students:'学生与授权',courses:'可用课程'}[view]} · ${access.tenant.name}`;
    main.append(heading('机构管理',access.tenant.name,{classes:'把教师与学生安排到合适的班级。',students:'维护学生档案，逐人核对录音授权。',courses:'查看本机构可用课程，安排适合学生的练习。'}[view]),orgTabs(view));
    if(!access.serviceAvailable) main.append(p('机构服务暂未开放，仍可移除教学关系或停止录音授权。','step-note'));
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
    const groups=await api(`${base('org')}/classes`),selected=query.get('class');
    if(selected) return manageClass(main,selected);
    const cards=el('div',{class:'workspace-grid'});
    for(const group of groups) cards.append(el('article',{class:'workspace-card'},el('span',{class:'badge'},group.status==='active'?'在读班级':'已归档'),el('h2',{},group.name),
      p(`${group.studentCount} 位学生 · ${group.authorizedCount} 位已确认`),p(group.teachers.length?group.teachers.map(x=>x.displayName).join('、'):'待分配教师'),el('a',{href:`/org?view=classes&class=${group.id}`},'管理班级 →')));
    main.append(cards.children.length?cards:empty('建立第一个班级','先添加教师，再建立班级；建班时可一起添加学生名单。','◇'));
    if(current().serviceAvailable){
      const teachers=(await api(`${base('org')}/members`)).filter(m=>m.status==='active'&&m.roles.includes('teacher'));
      const output=el('div');
      const create=disclosure('新建班级',teachers.length?form('建立班级',[
        field('班级名称','name',{maxlength:'80'}),field('授课教师','teacherId',{choices:teachers.map(t=>[t.id,t.displayName])}),
        el('label',{class:'form-field'},el('span',{},'新学生名单（可选，每行一位，最多 20 位）'),el('textarea',{name:'names',rows:'5',maxlength:'1620'})),
        p('此处会创建新学生账号。同名不会自动合并；已有学生请建班后从现有名单加入。','form-note')
      ],async data=>{const result=await api(`${base('org')}/class-setup`,{method:'POST',body:{name:data.name,teacherId:data.teacherId,studentNames:data.names.split(/\r?\n/u).map(n=>n.trim()).filter(Boolean)}});output.replaceChildren(section('班级已创建',...result.accounts.map(a=>p(`${a.name} · 账号 ${a.login} · 初始密码 ${a.temporaryPassword}`)),result.accounts.length?p('初始密码仅本次显示，请分别交给学生，勿发到班级群。'):null,el('a',{href:`/org?view=classes&class=${result.group.id}`},'管理这个班级 →')));}):el('a',{href:'/org?view=teachers'},'先创建教师账号 →'));
      create.open=!groups.length;main.append(create,output);
    }
  }

  async function manageClass(main,id) {
    const [group,members]=await Promise.all([api(`${base('org')}/classes/${id}`),api(`${base('org')}/members`)]);
    main.append(el('a',{href:'/org?view=classes'},'← 所有班级'));
    const info=section(group.name,p(group.status==='active'?'在读班级':'此班级已归档，成员关系保留。'));
    if(current().serviceAvailable) {
      const editor=form('保存班级',[field('班级名称','name',{value:group.name,maxlength:'80'}),field('班级状态','status',{choices:[['active','在读'],['archived','归档']]})],async data=>{
        await api(`${base('org')}/classes/${id}`,{method:'PATCH',body:data}); await render(); notice('班级已更新。');
      }); editor.elements.status.value=group.status; info.append(disclosure('编辑班级信息',editor));
    }
    main.append(info);
    for(const [kind,title,role] of [['teachers','任教教师','teacher'],['students','班级学生','student']]) {
      const list=section(`${title} · ${group[kind].length}`);
      for(const person of group[kind]) list.append(el('article',{class:'roster-row'},el('div',{},el('h3',{},person.displayName),p(!person.eligible?'成员已停用或身份已变化':kind==='students'?`${person.studentNumber||'未填学号'} · ${person.grade||'未填年级'}`:'已分配任教')),
        kind==='students'?consentBadge(person.authorization):null,
        button('移出班级',async()=>{
          if(!await confirmAction(`将 ${person.displayName} 移出这个班级？`,'相关学生模式将结束，机构成员身份保留。','移出班级')) return;
          await api(`${base('org')}/classes/${id}/${kind}`,{method:'PUT',body:{membershipId:person.id,status:'removed'}}); await render(); notice('班级关系已更新。');
        },'secondary small')));
      if(!group[kind].length) list.append(p(`尚未安排${title}。`));
      const candidates=members.filter(m=>m.status==='active'&&m.roles.includes(role)&&!group[kind].some(x=>x.id===m.id));
      if(current().serviceAvailable&&group.status==='active') list.append(candidates.length?form(kind==='teachers'?'安排任教':'加入班级',[
        field(kind==='teachers'?'选择教师':'选择学生','membershipId',{choices:candidates.map(m=>[m.id,m.displayName])})
      ],async data=>{await api(`${base('org')}/classes/${id}/${kind}`,{method:'PUT',body:{...data,status:'active'}});await render();notice('已加入班级。');}):p('没有可添加的成员，请先在教师或学生档案中创建账号。'));
      main.append(list);
    }
    await ui.learningViews.assignments(main,group,'org');
  }
  async function students(main){return ui.profileViews.directory(main,'student');}
  async function teacher(main) {
    const access=current(),groups=await api(`${base('teach')}/classes`),id=query.get('class');
    document.title='教学工作台 · 开口小伙伴';
    if(!id)main.append(heading(access.tenant.name,'我的班级','选择班级，查看任务和学生练习情况。'));
    if(!access.serviceAvailable) main.append(p('机构服务暂未开放，仍可查看名单和停止录音授权。','step-note'));
    if(id) {
      const group=await api(`${base('teach')}/classes/${id}`);
      main.append(heading(access.tenant.name,group.name,`${group.students.length} 位学生 · 查看课堂任务与练习报告`));
      main.append(el('a',{href:'/teach'},'← 我的班级'));
      await ui.learningViews.assignments(main,group);
      const list=section('班级学生',p('学生使用自己的账号和设备练习。首次语音用途确认在学生端完成。'));
      for(const pupil of group.students)list.append(el('article',{class:'roster-row'},el('div',{},el('h3',{},pupil.displayName),p(`${pupil.studentNumber||'未填学号'} · ${pupil.grade||'未填年级'}`)),consentBadge(pupil.authorization),el('a',{href:`/teach?view=students&person=${pupil.id}`},'查看档案')));
      if(!group.students.length) list.append(...[empty('等待学生加入',canManage()?'请在班级管理中安排学生入班。':'请联系机构管理员安排学生入班。'),canManage()?el('a',{href:`/org?view=classes&class=${group.id}`},'安排班级学生'):null].filter(Boolean));
      main.append(list);return;
    }
    const cards=el('div',{class:'workspace-grid'});
    for(const group of groups) cards.append(el('article',{class:'workspace-card'},p('我的班级','eyebrow'),el('h2',{},group.name),p(`${group.studentCount} 位学生 · ${group.authorizedCount} 位已确认`),el('a',{href:`/teach?class=${group.id}`},'查看班级 →')));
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
      main.append(heading(current().tenant.name,learningPage==='history'?'回看每一次练习':`你好，${pupil.displayName}`,'选一个练习，和小伙伴聊一聊。'),el('nav',{class:'subnav','aria-label':'学习设置'},el('a',{href:'/learn?view=profile'},'我的资料'),el('a',{href:'/learn?view=family'},'家长陪伴'),el('a',{href:'/learn?view=voice'},'语音与设备')));
      if(!pupil.authorization.allowed)main.append(section('首次使用语音练习',p('开始录音前，请监护人阅读并确认语音用途；可以先查看老师布置的任务。'),el('a',{href:'/learn?view=voice'},'查看说明并确认 →')));
    }
    await ui.learningViews.learner(main);
    if(!query.has('session'))main.append(disclosure('我的班级',...data.classes.map(c=>p(c.name))));
  }
  return {organization,orgTabs,teacher,learner};
}
