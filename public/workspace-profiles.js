import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import {createDesignHelpers} from './workspace-design.js';
export function createProfileViews(ui){
 const {el,p,button,field,form,section,heading,api,current,render,notice}=ui;
 const {disclosure,confirmAction}=createDesignHelpers({el,p});
 const query=()=>new URLSearchParams(workspacePage().query),base=area=>`/api/${area}/${current().tenant.id}`;
 const manager=()=>current().membership.roles.some(r=>['org_owner','org_admin'].includes(r));
 const optional={required:undefined};
 const check=label=>el('label',{class:'check-field'},el('input',{name:'confirmed',type:'checkbox',required:'',value:'yes'}),label);
 function credentials(data){return section('账号已创建',p('请单独交给本人。初始密码仅在这里显示，首次登录必须修改；不要发到班级群。'),el('dl',{class:'account-facts'},el('dt',{},'登录账号'),el('dd',{},data.login),el('dt',{},'初始密码'),el('dd',{},data.temporaryPassword)),button('复制账号信息',async()=>{await navigator.clipboard.writeText(`登录地址：${globalThis.location.origin}/login\n账号：${data.login}\n初始密码：${data.temporaryPassword}`);notice('已复制，请单独交给本人。');}),p('遗失后可由机构重新生成初始密码，旧密码和已有登录随即失效。','form-note'));}
 async function platform(main){
   main.append(heading('平台管理','机构与负责人','由平台填写必要资料，直接开通机构和负责人账号。'));
   const output=el('div');main.append(disclosure('添加机构',form('开通机构',[field('机构名称','name',{maxlength:'80'}),field('负责人姓名','ownerName',{maxlength:'80'}),field('负责人手机号','ownerPhone',{type:'tel',pattern:'1[3-9][0-9]{9}',maxlength:'11',hint:'作为负责人登录账号与联系电话。'})],async data=>{const result=await api('/api/platform/tenants',{method:'POST',body:data});output.replaceChildren(credentials(result.credentials));await list();})),output);
   const listBox=section('已开通机构');main.append(listBox);
   async function list(){const rows=await api('/api/platform/tenants');listBox.replaceChildren(el('h2',{},'已开通机构'));for(const row of rows){const edit=form('保存服务设置',[field('服务状态','status',{choices:[['active','启用'],['trial','试用'],['suspended','暂停'],['closed','关闭']]}),field('服务到期时间','serviceUntil',{...optional,type:'datetime-local'})],async data=>{if(data.status==='closed'&&!await confirmAction('关闭机构？','关闭后不能在此页面恢复，已有资料和记录保留。','确认关闭'))return;await api('/api/platform/tenants/'+row.id,{method:'PATCH',body:{status:data.status,serviceUntil:data.serviceUntil?new Date(data.serviceUntil).toISOString():null}});await list();});edit.elements.status.value=row.status;if(row.serviceUntil)edit.elements.serviceUntil.value=new Date(new Date(row.serviceUntil)-new Date(row.serviceUntil).getTimezoneOffset()*60000).toISOString().slice(0,16);listBox.append(el('article',{class:'member'},el('h3',{},row.name),p(`负责人电话：${row.ownerPhone||'待补充'} · ${row.status==='active'?'已启用':row.status}`),row.status!=='closed'?disclosure('服务设置',edit):null,el('a',{href:`/admin?view=usage&tenant=${row.id}`},'查看练习服务额度'),button('重置负责人登录密码',async()=>{if(!await confirmAction(`重置 ${row.name} 的负责人密码？`,'当前密码和已有登录将失效。确认本人身份后再交付新的初始密码。','确认重置'))return;output.replaceChildren(credentials(await api(`/api/platform/tenants/${row.id}/owner-password`,{method:'POST',body:{}})));})));}}
   await list();
 }
 function fields(kind,item={},self=false){
   const all=[];if(!self)all.push(field('姓名','name',{value:item.name||'',maxlength:'80'}));
   if(kind==='student'){
     all.push(field('英文名 / 昵称','nickname',{...optional,value:item.nickname||'',maxlength:'40'}));
     if(!self)all.push(field('年级 / 学习阶段','grade',{...optional,value:item.grade||'',maxlength:'40',hint:'用于教学组织，不代表英语能力水平。'}),field('机构已有学号','studentNumber',{...optional,value:item.studentNumber||'',maxlength:'32'}));
   }else{
     if(!self)all.push(field('手机号','phone',{type:'tel',pattern:'1[3-9][0-9]{9}',maxlength:'11',value:item.phone||''}));
     all.push(field('展示称呼','displayName',{...optional,value:item.displayName||'',maxlength:'80'}));
     if(!self)all.push(field('机构工号','employeeNumber',{...optional,value:item.employeeNumber||'',maxlength:'32'}));
     all.push(field('教学简介','bio',{...optional,value:item.bio||'',maxlength:'300'}));
   }return all;
 }
 async function directory(main,kind='student',area='org'){
   const id=query().get('person')||query().get('student');if(id)return detail(main,id,area);
   const rows=await api(`${base(area)}/profiles?kind=${kind}`),label=kind==='student'?'学生':'教师';
   main.append(heading(current().tenant.name,`${label}档案`,kind==='student'?'一人一份档案，班级、家长与历史记录关联固定编号。':'姓名和手机号先填，其余资料可后续补充。'));
   const output=el('div');if(manager()&&current().serviceAvailable)main.append(disclosure(`添加${label}`,form('创建账号',fields(kind),async (data,node)=>{const result=await api(`${base('org')}/profiles`,{method:'POST',body:{kind,...data}});output.replaceChildren(credentials(result.credentials),el('a',{href:`/org?view=${kind==='student'?'students':'teachers'}&person=${result.profile.id}`},'查看档案并安排班级 →'));rows.push(result.profile);draw();node.reset();})),output);
   const list=section(`${label}列表`),search=field('查找姓名、编号或学号','search',{...optional,type:'search'}),cards=el('div');
   const draw=()=>{const value=search.querySelector('input').value.trim().toLowerCase();cards.replaceChildren();for(const r of rows.filter(r=>[r.name,r.id,r.studentNumber,r.employeeNumber,r.nickname].join(' ').toLowerCase().includes(value)))cards.append(el('article',{class:'roster-row'},el('div',{},el('h3',{},r.name),p(kind==='student'?`${r.nickname||'未设昵称'} · ${r.grade||'未填年级'} · ${r.studentNumber||r.id}`:`${r.phone||'待补手机号'} · ${r.employeeNumber||'未填工号'}`),p(r.classes.map(c=>c.name).join('、')||'尚未安排班级')),el('a',{href:`/${area}?view=${kind==='student'?'students':'teachers'}&person=${r.id}`},'查看档案')));if(!cards.children.length)cards.append(p('暂无匹配档案。'));};search.querySelector('input').addEventListener('input',draw);draw();list.append(search,cards);main.append(list);
   if(kind==='student'&&manager())await reviewFamily(main);
 }
 async function detail(main,id,area='org'){
   const r=await api(`${base(area)}/profiles/${id}`),student=r.roles.includes('student'),self=current().membership.id===r.id;
   const canManage=manager()&&(self||current().membership.roles.includes('org_owner')||!r.roles.some(role=>['org_owner','org_admin'].includes(role)));
   const editable=current().serviceAvailable&&(canManage||self);
   main.append(heading(current().tenant.name,self?'我的资料':r.name,'修改展示资料不会创建新的学习档案。'));
   const facts=el('dl',{class:'account-facts'});for(const [label,value]of [['姓名',r.name],['固定编号',r.id],['登录标识',r.phone||r.username],['状态',r.status==='active'?'正常':'已停用'],...(student?[['英文名 / 昵称',r.nickname],['年级 / 学习阶段',r.grade],['机构学号',r.studentNumber]]:[['手机号',r.phone],['展示称呼',r.displayName],['机构工号',r.employeeNumber],['教学简介',r.bio]])])facts.append(el('dt',{},label),el('dd',{},value||'未填写'));
   const panel=section('基础资料',facts);if(editable)panel.append(disclosure(manager()?'编辑资料':'编辑展示信息',form('保存资料',fields(student?'student':'teacher',r,!manager()),async data=>{await api(`${base(area)}/profiles/${id}`,{method:'PATCH',body:data});await render();notice('资料已保存，班级与学习记录保持不变。');})));main.append(panel);
   main.append(section('班级与老师',...r.classes.map(c=>p(`${c.name} · ${c.teachers.join('、')||'待安排教师'}`)),!r.classes.length?p('尚未安排班级。'):null,manager()?el('a',{href:'/org?view=classes'},'管理班级关系 →'):null));
   if(student&&area==='org'){await reviewFamily(main,id);main.append(el('a',{href:'/org?view=classes'},'从班级任务查看学习记录 →'));}
   if(canManage&&current().serviceAvailable&&!r.roles.includes('org_owner')&&!self){const out=el('div');main.append(disclosure('重置登录密码',p('仅在本人无法登录时使用；会退出该账号已有登录，学习记录不受影响。'),button('生成新的初始密码',async()=>{if(!await confirmAction(`重置 ${r.name} 的密码？`,'旧密码和已有登录将立即失效。','确认重置'))return;out.replaceChildren(credentials(await api(`${base('org')}/profiles/${id}/password`,{method:'POST',body:{}})));}),out));}
 }
 async function voice(main,pupil){
   const data=await api(`${base('learn')}/voice-notice`);
   main.append(heading('语音与设备','开始前，了解语音如何使用','语音用途确认记录在账号中，麦克风许可由当前浏览器管理。'));
   const panel=section('语音用途说明',p(data.purpose),p(data.processing),p(data.storage),p(data.withdrawal));
   panel.append(el('a',{href:'/account?view=help#help-recordings'},'查看帮助手册中的录音说明'));
   if(pupil.authorization.allowed)panel.append(p('已完成确认。'),button('停止后续语音使用',async()=>{if(!await confirmAction('停止后续语音使用？','停止后不能开始新的录音，历史学习记录仍保留。'))return;await api(`${base('learn')}/students/${pupil.id}/authorization`,{method:'DELETE',body:{}});await render();}));
   if(!pupil.authorization.allowed||pupil.authorization.previousNotice)panel.append(form(pupil.authorization.previousNotice?'确认更新语音授权':'确认并继续',[field('确认人身份','source',{choices:[['guardian','学生的监护人'],['adult_self','已成年的学生本人']]}),p('未成年学生请由监护人在此设备上阅读并确认。此操作记录当前账号的声明，不等同于手机号或证件核验。','form-note'),check('我已阅读语音用途和帮助手册的录音说明，同意开展语音练习')],async d=>{await api(`${base('learn')}/voice-confirmation`,{method:'POST',body:{source:d.source,confirmed:d.confirmed==='yes',noticeVersion:data.version}});navigateWorkspace('/learn');}));
   panel.append(el('a',{href:'/learn'},'返回任务列表'));main.append(panel);
   const device=section('当前浏览器的麦克风',p('首次点击录音时，浏览器会询问。若选择持续允许，后续练习直接使用；无需每次登录重新授权。'),p('更换设备或浏览器、选择仅本次允许、撤销或清理网站权限后，可能需要再次允许。每次结束录音都会停止采集。'),el('a',{href:'/device-check',target:'_blank',rel:'noopener'},'检查当前设备 →'));
   try{const permission=await navigator.permissions.query({name:'microphone'});device.append(p(({granted:'当前状态：已允许',denied:'当前状态：已拒绝，请在地址栏的网站设置中开启',prompt:'当前状态：首次录音时询问'})[permission.state]));}catch{device.append(p('此浏览器不支持预先查询权限，开始录音时以浏览器提示为准。'));}main.append(device);
 }
 async function studentFamily(main){
   main.append(heading('家长陪伴','邀请家长关注你的练习','家长申请后，先由你确认，再由机构核对关系。'));
   const rows=await api(`${base('learn')}/family-requests`),out=el('div');
   if(!rows.some(r=>['invited','pending','review'].includes(r.status)))main.append(button('生成家长邀请链接',async()=>{const r=await api(`${base('learn')}/family-requests`,{method:'POST',body:{}});const url=`${globalThis.location.origin}/family-join#request=${r.token}`;out.replaceChildren(section('把链接交给家长',field('邀请链接','invite',{value:url,readonly:''}),button('复制链接',async()=>{await navigator.clipboard.writeText(url);notice('已复制。');}),el('a',{href:url,target:'_blank',rel:'noopener'},'打开家长申请页面'),p('链接有效期 72 小时。仅在此刻显示完整链接，遗失可撤销后重新生成。')));}),out);
   for(const r of rows){const card=section(r.guardianName||'家长邀请',p(`${r.phone} · ${{invited:'等待家长申请',pending:'等待你确认',review:'等待机构核对',accepted:'已关联',rejected:'未通过',revoked:'已撤销',expired:'已过期'}[r.status]}`));
     const decide=async decision=>{await api(`${base('learn')}/family-requests/${r.id}`,{method:'PATCH',body:{decision}});await render();};
     if(r.status==='pending')card.append(button('这是我的家长',()=>decide('confirm')),button('不是我的家长',()=>decide('reject')));
     if(['invited','pending','review','accepted'].includes(r.status))card.append(button(r.status==='accepted'?'解除关联':'撤销邀请或申请',async()=>{if(await confirmAction('撤销这项关联？','撤销后家长将无法通过此关系查看新的学习摘要。'))await decide('revoke');},'secondary'));
     main.append(card);
   }
 }
 async function reviewFamily(main,studentId){
   const rows=await api(`${base('org')}/family-requests`),panel=section('待核对家长关系');for(const r of rows.filter(r=>!studentId||r.studentId===studentId))panel.append(el('article',{class:'member'},el('h3',{},`${r.studentName} · ${r.guardianName}`),p(`${r.phone} · 学生已确认。手机号尚未通过短信验证，请核对真实关系。`),form('确认关系',[field('关系核对记录编号','reference',{maxlength:'160'})],async d=>{await api(`${base('org')}/family-requests/${r.id}/review`,{method:'POST',body:{decision:'approve',reference:d.reference}});await render();notice('家长已关联，语音使用确认未自动变更。');}),button('拒绝申请',async()=>{await api(`${base('org')}/family-requests/${r.id}/review`,{method:'POST',body:{decision:'reject'}});await render();})));if(panel.children.length>1)main.append(panel);
 }
 async function familyJoin(token){
   const main=el('main',{class:'main learning-main'});document.querySelector('#app').replaceChildren(main);await api('/api/family-requests/check',{method:'POST',body:{token},anonymous:true});
   main.append(heading('家长陪伴','申请关联孩子','登录自己的家长账号，提交申请；学生确认、机构核对后即可查看摘要。'));
   const apply=()=>form('提交关联申请',[field('家长称呼','name',{maxlength:'80'}),field('联系电话','phone',{type:'tel',pattern:'1[3-9][0-9]{9}',maxlength:'11'}),check('我是孩子的家长或监护人，请求关联学习摘要')],async d=>{await api('/api/family-requests/apply',{method:'POST',body:{token,name:d.name,phone:d.phone,confirmed:d.confirmed==='yes'}});main.replaceChildren(heading('家长陪伴','申请已提交','等待学生确认和机构核对。关联完成后，用此账号登录即可查看孩子的学习摘要。'),el('a',{href:'/workspaces'},'进入我的账号'));});
   try{const ctx=await api('/api/workspace/context',{anonymous:true});ui.setContext(ctx);main.append(section('提交申请',p(`当前账号：${ctx.username}。不要使用孩子自己的账号。`),apply()));}
   catch(e){if(e.status!==401)throw e;const output=el('div');main.append(section('已有账号',form('登录并继续',[field('账号','username'),field('密码','password',{type:'password',maxlength:'128'})],async d=>{await api('/api/account/login',{method:'POST',body:d,anonymous:true});ui.setContext(await api('/api/workspace/context',{anonymous:true}));await familyJoin(token);})),disclosure('创建家长账号',form('创建账号',[field('家长称呼','name'),field('登录账号','username',{pattern:'[a-z][a-z0-9_]{3,31}',hint:'4—32 位，以小写字母开头；请勿使用孩子的账号。'}),field('设置密码','password',{type:'password',minlength:'12',maxlength:'128'})],async d=>{await api('/api/family-requests/register',{method:'POST',body:{...d,token},anonymous:true});output.replaceChildren(p('账号已创建，请在上方使用刚才的账号密码登录。'));})),output);}
 }
 return {platform,directory,detail,voice,studentFamily,familyJoin};
}
