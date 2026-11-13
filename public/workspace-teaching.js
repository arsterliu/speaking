import {workspaceLocation as location} from './workspace-routes.js';
// Classroom views share the authenticated shell; no identity is read from browser storage.
import { createDesignHelpers } from './workspace-design.js';
export function createTeachingViews(ui) {
  const { el, p, button, field, form, empty, section, heading, api, current, render, notice, dateText } = ui;
  const {disclosure,searchableList,confirmAction}=createDesignHelpers({el,p});
  const query = new URLSearchParams(location.search);
  const labels = { active:'已授权',not_recorded:'待登记',expired:'已到期',revoked:'已停止',superseded:'待重新登记',outdated:'待更新告知' };
  const consentBadge = auth => el('span',{class:`badge ${auth.allowed?'':'dim'}`},labels[auth.status] || '待核对');
  const orgTabs = view => el('nav',{class:'subnav','aria-label':'机构管理内容'},...[
    ['members','成员与邀请'],['classes','班级管理'],['students','学生与授权'],['courses','可用课程'],['materials','课件材料'],['authoring','课程制作'],['review','内容审核'],['published','发布课程'],['issues','课程问题']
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
      p(`${group.studentCount} 位学生 · ${group.authorizedCount} 位已授权`),p(group.teachers.length?group.teachers.map(x=>x.displayName).join('、'):'待分配教师'),el('a',{href:`/org?view=classes&class=${group.id}`},'管理班级 →')));
    main.append(cards.children.length?cards:empty('建立第一个班级','先邀请教师和学生加入机构，再将他们加入班级。','◇'));
    if(current().serviceAvailable) {const create=disclosure('新建班级',form('建立班级',[field('班级名称','name',{maxlength:'80',placeholder:'例如：周六口语一班'})],async data=>{
      const group=await api(`${base('org')}/classes`,{method:'POST',body:data}); location.assign(`/org?view=classes&class=${group.id}`);
    }));create.open=!groups.length;main.append(create);}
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
      ],async data=>{await api(`${base('org')}/classes/${id}/${kind}`,{method:'PUT',body:{...data,status:'active'}});await render();notice('已加入班级。');}):p('没有可添加的成员，可先到「成员与邀请」邀请加入。'));
      main.append(list);
    }
    await ui.learningViews.assignments(main,group,'org');
  }
  async function students(main) {
    const result=await api(`${base('org')}/students`),selected=query.get('student');
    if(selected) {
      const pupil=result.students.find(x=>x.id===selected); if(!pupil) throw new Error('学生不存在或身份已变化。');
      main.append(el('a',{href:'/org?view=students'},'← 所有学生'));
      const profile=section(pupil.displayName,consentBadge(pupil.authorization),p(`${pupil.studentNumber||'未填学号'} · ${pupil.grade||'未填年级'}`));
      if(pupil.eligible&&current().serviceAvailable) profile.append(disclosure('编辑学生档案',form('保存档案',[
        field('机构学号（可选）','studentNumber',{value:pupil.studentNumber,maxlength:'32',required:undefined}),field('年级（可选）','grade',{value:pupil.grade,maxlength:'40',required:undefined})
      ],async data=>{await api(`${base('org')}/students/${pupil.id}`,{method:'PATCH',body:data});await render();notice('学生档案已更新。');})));
      main.append(profile);
      await ui.familyViews?.manage(main,pupil);
      const auth=pupil.authorization,details=section('录音授权记录',p('用途：口语练习，包括语音转写、发音评测和教学反馈。录音按产品约定的保存期限处理。授权材料由机构核验与保管。'));
      if(auth.id) details.append(p(`状态：${labels[auth.status]} · 有效期至 ${dateText(auth.expiresAt)}`),disclosure('查看核验记录',p(`来源：${auth.source==='guardian'?'监护人授权':'成年学生本人授权'} · 材料编号：${auth.evidenceReference}`),p(`告知版本：${auth.noticeVersion} · 授权日期：${dateText(auth.grantedAt)}`)));
      else details.append(p('尚未登记。这位学生暂不能进入录音练习。'));
      if(auth.allowed) details.append(button('停止录音授权',()=>stopConsent('org',pupil),'danger'));
      main.append(details);
      if(pupil.eligible&&current().serviceAvailable) main.append(disclosure(auth.id?'更新授权记录':'登记已有授权',p('请先向学生及监护人说明录音用途、处理方式、保存期限和撤回方式，并核对实际授权材料。此处只记录材料编号，不上传证件或签名。'),
        form('确认登记',[
          field('授权来源','source',{choices:[['guardian','监护人授权'],['adult_self','成年学生本人授权']]}),
          field('授权材料编号','evidenceReference',{maxlength:'160',placeholder:'机构留存材料的编号'}),
          el('div',{class:'field-row'},field('实际授权日期','grantedAt',{type:'date'}),field('有效期至','expiresAt',{type:'date'})),
          check(`已核验这位学生的授权材料，且材料覆盖上述用途和告知版本 ${result.noticeVersion}。`)
        ],async data=>{
          await api(`${base('org')}/students/${pupil.id}/authorization`,{method:'POST',body:{source:data.source,evidenceReference:data.evidenceReference,grantedAt:new Date(`${data.grantedAt}T00:00:00`).toISOString(),expiresAt:new Date(`${data.expiresAt}T23:59:59`).toISOString(),noticeVersion:result.noticeVersion,confirmed:data.confirmed==='yes'}});
          await render();notice('已登记新的授权记录，旧记录保留。');
        })));
      main.append(disclosure('学习内容管理',p('可清除这位学生已有的对话文本与发音反馈。清除后，学习历史和教学报告不再包含这些内容；学生档案、授权记录和必要的操作记录仍保留。'),
        button('核对并清除学习内容',async()=>{
          const url=`${base('org')}/students/${pupil.id}/learning-records`,preview=await api(url);
          if(!preview.count){notice('这位学生目前没有可清除的学习内容。');return;}
          if(!await confirmAction(`清除 ${pupil.displayName} 的 ${preview.count} 次练习内容？`,'此操作不可撤销，进行中的相关练习也会停止。本次核对后新开始的练习不会被清除。','确认清除'))return;
          const result=await api(url,{method:'DELETE',body:{confirmed:true,before:preview.before}});
          await render();notice(`已清除 ${result.deleted} 次练习内容。`);
        },'danger')));
      return;
    }
    const list=section(`机构学生 · ${result.students.length}`);
    searchableList(list,{label:'查找学生',rows:result.students.map(pupil=>({node:el('article',{class:'roster-row'},el('div',{},el('h3',{},pupil.displayName),p(`${pupil.studentNumber||'未填学号'} · ${pupil.grade||'未填年级'}${pupil.eligible?'':' · 身份不可用'}`)),consentBadge(pupil.authorization),el('a',{href:`/org?view=students&student=${pupil.id}`},'档案与授权 →')),text:`${pupil.displayName} ${pupil.studentNumber}`,tags:[pupil.authorization.allowed?'allowed':'pending']})),filters:[['all','全部学生'],['allowed','已授权'],['pending','需核对授权']]});
    if(!result.students.length) list.append(empty('还没有学生','先通过「成员与邀请」邀请学生加入。'));
    main.append(list);
  }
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
      const list=section('班级学生',p('学生要借用你的设备练习时，请先确认姓名，再把设备交给学生。此操作会退出你的教师账号。'));
      for(const pupil of group.students) {
        const card=el('article',{class:'member'},el('div',{class:'member-head'},el('div',{},el('h3',{},pupil.displayName),p(`${pupil.studentNumber||'未填学号'} · ${pupil.grade||'未填年级'}`)),consentBadge(pupil.authorization)));
        const actions=el('div',{class:'actions'});
        if(pupil.authorization.allowed&&access.serviceAvailable) actions.append(button('交给这位学生',async()=>{
          if(!await confirmAction(`把设备交给 ${pupil.displayName}`,'进入后将退出本设备的教师登录，学生模式最长 20 分钟。切换学生时，请先交还老师重新登录。','确认并进入学生模式')) return;
          await api(`${base('teach')}/classes/${id}/station`,{method:'POST',body:{studentId:pupil.id,confirmed:true}}); location.assign('/station');
        },''));
        if(pupil.authorization.allowed) actions.append(button('停止录音授权',()=>stopConsent('teach',pupil),'secondary small'));
        else card.append(canManage()?el('a',{href:`/org?view=students&student=${pupil.id}`},'录音授权暂不可用，前往学生档案核对'):p('录音授权暂不可用，请联系机构管理员核对。'));
        card.append(actions); list.append(card);
      }
      if(!group.students.length) list.append(...[empty('等待学生加入',canManage()?'请在班级管理中安排学生入班。':'请联系机构管理员安排学生入班。'),canManage()?el('a',{href:`/org?view=classes&class=${group.id}`},'安排班级学生'):null].filter(Boolean));
      main.append(list);return;
    }
    const cards=el('div',{class:'workspace-grid'});
    for(const group of groups) cards.append(el('article',{class:'workspace-card'},p('我的班级','eyebrow'),el('h2',{},group.name),p(`${group.studentCount} 位学生 · ${group.authorizedCount} 位已授权`),el('a',{href:`/teach?class=${group.id}`},'查看班级 →')));
    main.append(cards.children.length?cards:empty('还没有任教班级',canManage()?'请在班级管理中为自己安排任教班级。':'机构管理员安排好班级后，会显示在这里。','◇'));
    if(!cards.children.length&&canManage())main.append(el('a',{href:'/org?view=classes'},'管理任教班级'));
  }
  async function learner(main) {
    const data=await api(`${base('learn')}/learning`),pupil=data.student;
    if(document.hidden||!main.isConnected)return;
    document.title='我的学习 · 开口小伙伴';
    const learningPage=query.get('view');
    if(!query.has('session'))main.append(heading(current().tenant.name,learningPage==='history'?'回看每一次练习':learningPage==='review'?'选一个目标，再练一次':`你好，${pupil.displayName}`,learningPage==='history'?'语音、文字和单句练习分别记录。':learningPage==='review'?'从已有记录中选一个重点，试着更独立地表达。':'选一个练习，和小伙伴聊一聊。'));
    await ui.learningViews.learner(main);
    if(document.hidden||!main.isConnected)return;
    const consent=disclosure('录音与隐私',consentBadge(pupil.authorization),p(pupil.authorization.allowed?'录音会转成文字，用来帮助对话继续、生成发音反馈，并供老师了解练习情况。每段最多 30 秒，离开页面会取消还没发送的录音。你可以随时停止录音授权，需要帮助时请找老师。':'现在还不能录音，请和老师一起确认录音授权。'));
    consent.classList.add('learning-privacy');
    if(pupil.authorization.allowed) consent.append(button('停止我的录音授权',()=>stopConsent('learn',pupil),'secondary'));
    const practiceMenu=query.has('session')?document.querySelector('.practice-header .identity-menu .disclosure-body'):null;
    if(practiceMenu){practiceMenu.append(consent);if(!pupil.authorization.allowed)main.prepend(p('现在还不能录音，请和老师一起确认录音授权。可在“更多 → 录音与隐私”查看。','step-note'));}else main.append(consent);
    if(!query.has('session'))main.append(disclosure('我的班级',data.classes.length?el('div',{class:'actions'},...data.classes.map(x=>el('span',{class:'badge'},x.name))):p('老师正在安排你的班级。')));
  }
  let stationTimer,stationGeneration=0;
  async function station() {
    if(ui.learningViews)return ui.learningViews.station();
    clearTimeout(stationTimer); const generation=++stationGeneration;
    const main=el('main',{id:'main',class:'station-page'}); document.querySelector('#app').replaceChildren(main);
    const exit=()=>button('结束学生模式，交还老师',async()=>{await api('/api/station/exit',{method:'POST',body:{},anonymous:true});location.assign('/login');},'secondary');
    async function refresh() {
      try {
        const data=await api('/api/station/context',{anonymous:true}); if(generation!==stationGeneration) return;
        document.title=`${data.student.displayName} · 学生模式`;
        main.replaceChildren(p('开口小伙伴 · 学生模式','eyebrow'),heading(data.organization,`你好，${data.student.displayName}`,data.className),
          empty('等老师安排好，我们就开始','当前还没有练习任务。准备好后，老师会告诉你。','✦'),p(`本次使用至 ${dateText(data.expiresAt)}。换人使用时，请先交还老师。`),exit());
        stationTimer=setTimeout(refresh,Math.min(15000,Math.max(0,Date.parse(data.expiresAt)-Date.now())));
      } catch(error) {
        if(generation!==stationGeneration) return;
        main.replaceChildren(el('h1',{},'请把设备交还老师'),p(error.message),exit());
      }
    }
    await refresh();
  }
  // Revalidate before displaying a shared student's information after switching away.
  document.addEventListener('visibilitychange',()=>{
    if(ui.learningViews)return;
    if(location.pathname!=='/station') return;
    clearTimeout(stationTimer); stationGeneration++;
    if(document.hidden) document.querySelector('#app').replaceChildren(el('main',{class:'station-page'},p('返回后将确认当前学生。')));
    else station();
  });
  window.addEventListener('pageshow',event=>{if(!ui.learningViews&&event.persisted&&location.pathname==='/station')station();});
  return {organization,orgTabs,teacher,learner,station};
}
