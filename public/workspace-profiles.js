import {workspacePage,navigateWorkspace} from './workspace-routes.js';
import {createDesignHelpers,recordingStatus} from './workspace-design.js';
import {usageHelp} from './workspace-help.js';
import {platformDirectory} from './workspace-platform.js';
export function createProfileViews(ui){
 const {el,p,button,field,form,section,heading,api,current,render,notice}=ui;
 const {disclosure,confirmAction}=createDesignHelpers({el,p});
 const query=()=>new URLSearchParams(workspacePage().query),base=area=>`/api/${area}/${current().tenant.id}`;
 const manager=()=>current().membership.roles.some(r=>['org_owner','org_admin'].includes(r));
 const optional={required:undefined};
 const check=label=>el('label',{class:'check-field'},el('input',{name:'confirmed',type:'checkbox',required:'',value:'yes'}),label);
 function credentials(data,title='账号已创建',recovery='遗失后可由机构重新生成初始密码，旧密码和已有登录随即失效。'){return section(title,p('请单独交给本人。初始密码仅在这里显示，首次登录必须修改；不要发到班级群。'),el('dl',{class:'account-facts'},el('dt',{},'登录账号'),el('dd',{},data.login),el('dt',{},'初始密码'),el('dd',{},data.temporaryPassword)),button('复制账号信息',async()=>{await navigator.clipboard.writeText(`登录地址：${globalThis.location.origin}/login\n账号：${data.login}\n初始密码：${data.temporaryPassword}`);notice('已复制，请单独交给本人。');}),p(recovery,'form-note'));}
 const platform=main=>platformDirectory(main,ui,credentials);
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
   const id=query().get('person')||query().get('student'),label=kind==='student'?'学生':'教师';
   if(id){
     main.append(el('a',{class:'directory-return',href:`/${area}?view=${kind}s`},`← ${label}档案`));
     return detail(main,id,area);
   }
   const rows=await api(`${base(area)}/profiles?kind=${kind}`);
   main.append(heading(null,`${label}档案`));
   const output=el('div',{class:'directory-output'});
   if(manager()&&current().serviceAvailable){
     const create=disclosure(`添加${label}`,p(kind==='student'?'一人一份档案，班级、家长与历史记录关联固定编号。':'姓名和手机号先填，其余资料可后续补充。'),form('创建账号',fields(kind),async (data,node)=>{
       const result=await api(`${base('org')}/profiles`,{method:'POST',body:{kind,...data}});
       output.replaceChildren(credentials(result.credentials),el('a',{href:`/org?view=${kind==='student'?'students':'teachers'}&person=${result.profile.id}`},'查看档案并安排班级 →'));
       rows.push(result.profile);draw();node.reset();create.open=false;
       output.tabIndex=-1;output.focus();
     }));
     create.classList.add('directory-create');main.append(create,output);
   }
   const list=section(`${label}列表`),search=field(kind==='student'?'查找姓名、编号或学号':'查找姓名、编号或工号','search',{...optional,type:'search'}),cards=el('div');
   list.classList.add('directory-list');
   const draw=()=>{const value=search.querySelector('input').value.trim().toLowerCase();cards.replaceChildren();for(const r of rows.filter(r=>[r.name,r.id,r.studentNumber,r.employeeNumber,r.nickname].join(' ').toLowerCase().includes(value)))cards.append(el('article',{class:'roster-row'},el('div',{},el('h3',{},r.name),p(kind==='student'?`${r.nickname||'未设昵称'} · ${r.grade||'未填年级'} · ${r.studentNumber||r.id}`:`${r.phone||'待补手机号'} · ${r.employeeNumber||'未填工号'}`),p(r.classes.map(c=>c.name).join('、')||'尚未安排班级')),el('a',{href:`/${area}?view=${kind==='student'?'students':'teachers'}&person=${r.id}`},'查看档案')));if(!cards.children.length)cards.append(p('暂无匹配档案。'));};search.querySelector('input').addEventListener('input',draw);draw();list.append(search,cards);main.append(list);
   if(kind==='student'&&manager())await reviewFamily(main);
 }
 async function detail(main,id,area='org'){
   const r=await api(`${base(area)}/profiles/${id}`),student=r.roles.includes('student'),self=current().membership.id===r.id;
   const canManage=manager()&&(self||current().membership.roles.includes('org_owner')||!r.roles.some(role=>['org_owner','org_admin'].includes(role)));
   const editable=current().serviceAvailable&&(canManage||self);
   main.append(heading(area==='learn'?current().tenant.name:null,self?'我的资料':r.name,editable?'修改展示资料不会创建新的学习档案。':null));
   const facts=el('dl',{class:'account-facts'});for(const [label,value]of [['姓名',r.name],['固定编号',r.id],['登录标识',r.phone||r.username],['状态',r.status==='active'?'正常':'已停用'],...(student?[['英文名 / 昵称',r.nickname],['年级 / 学习阶段',r.grade],['机构学号',r.studentNumber]]:[['手机号',r.phone],['展示称呼',r.displayName],['机构工号',r.employeeNumber],['教学简介',r.bio]])])facts.append(el('dt',{},label),el('dd',{},value||'未填写'));
   const panel=section('基础资料',facts);if(editable)panel.append(disclosure(manager()?'编辑资料':'编辑展示信息',form('保存资料',fields(student?'student':'teacher',r,!manager()),async data=>{await api(`${base(area)}/profiles/${id}`,{method:'PATCH',body:data});await render();notice('资料已保存，班级与学习记录保持不变。',{transient:true});})));main.append(panel);
   main.append(section('班级与老师',...r.classes.map(c=>p(`${c.name} · ${c.teachers.join('、')||'待安排教师'}`)),!r.classes.length?p('尚未安排班级。'):null,manager()?el('a',{href:'/org?view=classes'},'管理班级关系 →'):null));
   if(student&&area==='org'){await reviewFamily(main,id);main.append(el('a',{href:'/org?view=classes'},'从班级任务查看学习记录 →'));}
   if(canManage&&current().serviceAvailable&&!r.roles.includes('org_owner')&&!self){const out=el('div');main.append(disclosure('重置登录密码',p('仅在本人无法登录时使用；会退出该账号已有登录，学习记录不受影响。'),button('生成新的初始密码',async()=>{if(!await confirmAction(`重置 ${r.name} 的密码？`,'旧密码和已有登录将立即失效。','确认重置'))return;out.replaceChildren(credentials(await api(`${base('org')}/profiles/${id}/password`,{method:'POST',body:{}})));}),out));}
 }
 async function voice(main,pupil){
   const data=await api(`${base('learn')}/voice-notice`);
   main.append(heading(null,'语音与设备'));
   const {authorization}=pupil;
   const panel=section('录音授权',p(recordingStatus(authorization)),authorization.allowed&&authorization.expiresAt?p(`有效期至 ${ui.dateText(authorization.expiresAt)}`):null,usageHelp(ui,'voice',data));
   if(authorization.allowed)panel.append(button('停止录音授权',async()=>{if(!await confirmAction('停止录音授权？',usageHelp(ui,'voice',data),'停止授权',true))return;await api(`${base('learn')}/students/${pupil.id}/authorization`,{method:'DELETE',body:{}});await render();}));
   if(!authorization.allowed||authorization.previousNotice)panel.append(form(authorization.previousNotice?'确认更新语音授权':'确认并继续',[
     field('确认人身份','source',{required:'',choices:[['','请选择确认人身份'],['guardian','学生的监护人'],['adult_self','已成年的学生本人']]}),
     check('我已阅读使用帮助中的录音授权说明，同意开展语音练习')
   ],async d=>{await api(`${base('learn')}/voice-confirmation`,{method:'POST',body:{source:d.source,confirmed:d.confirmed==='yes',noticeVersion:data.version}});navigateWorkspace('/learn');}));
   panel.append(el('a',{href:'/learn'},'返回任务列表'));main.append(panel);
   const device=section('当前浏览器的麦克风',el('a',{href:'/device-check',target:'_blank',rel:'noopener'},'检查当前设备 →'));
   try{const permission=await navigator.permissions.query({name:'microphone'});device.append(p(({granted:'当前状态：已允许',denied:'当前状态：已拒绝，请在地址栏的网站设置中开启',prompt:'当前状态：首次录音时询问'})[permission.state]));}catch{device.append(p('此浏览器不支持预先查询权限，开始录音时以浏览器提示为准。'));}main.append(device);
 }
 async function studentFamily(main){
   main.append(heading('家长陪伴','邀请家长关注你的练习','家长申请后，先由你确认，再由机构核对关系。'),usageHelp(ui,'family'));
   const rows=await api(`${base('learn')}/family-requests`),out=el('div');
   if(!rows.some(r=>['invited','pending','review'].includes(r.status)))main.append(button('生成家长邀请链接',async()=>{const r=await api(`${base('learn')}/family-requests`,{method:'POST',body:{}});const url=`${globalThis.location.origin}/family-join#request=${r.token}`;out.replaceChildren(section('把链接交给家长',field('邀请链接','invite',{value:url,readonly:''}),button('复制链接',async()=>{await navigator.clipboard.writeText(url);notice('已复制。',{transient:true});}),el('a',{href:url,target:'_blank',rel:'noopener'},'打开家长申请页面'),p('链接有效期 72 小时。仅在此刻显示完整链接，遗失可撤销后重新生成。')));}),out);
   for(const r of rows){
     const status={invited:'等待家长申请',pending:'等待你确认',review:'等待机构核对',accepted:'已关联',rejected:'未通过',revoked:'已撤销',expired:'已过期'}[r.status];
     const card=section(r.guardianName||'家长邀请',p([r.phone,status].filter(Boolean).join(' · ')),deadline(r));
     const decide=async decision=>{await api(`${base('learn')}/family-requests/${r.id}`,{method:'PATCH',body:{decision}});await render();};
     if(r.status==='pending')card.append(button('这是我的家长',()=>decide('confirm')),button('不是我的家长',()=>decide('reject')));
     if(['invited','pending','review','accepted'].includes(r.status))card.append(button(r.status==='accepted'?'解除关联':'撤销邀请或申请',async()=>{if(await confirmAction('撤销这项关联？',usageHelp(ui,'family')))await decide('revoke');},'secondary'));
     main.append(card);
   }
 }
 function deadline(r){
   return r.expiresAt&&['invited','pending','review'].includes(r.status)?p(`关联截止时间 ${ui.dateText(r.expiresAt)}`,'form-note'):null;
 }
 async function reviewFamily(main,studentId){
   const rows=(await api(`${base('org')}/family-requests`)).filter(r=>!studentId||r.studentId===studentId);
   if(!rows.length)return;
   const panel=section('待核对家长关系',usageHelp(ui,'family'));
   for(const r of rows)panel.append(el('article',{class:'member'},el('h3',{},`${r.studentName} · ${r.guardianName}`),
     p(`${r.phone} · 学生已确认。手机号尚未通过短信验证，请核对真实关系。`),deadline(r),
     form('确认关系',[field('关系核对记录编号','reference',{maxlength:'160'})],async d=>{
       await api(`${base('org')}/family-requests/${r.id}/review`,{method:'POST',body:{decision:'approve',reference:d.reference}});
       await render();notice('家长已关联。');
     }),button('拒绝申请',async()=>{
       await api(`${base('org')}/family-requests/${r.id}/review`,{method:'POST',body:{decision:'reject'}});await render();
     })));
   main.append(panel);
 }
 async function applications(main,{optional=false,linked=false}={}){
   const rows=await api('/api/family-requests/mine');
   if(optional&&!rows.length)return false;
   const status={pending:'等待学生确认',review:'学生已确认，等待机构核对',rejected:'申请未通过，请联系孩子所在机构',revoked:'申请或关联已撤销',expired:'邀请已过期，请让学生重新邀请',accepted:'已通过机构核对'};
   main.append(heading('家长陪伴','我的关联申请'));
   if(!rows.length)main.append(p('当前账号没有申请记录。请核对登录账号，或让学生重新邀请。'));
   for(const r of rows)main.append(section(r.guardianName||'关联申请',p(status[r.status]||'处理中'),deadline(r)));
   if(linked)main.append(el('a',{class:'button-link',href:'/learn?view=children'},'查看孩子的学习'));
   if(!optional)main.append(el('a',{class:'button-link secondary',href:'/workspaces'},'返回我的账号'));
   return true;
 }
 async function familyJoin(token){
   const main=el('main',{id:'main',class:'main learning-main'},p('正在核对家长邀请…'));
   document.querySelector('#app').replaceChildren(main);
   let ctx=null,target;
   function unavailable(error){
     if(error.code!=='FAMILY_INVITE_INVALID'||![404,409].includes(error.status))return false;
     main.replaceChildren(heading('家长陪伴','邀请已处理或失效','已提交申请的家长可以查看进度。若未提交或邀请已过期，请让学生在“家长陪伴”中重新生成邀请。'),
       el('a',{class:'button-link',href:ctx?'/account?view=family-requests':'/login?reason=family'},ctx?'查看我的关联申请':'登录查看我的关联申请'));
     return true;
   }
   try{
     try{ctx=await api('/api/workspace/context',{anonymous:true});}catch(error){if(error.status!==401)throw error;}
     target=await api('/api/family-requests/check',{method:'POST',body:{token},anonymous:true});
   }catch(error){
     if(!unavailable(error))main.replaceChildren(heading('家长陪伴','暂时无法核对邀请',error.message),button('重新核对邀请',()=>familyJoin(token)));
     return;
   }
   ui.setContext(ctx);
   const intro=heading('家长陪伴','申请关联孩子','用自己的家长账号提交申请，等待学生确认和机构核对。');
   main.replaceChildren(intro);
   const apply=()=>form('提交关联申请',[field('家长称呼','name',{maxlength:'80'}),field('联系电话','phone',{type:'tel',pattern:'1[3-9][0-9]{9}',maxlength:'11'}),check('我是孩子的家长或监护人，确认申请关联')],async d=>{
     try{await api('/api/family-requests/apply',{method:'POST',body:{token,name:d.name,phone:d.phone,confirmed:d.confirmed==='yes'}});}
     catch(error){if(unavailable(error))return;throw error;}
     main.replaceChildren(heading('家长陪伴','申请已提交','等待学生确认和机构核对。关联完成后，登录此账号进入“孩子的学习”。'),
       el('a',{class:'button-link',href:'/account?view=family-requests'},'查看我的关联申请'),el('a',{class:'button-link secondary',href:'/workspaces'},'进入我的账号'));
   });
   if(ctx){
     const changeAccount=button(target.isStudentAccount?'退出学生账号，家长登录':'退出并切换账号',async()=>{
       await api('/api/account/logout',{method:'POST',body:{}});
       ctx=null;ui.setContext(null);
       showLogin();
     },target.isStudentAccount?'':'secondary');
     if(target.isStudentAccount){
       main.append(section('请换用家长账号',p(`当前登录的是学生账号 ${ctx.username}。退出后，家长可以在本页登录或创建账号，不用重新打开邀请。`),
         changeAccount,p('家长提交后，请学生重新登录，在“家长陪伴”中确认申请。','form-note')));
     }else main.append(section('提交申请',p(`当前账号：${ctx.username}。请确认这是家长本人的账号。`),changeAccount,usageHelp(ui,'family'),apply()));
     return;
   }
   showLogin();
   async function login({username,password}){
     await api('/api/account/login',{method:'POST',body:{username,password},anonymous:true});
     await familyJoin(token);
   }
   function showLogin(created=''){
     const credentials=form('登录并继续',[
       field('账号','username',{value:created,autocomplete:'username',autocapitalize:'none'}),
       field('密码','password',{type:'password',maxlength:'128',autocomplete:'current-password'})
     ],login);
     main.replaceChildren(intro,section(created?'账号已创建，请登录继续':'已有账号',credentials));
     if(created){credentials.querySelector('[name=password]').focus();return;}
     main.append(disclosure('创建家长账号',form('创建账号并继续',[
       field('家长称呼','name'),
       field('登录账号','username',{pattern:'[a-z][a-z0-9_]{3,31}',autocomplete:'username',autocapitalize:'none',hint:'4—32 位，以小写字母开头；请勿使用孩子的账号。'}),
       field('设置密码','password',{type:'password',minlength:'12',maxlength:'128',autocomplete:'new-password'})
     ],async d=>{
       try{await api('/api/family-requests/register',{method:'POST',body:{...d,token},anonymous:true});}
       catch(error){if(unavailable(error))return;throw error;}
       try{await login(d);}catch{showLogin(d.username);}
     })));
   }
 }
 return {platform,directory,detail,voice,studentFamily,familyJoin,applications};
}
