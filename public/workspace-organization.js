import {createDesignHelpers} from './workspace-design.js';
import {usageHelp} from './workspace-help.js';
import {workspacePage} from './workspace-routes.js';

export function classSummary(group) {
  const active=group.status==='active',teachers=group.teachers.filter(t=>t.eligible);
  const unavailable=group.teachers.length-teachers.length+(group.unavailableStudentCount??0);
  const issues=[];
  if(active){
    if(!teachers.length)issues.push('待安排教师');
    if(!group.studentCount)issues.push('待安排学生');
    if(unavailable)issues.push(`${unavailable} 人身份待核对`);
  }
  return {teachers,issues,tags:active?['active',...(issues.length?['attention']:[]),...(!teachers.length?['vacant']:[]),
    ...(!group.studentCount?['empty']:[]),...(unavailable?['unavailable']:[])]:['archived']};
}

export function balanceText(access,balance,dateText) {
  if(!access.serviceAvailable){
    const status={closed:'机构已关闭',suspended:'机构服务已暂停'}[access.tenant.status]||
      (access.tenant.serviceUntil?'机构服务已到期':'机构服务暂不可用');
    return {title:status,detail:'仍可核对名单、移出班级或停用成员。恢复服务请联系平台管理员。',warning:true};
  }
  if(!balance.serviceAvailable)return {title:'机构服务状态已变化',detail:'请刷新页面，重新核对可用操作。',warning:true};
  const {period}=balance;
  if(!period)return {title:'当前没有生效的练习额度',detail:'可继续安排班级。请联系平台管理员核对服务周期。',warning:true};
  const {practice,assessment,endsAt,low}=period;
  const title=practice===0?(assessment===0?'练习和发音反馈次数已用完':'练习次数已用完'):
    assessment===0?'发音反馈次数已用完':low?'练习或发音反馈余量不足':'本期剩余次数';
  return {title,warning:low,detail:`练习剩余 ${practice} 次 · 发音反馈剩余 ${assessment} 次`,
    note:`本期截至 ${dateText(endsAt)}。${low?'请联系平台管理员核对额度。':''}`};
}

// Keep the fixed identifier available for checking names shared by several members.
export function memberLabels(members) {
  const counts=new Map();
  for(const {displayName} of members)counts.set(displayName,(counts.get(displayName)??0)+1);
  return m=>counts.get(m.displayName)>1?`${m.displayName} · ${m.id}`:m.displayName;
}

export function createOrganizationViews(ui) {
  const {el,p,api,button,section,heading,dateText,current,render,notice,rolesText,badge}=ui;
  const {searchableList,confirmAction,disclosure}=createDesignHelpers({el,p});
  function service(main,withBalance=false){
    const access=current();
    if(access.serviceAvailable&&!withBalance)return;
    const panel=el('aside',{class:'org-balance','aria-label':'机构服务','aria-live':'polite'});
    main.append(panel);
    async function load(){
      try{
        const data=access.serviceAvailable?await api(`/api/org/${access.tenant.id}/classroom-balance`):null;
        const {title,detail,note,warning}=balanceText(access,data,dateText);
        panel.classList.toggle('needs-attention',warning);
        panel.replaceChildren(el('div',{},el('strong',{},title),p(detail,'form-note')));
        if(note)panel.append(p(note,'form-note'));
      }catch{
        panel.replaceChildren(p('暂时无法读取练习额度。班级名单仍可查看。'),button('重试',load,'secondary small'));
      }
    }
    void load();
  }

  function classList(groups){
    const sorted=groups.map(group=>({group,...classSummary(group)}));
    const rank=row=>row.issues.length?0:row.group.status==='active'?1:2;
    sorted.sort((a,b)=>rank(a)-rank(b));
    const rows=sorted.map(({group,issues,teachers,tags})=>{
      const archived=group.status==='archived';
      const names=teachers.map(t=>t.displayName).join('、');
      const node=el('a',{class:'org-class-row',href:`/org/classes?class=${group.id}`},
        el('div',{},el('h3',{},group.name),
          p([names,`${group.studentCount} 位学生`].filter(Boolean).join(' · '),'form-note'),
          !archived&&group.studentCount?p(`已确认语音用途 ${group.authorizedCount} / ${group.studentCount} 人`,'form-note'):null),
        el('span',{class:issues.length?'org-warning':archived?'badge dim':'badge'},issues.join(' · ')||(archived?'已归档':'在读')),
        el('span',{class:'org-arrow','aria-hidden':'true'},'→'));
      return {node,tags,text:[group.name,...group.teachers.map(t=>t.displayName)].join(' ')};
    });
    const list=section('班级列表');
    list.classList.add('org-directory');
    const filters=[['all','全部班级'],['attention','待处理'],['vacant','待安排教师'],['empty','待安排学生'],
      ['unavailable','身份待核对'],['active','在读'],['archived','已归档']];
    searchableList(list,{label:'查找班级',placeholder:'班级或教师姓名',rows,filters:filters.map(([key,title])=>
      [key,`${title}（${rows.filter(row=>key==='all'||row.tags.includes(key)).length}）`])});
    return list;
  }

  async function members(main) {
    const access=current(),owner=access.membership.roles.includes('org_owner');
    const base=`/api/org/${access.tenant.id}`;
    const members=await api(`${base}/members`),label=memberLabels(members);
    const {query}=workspacePage(),id=query.get('member'),from=query.get('fromClass');
    document.title=`角色与权限 · ${access.tenant.name}`;
    main.append(heading(null,'角色与权限',owner?'当前身份为机构负责人':'当前身份为教务管理员'),usageHelp(ui,'staff'));
    if(from&&/^[0-9a-f-]{36}$/u.test(from))main.append(el('a',{class:'class-return',href:`/org/classes?class=${from}`},'← 返回原班级'));
    service(main);
    const list=section(`机构成员 · ${members.length}`);
    list.classList.add('org-directory');
    const rows=[];
    const selected=id&&members.find(m=>m.id===id);
    if(id&&!selected)main.append(p('当前机构未找到该成员，请核对班级与成员名单。','step-note'));
    for(const member of members){
      const isOwner=member.roles.includes('org_owner'),admin=member.roles.includes('org_admin');
      const editable=owner||(!isOwner&&!admin),active=member.status==='active';
      const name=label(member),self=member.id===access.membership.id;
      const card=el('article',{class:'org-member'},el('div',{class:'member-head'},
        el('div',{},el('h3',{},member.displayName,self?'（你）':''),p(rolesText(member.roles)),
          name!==member.displayName?p(`编号 ${member.id}`,'form-note'):null),badge(member.status)));
      const actions=el('div',{class:'org-actions'});
      const controls=el('div',{class:'actions'});
      const patch=async(body,message)=>{
        await api(`${base}/members/${member.id}`,{method:'PATCH',body});
        await render();notice(message);
      };
      if(editable&&access.serviceAvailable){
        const choices=isOwner?['org_owner','org_owner,teacher','org_owner,org_admin','org_owner,org_admin,teacher']
          :['teacher','student',...(owner?['org_admin','org_admin,teacher']:[])];
        const select=el('select',{'aria-label':`${name}的角色`},...choices.map(value=>el('option',{value},rolesText(value.split(',')))));
        const original=choices.find(value=>value.split(',').sort().join(',')===[...member.roles].sort().join(','));
        select.value=original;
        const save=button('保存角色',async()=>{
          if(select.value===original)return;
          const roles=select.value.split(',');
          const detail=[`${rolesText(member.roles)} → ${rolesText(roles)}。`,
            member.roles.includes('teacher')&&!roles.includes('teacher')?'将不能再以教师身份管理原任教班级。':'',
            member.roles.includes('student')?'将不能继续以学生身份参加本机构练习。':'',
            !admin&&roles.includes('org_admin')&&!isOwner?'将获得本机构师生和班级管理权限。':'',
            admin&&!roles.includes('org_admin')&&!isOwner?'将失去本机构教务管理权限。':'',
            !active?'修改角色不会恢复成员状态。':''].join('');
          if(await confirmAction(`更改 ${name} 的角色？`,detail,'确认更改'))await patch({roles},'成员角色已更新。');
        },'small');
        const discard=button('取消修改',()=>{select.value=original;sync();},'secondary small');
        const sync=()=>{
          controls.hidden=select.value!==original;
          save.hidden=discard.hidden=!controls.hidden;
        };
        select.addEventListener('change',sync);sync();
        actions.append(el('div',{class:'org-role'},el('label',{},'成员角色',select),save,discard));
      }
      if(editable&&!isOwner&&(active||access.serviceAvailable)){
        const change=active?'停用':'恢复';
        const status=button(change,async()=>{
          const detail=active?'该成员将无法使用本机构的身份，原有班级关系保留。'+(member.roles.includes('teacher')?'若是唯一任教教师，请另行安排教师。':''):
            '将按当前角色恢复本机构成员身份，保留的班级关系可能重新生效。';
          if(await confirmAction(`${change} ${name}？`,detail,`确认${change}`,active))
            await patch({status:active?'suspended':'active'},`已${change} ${member.displayName} 的机构成员身份。`);
        },active?'danger small':'secondary small');
        controls.append(status);
        if(owner&&access.serviceAvailable&&active&&(member.roles.includes('teacher')||admin)){
          controls.append(button('转交负责人',async()=>{
            if(!await confirmAction(`转交负责人给 ${name}？`,'你将保留教务管理员身份。对方将负责本机构的人员与服务管理。','确认转交',true))return;
            await api(`${base}/ownership`,{method:'POST',body:{membershipId:member.id}});await render();notice('负责人已转交。');
          },'secondary small'));
        }
        actions.append(controls);
      }
      if(actions.children.length){
        const manage=disclosure('管理成员',actions);
        manage.open=member===selected;
        card.append(manage);
      }else if(!editable)card.append(p('仅机构负责人可调整此成员。','form-note'));
      else if(!access.serviceAvailable)card.append(p('服务恢复后可调整。','form-note'));
      const row={node:card,text:`${member.displayName} ${member.id} ${rolesText(member.roles)}`,tags:[member.status,...member.roles]};
      if(member===selected){card.classList.add('org-selected');rows.unshift(row);}else rows.push(row);
    }
    searchableList(list,{label:'查找成员',placeholder:'姓名、编号或角色',rows,filters:[['all','全部成员'],['teacher','教师'],['student','学生'],['org_owner','机构负责人'],['org_admin','教务管理员'],['suspended','已停用'],['removed','已移除']]});
    main.append(list);
    main.append(disclosure('第一次组织课堂，从这里开始',el('ol',{class:'setup-list'},
      el('li',{},el('a',{href:'/org/teachers'},'建立教师账号')),
      el('li',{},el('a',{href:'/org/students'},'建立学生账号与核对家长申请')),
      el('li',{},el('a',{href:'/org/classes'},'建立班级并安排师生')),
      el('li',{},el('a',{href:'/org/courses'},'查看可用课程'),p('课程就绪后，由任教老师布置练习。')))));
  }
  return {service,classList,members};
}
