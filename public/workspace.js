import {createProfileViews} from './workspace-profiles.js';
import {workspacePage,navigateWorkspace,replaceWorkspace,canonicalWorkspaceHref} from './workspace-routes.js';
import { createTeachingViews } from './workspace-teaching.js';
import { createLearningViews } from './workspace-learning.js';
import { createIssueViews } from './workspace-issues.js';
import { createUsageViews } from './workspace-usage.js';
import { createFamilyViews } from './workspace-family.js';
import { createMaterialViews } from './workspace-materials.js';
import {createSpeechViews} from './workspace-speech.js';
import { createAuthoringViews } from './workspace-authoring.js';
import { createPublicationViews } from './workspace-publication.js';
import { createWorkspaceHomeViews } from './workspace-home.js';
import { adminLinks, adminDestination, createDesignHelpers, singleWorkspace, usesLearningShell, pageRecovery } from './workspace-design.js';
import { accountGuidance } from './workspace-guidance.js';
import {renderWorkspaceHelp,safeHelpReturn} from './workspace-help.js';
const app = document.querySelector('#app');
const path = workspacePage().area;
const identityChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('speaking-workspace-identity') : null;
const protectedPage = !['/login','/join','/family-join','/station'].includes(path);
identityChannel?.addEventListener('message', event => {
  if (!protectedPage && path !== '/station') return;
  if (event.data === 'student-mode') { app.replaceChildren(); replaceWorkspace('/station'); }
  if (event.data === 'identity-changed') { app.replaceChildren(); replaceWorkspace('/workspaces'); }
});
// Do not preserve a teacher's roster in browser back/forward cache on a shared device.
window.addEventListener('pagehide', () => { if (protectedPage) app.replaceChildren(); });
window.addEventListener('pageshow', event => { if (event.persisted && protectedPage && path!=='/learn') location.reload(); });
const roleNames = { org_owner: '机构负责人', org_admin: '教务管理员', teacher: '教师', student: '学生' };
const stateNames = { trial: '试用中', active: '已启用', suspended: '已停用', closed: '已关闭', removed: '已移除', pending: '待接受', accepted: '已接受', revoked: '已撤销', expired: '已过期' };
let ctx;
let joinGeneration=0;
const familyRequestToken=path==='/family-join'?new URLSearchParams(location.hash.slice(1)).get('request'):null;
let inviteToken = ['/join','/family-join'].includes(path) ? new URLSearchParams(location.hash.slice(1)).get('token') : null;
if (inviteToken||familyRequestToken) history.replaceState(null, '', path);
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') node.className = value;
    else if (value !== undefined && value !== null) node.setAttribute(key, key==='href'?canonicalWorkspaceHref(value):value);
  }
  node.append(...children.filter(value => value !== null && value !== undefined)); return node;
}
const p = (text, className = 'hint') => el('p', { class: className }, text);
const button = (text, fn, className = 'secondary') => el('button', { type: 'button', class: className, onclick: event => run(event.currentTarget, fn) }, text);
const brand = () => el('a', { class: 'brand', href: '/workspaces' }, el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '说'), '开口小伙伴');
const badge = value => el('span', { class: `badge ${['suspended', 'closed', 'removed', 'expired', 'revoked'].includes(value) ? 'dim' : ''}` }, stateNames[value] ?? value);
const rolesText = roles => roles.map(role => roleNames[role]).join(' · ');
const dateText = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '长期有效';
const noticeTarget=()=>document.querySelector('.config-panel[open] .panel-feedback')??document.querySelector('.authoring-simulation[open] .simulation-feedback')??document.querySelector('#notice');
function notice(message) { const target=noticeTarget();target.textContent=message;target.hidden=false; }
function restoreActionFocus(control, hadFocus) {
  if (!hadFocus || document.activeElement !== document.body) return;
  const target = control?.isConnected ? control : document.querySelector('#main h1');
  if (target) { if (target.tagName === 'H1') target.tabIndex = -1; target.focus({preventScroll:true}); }
}
async function run(control, work) {
  if (control?.disabled) return;
  const hadFocus=document.activeElement===control;
  noticeTarget().hidden = true;
  if (control) {control.disabled = true;control.setAttribute('aria-busy','true');}
  try { await work(); } catch (error) { notice(error.message); }
  finally { if (control) {control.disabled = false;control.removeAttribute('aria-busy');restoreActionFocus(control,hadFocus);} }
}
async function api(url, { method = 'GET', body, rawBody, anonymous = false, csrfToken, signal, binary = false } = {}) {
  const headers = { 'Content-Type': rawBody === undefined ? 'application/json' : 'application/octet-stream' };
  if (ctx?.csrf) headers['X-CSRF-Token'] = ctx.csrf;
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (ctx?.selectedTenantId) headers['X-Tenant-Id'] = ctx.selectedTenantId;
  let response;
  try { response = await fetch(url, { method, headers, signal, credentials: 'same-origin', body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)) }); }
  catch { throw new Error('网络暂时无法连接，请稍后重试。'); }
  if(binary && response.ok)return response.blob();
  let result;
  try {result=await response.json();} catch {throw new Error('暂时无法获取结果，请稍后重新打开页面。');}
  if (!response.ok) {
    if (response.status === 401 && !anonymous && !['/join','/family-join','/station'].includes(path)) navigateWorkspace('/login?reason=expired');
    throw Object.assign(new Error(result.error?.message || '操作未完成，请稍后重试。'),{status:response.status,code:result.error?.code});
  }
  if (method === 'POST' && /^\/api\/teach\/[^/]+\/classes\/[^/]+\/station$/u.test(url)) identityChannel?.postMessage('student-mode');
  if (method === 'POST' && (['/api/account/login','/api/account/logout','/api/station/exit'].includes(url)||/^\/api\/family\/[^/]+\/links\/[^/]+\/handoff$/u.test(url))) identityChannel?.postMessage('identity-changed');
  return result;
}
function field(label, name, options = {}) {
  const { hint, choices, ...attrs } = options;
  const id=`field-${crypto.randomUUID()}`;
  const input = choices ? el('select', { name,id, ...attrs }, ...choices.map(([value, text]) => el('option', { value }, text)))
    : el('input', { name,id, required: '', ...attrs });
  const note=hint?el('p',{id:`${id}-hint`,class:'form-note'},hint):null;
  if(note)input.setAttribute('aria-describedby',note.id);
  const wrapper=el('div',{class:'form-field'},el('label',{for:id},label),input,note);
  if(attrs.type==='password') {
    const toggle=el('button',{type:'button',class:'password-toggle','aria-label':`显示${label}`,'aria-pressed':'false',onclick:()=>{
      const show=input.type==='password';input.type=show?'text':'password';toggle.textContent=show?'隐藏':'显示';toggle.setAttribute('aria-pressed',String(show));toggle.setAttribute('aria-label',`${show?'隐藏':'显示'}${label}`);
    }},'显示');
    wrapper.replaceChildren(el('label',{for:id},label),el('div',{class:'password-field'},input,toggle),note??'');
  }
  return wrapper;
}
function form(submitLabel, fields, action, {canSubmit=()=>true}={}) {
  const label=()=>typeof submitLabel==='function'?submitLabel():submitLabel;
  const error = el('p', { class: 'error', role: 'alert', tabindex:'-1', hidden: '' });
  const submit = el('button', { type: 'submit' }, label());submit.disabled=!canSubmit();
  const node = el('form', {}, ...fields, error, submit);
  node.addEventListener('submit', async event => {
    const previousFocus=document.activeElement,hadFocus=node.contains(previousFocus);
    event.preventDefault(); if (submit.disabled) return; error.hidden = true; document.querySelector('#notice').hidden = true; submit.disabled = true; submit.textContent='正在处理…';node.setAttribute('aria-busy', 'true');
    try { await action(Object.fromEntries(new FormData(node)), node); }
    catch (err) { error.textContent = err.message; error.hidden = false;error.focus(); }
    finally { submit.disabled = !canSubmit();submit.textContent=label();node.removeAttribute('aria-busy');restoreActionFocus(previousFocus,hadFocus); }
  });
  return node;
}
function empty(title, detail) { return el('div', { class: 'empty' }, el('h3', {}, title), p(detail)); }
function section(title, ...children) { return el('section', { class: 'section' }, el('div', { class: 'section-header' }, el('h2', {}, title)), ...children); }
function heading(label, title, detail) { return el('header', { class: 'page-heading' }, el('div', {}, p(label, 'eyebrow'), el('h1', {}, title), p(detail))); }
const {disclosure,searchableList,confirmAction,actionPanel}=createDesignHelpers({el,p});
function authLayout(title, detail, ...contents) {
  document.title = `${title} · 开口小伙伴`;
  const updating=Boolean(app.querySelector('.auth-card'));
  app.replaceChildren(el('main', { id: 'main', class: 'auth-layout' },
    el('div', { class: 'auth-story' }, brand(), el('p', {class:'story-headline'}, '每一次开口，', el('br'), '都是一点进步。'), p('和老师、小伙伴一起，把英语用起来。'), p('同一个账号，连接你的机构与课堂。', 'story-note hint')),
    el('section', { class: 'auth-card' }, el('header', {}, p('欢迎来到开口小伙伴', 'eyebrow'), el('h1', {tabindex:'-1'}, title), p(detail)), ...contents)));
  if(updating)app.querySelector('.auth-card h1').focus({preventScroll:true});
}
async function loginView() {
  const status = await api('/api/account/status', { anonymous: true });
  if (!status.configured) return authLayout('登录暂未开放', '平台正在准备账号服务。开放后，机构会向你发放账号。', p('请联系所在机构确认开放时间。'));
  authLayout('登录账号', '使用统一账号登录，进入你的工作台或学习页面。',
  new URLSearchParams(workspacePage().query).get('reason')==='handoff'?p('家长已退出。请学生本人登录，并核对自己的姓名和机构。','step-note'):null,
  new URLSearchParams(workspacePage().query).get('reason')==='expired'?p('登录已到期，请重新登录后继续。','step-note'):null,form('登录', [
    field('手机号或账号', 'username', { autocomplete: 'username', placeholder: '请输入手机号或账号', maxlength: '32', autocapitalize: 'none' }),
    field('密码', 'password', { type: 'password', autocomplete: 'current-password', placeholder: '请输入密码', maxlength: '128' }),
  ], async data => {
    await api('/api/account/login', { method: 'POST', body: data, anonymous: true });
    ctx=await api('/api/workspace/context');const destination=singleWorkspace(ctx);
    if(destination?.tenantId&&ctx.selectedTenantId!==destination.tenantId)await api('/api/workspace/switch',{method:'POST',body:{tenantId:destination.tenantId}});
    navigateWorkspace(destination?.path??'/workspaces');
  }),
  disclosure('首次使用或忘记密码',p('首次使用：机构负责人向平台领取账号；教师和学生向所在机构领取账号与临时密码，首次登录后修改密码。家长从学生分享的关联链接进入。'),p('忘记密码：教师和学生请联系机构负责人；机构负责人请联系平台管理员；家长和平台管理员请联系平台支持人员。恢复账号时，无需提供原密码。')),
  el('a',{href:'/device-check?returnTo=/login',class:'support-link'},'课前检查麦克风与声音'));
}
async function joinView() {
  const generation=++joinGeneration,token=inviteToken;
  if (!token) return authLayout('请重新打开邀请链接', '请打开老师或机构发来的完整链接；链接失效时，请联系邀请人重新生成。',el('a',{href:'/login',class:'button-link'},'已有账号，去登录'));
  authLayout('正在核对邀请','正在确认机构与账号，请稍等。');
  let invite;
  try { invite = await api('/api/invitations/preview', { method: 'POST', body: { token }, anonymous: true }); }
  catch (error) { if(generation===joinGeneration)authLayout('邀请暂不可用', error.message, el('a', { href: '/login' }, '返回登录'));return; }
  if(generation!==joinGeneration)return;
  let accountContext;try { accountContext = await api('/api/workspace/context', { anonymous: true }); } catch { accountContext = null; }
  if(generation!==joinGeneration)return;ctx=accountContext;
  const steps=el('ol',{class:'journey-steps','aria-label':'加入机构步骤'},...['核对邀请','登录或设置账号','确认加入'].map((text,index)=>el('li',{'aria-current':index===(ctx?2:1)?'step':undefined},text)));
  const summary = el('div', { class: 'step-note' }, el('strong', {}, invite.organization), p(`${rolesText(invite.roles)} · 指定账号 ${invite.username}`), p(`有效期至 ${dateText(invite.expiresAt)}`));
  if (ctx && ctx.username !== invite.username) return authLayout('请切换到受邀账号', `当前登录 ${ctx.username}，此邀请属于 ${invite.username}。`, summary,
    button('退出当前账号', async () => { await api('/api/account/logout', { method: 'POST', body: {} }); ctx = null; await joinView(); }));
  if (ctx) return authLayout('加入机构', '确认机构和身份后，完成加入。',steps, summary,
    button('确认加入', async () => {
      if(generation!==joinGeneration)return;
      await api('/api/invitations/accept', { method: 'POST', body: { token } });if(generation!==joinGeneration)return;inviteToken=null;
      ctx=await api('/api/workspace/context');const destination=singleWorkspace(ctx);
      if(generation!==joinGeneration)return;
      authLayout('已加入机构',`欢迎加入 ${invite.organization}。`,el('a',{href:destination?.path??'/workspaces',class:'button-link'},destination?.path==='/learn'?'进入我的学习':'进入工作台'));
    }, ''));
  const fields = [field('密码', 'password', { type: 'password', autocomplete: invite.existingAccount ? 'current-password' : 'new-password', minlength: invite.existingAccount ? '1' : '12', maxlength: '128', hint: invite.existingAccount ? '请输入这个账号原有的密码。' : '请设置 12—128 位密码，可使用一句容易记住的话。' })];
  if (!invite.existingAccount) fields.push(field('再次输入密码', 'confirmation', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128' }));
  authLayout(invite.existingAccount ? '登录后加入机构' : '设置你的账号', invite.existingAccount ? '使用这个账号原有的密码继续。' : '账号已由邀请人为你指定，设置密码后即可继续。',steps, summary,
    form(invite.existingAccount ? '登录并继续' : '创建账号并继续', fields, async data => {
      if(generation!==joinGeneration)return;
      if (!invite.existingAccount) {
        if (data.password !== data.confirmation) throw new Error('两次输入的密码不一致。');
        await api('/api/invitations/register', { method: 'POST', body: { token, password: data.password }, anonymous: true });
        if(generation!==joinGeneration)return;
        invite.existingAccount = true;
      }
      await api('/api/account/login', { method: 'POST', body: { username: invite.username, password: data.password }, anonymous: true });
      if(generation===joinGeneration)await joinView();
    }));
}
const current = () => ctx.memberships.find(item => item.tenant.id === ctx.selectedTenantId);
function linksFor(access) {
  const links = [];
  if (access.membership.roles.some(role => ['org_owner', 'org_admin'].includes(role))) links.push(['/org', '机构管理']);
  if (access.membership.roles.includes('teacher')) links.push(['/teach', '教学工作台']);
  if (access.membership.roles.includes('student')) links.push(['/learn', '我的学习']);
  return links;
}
function workspaceArea(){
  if(path==='/workspaces'){
    const area=new URLSearchParams(workspacePage().query).get('area');
    if(['platform','org','teach'].includes(area))return area;
  }
  if(path==='/admin')return 'platform';
  if(path==='/org')return 'org';
  if(path==='/teach')return 'teach';
  if(ctx.isPlatformAdmin)return 'platform';
  const roles=current()?.membership.roles??[];
  return roles.some(r=>['org_owner','org_admin'].includes(r))?'org':roles.includes('teacher')?'teach':null;
}
function identityPicker(){
  const choices=[];
  if(ctx.isPlatformAdmin)choices.push({title:'平台管理员',detail:'公共课程与机构服务',href:'/workspaces?area=platform'});
  for(const access of ctx.memberships)for(const [url,title]of linksFor(access))choices.push({title:`${access.tenant.name} · ${title}`,detail:access.serviceAvailable?'进入此机构的工作范围':'服务暂不可用，已有记录仍保留',tenantId:access.tenant.id,href:url==='/learn'?url:`/workspaces?area=${url.slice(1)}`});
  if(ctx.guardianLinks?.length)choices.push({title:'家长身份',detail:'查看已关联孩子的学习',href:'/learn?view=children'});
  if(choices.length<=1)return null;
  return actionPanel({label:'切换机构与身份',title:'切换机构与身份',variant:'modal',description:'每个工作范围按原有权限展示，不合并机构数据。',autoOpen:path==='/workspaces'&&!workspaceArea(),content:el('div',{class:'identity-choices'},...choices.map(choice=>button(choice.title,async()=>{
    if(choice.tenantId)await api('/api/workspace/switch',{method:'POST',body:{tenantId:choice.tenantId}});
    navigateWorkspace(choice.href);
  },'secondary')))});
}
function isCourseWorkflow(query){
  const view=query.get('view');
  return view==='materials'&&query.get('intent')==='create-course'||view==='authoring'&&['batchStart','batchPlan','curriculum'].some(key=>query.has(key));
}
function shell() {
  const access = current(); const nav = el('nav', { 'aria-label': '工作台导航' });
  const helpQuery=new URLSearchParams(workspacePage().query),inHelp=path==='/account'&&helpQuery.get('view')==='help';
  const helpHref=`/account?view=help&returnTo=${encodeURIComponent(inHelp?safeHelpReturn(helpQuery.get('returnTo')):workspacePage().area+('?'+workspacePage().query.toString()))}`;
  if(usesLearningShell(ctx,path)){
    const practicing=new URLSearchParams(workspacePage().query).has('session');
    const familyView=path==='/learn'&&new URLSearchParams(workspacePage().query).get('view')==='children'||!ctx.memberships.some(x=>x.membership.roles.includes('student'))&&ctx.guardianLinks?.length>0;
    const identityLabel=`${familyView?'家长':'学生'} · ${familyView?ctx.username:access?.membership.displayName||ctx.username}`;
    const identity=disclosure(practicing?'账号':identityLabel,
      p(familyView?'按机构与孩子分别查看':access?.tenant.name??'选择学习机构'),...(ctx.memberships.some(x=>x.membership.roles.includes('student'))?[el('a',{href:'/workspaces'},'我的学习')]:[]),...(ctx.guardianLinks?.length?[el('a',{href:'/learn?view=children'},'孩子的学习')]:[]),...(!familyView?[el('a',{href:'/learn?view=profile'},'我的资料'),el('a',{href:'/learn?view=family'},'家长陪伴'),el('a',{href:'/learn?view=voice'},'语音与设备')]:[]),el('a',{href:'/account'},'账号设置'),el('a',{href:'/workspaces'},'切换身份与机构'),
      el('a',{href:helpHref,target:inHelp?undefined:'_blank',rel:'noopener','aria-current':inHelp?'page':undefined},inHelp?'使用帮助':'使用帮助（新页面）'),button('退出登录',async()=>{await api('/api/account/logout',{method:'POST',body:{}});navigateWorkspace('/login');},'secondary small'));
    identity.classList.add('identity-menu');
    if(practicing)identity.querySelector('.disclosure-body').prepend(p(identityLabel,'eyebrow'));
    const main=el('main',{id:'main',class:'learning-main'}),logo=brand();logo.href=familyView?'/learn?view=children':'/learn';
    const header=practicing?el('header',{class:'learning-header practice-header'},el('a',{href:'/learn',class:'exit-practice'},'← 返回我的练习'),p('口语练习','practice-header-title'),identity):el('header',{class:'learning-header'},logo,el('div',{class:'actions'},identity,path!=='/learn'?el('a',{href:familyView?'/learn?view=children':'/learn',class:'exit-practice'},familyView?'孩子的学习':'回到练习'):null));
    app.replaceChildren(el('div',{class:`learning-shell${practicing?' is-practice-shell':''}`},header,main));
    return main;
  }
  const studioQuery=new URLSearchParams(workspacePage().query);
  if(studioQuery.get('view')==='authoring'&&['course','draft','job'].some(key=>studioQuery.has(key))){const main=el('main',{id:'main',class:'studio-main'});app.replaceChildren(el('div',{class:'studio-shell'},main));return main;}
  const area=workspaceArea(),home=area?`/workspaces?area=${area}`:'/workspaces';
  const links = [[home, '我的工作台'], ...(ctx.isPlatformAdmin ? adminLinks : []), ...(access ? linksFor(access) : []),...(ctx.guardianLinks?.length?[['/learn?view=children','孩子的学习']]:[]), ['/account', '账号设置']];
  const destination=adminDestination(new URLSearchParams(workspacePage().query));
  let groupBody;
  const navGroups=[];
  for (const [url, title, group] of links) {
    // Group only platform links; account and other identities stay independent.
    if(!url.startsWith('/admin'))groupBody=null;
    if(group){
      const key=`speaking:nav:${ctx.username}:${group}`;
      const body=el('div',{class:'nav-group-links'});
      const toggle=el('summary',{},group,el('span',{class:'nav-group-chevron','aria-hidden':'true'},'›'));
      const details=el('details',{class:'nav-group'},toggle,body);
      try{details.open=sessionStorage.getItem(key)==='open';}catch{}
      details.addEventListener('toggle',()=>{try{sessionStorage.setItem(key,details.open?'open':'closed');}catch{}});
      nav.append(details);groupBody=body;navGroups.push(details);
    }
    const selected=inHelp?false:path==='/admin'&&url.startsWith('/admin')?url===destination:path===url.split('?')[0];
    (groupBody??nav).append(el('a',{href:url,'aria-current':selected?'page':undefined},title));
  }
  for(const group of navGroups)if(group.querySelector('[aria-current="page"]')){group.open=true;group.classList.add('has-current');}
  nav.append(el('a',{href:helpHref,target:inHelp?undefined:'_blank',rel:'noopener','aria-current':inHelp?'page':undefined},inHelp?'使用帮助':'使用帮助（新页面）'));
  const main = el('main', { id: 'main', class: 'main' });
  const courseWorkflow=isCourseWorkflow(studioQuery),identity=el('div',{class:'identity'},p(`账号 · ${ctx.username}`),button('退出登录',async()=>{await api('/api/account/logout',{method:'POST',body:{}});navigateWorkspace('/login');},'secondary small'));
  const sidebar=el('aside',{class:'sidebar'},brand());
  if(courseWorkflow){
    const menu=el('div',{id:'course-workspace-menu',class:'course-workspace-menu'},nav,identity);
    const toggle=button('工作台菜单',()=>{const open=sidebar.classList.toggle('is-menu-open');toggle.setAttribute('aria-expanded',String(open));},'secondary small course-workspace-toggle');
    toggle.setAttribute('aria-controls',menu.id);toggle.setAttribute('aria-expanded','false');
    sidebar.append(toggle,menu);
  }else sidebar.append(nav,identity);
  app.replaceChildren(el('div', { class: `shell${courseWorkflow?' is-course-workflow':''}` }, sidebar,
  el('div', { class: 'main-wrap' }, el('header', { class: 'topbar' }, p(area==='platform'?'平台管理员':access?`${access.tenant.name} · ${area==='org'?'机构管理':area==='teach'?'教师':rolesText(access.membership.roles)}`:'欢迎回来'),identityPicker()), main)));
  return main;
}
async function workspaces(main) {
  if(!ctx.memberships.length&&!ctx.isPlatformAdmin&&!ctx.guardianLinks?.length){const pending=await api('/api/family-requests/mine');if(pending.length){main.append(heading('家长陪伴','我的关联申请','关联完成后可查看孩子的学习摘要。'));for(const r of pending)main.append(section(r.guardianName||'关联申请',p(({pending:'等待学生确认',review:'学生已确认，等待机构核对',rejected:'申请未通过，请联系孩子所在机构',revoked:'申请已撤销',expired:'邀请已过期，请让学生重新邀请',accepted:'关系暂不可用，请联系机构'})[r.status]||'处理中')));return;}}
  if(!usesLearningShell(ctx,path)){
    const single=singleWorkspace(ctx);
    if(single?.path.startsWith('/workspaces')&&!current()){
      await api('/api/workspace/switch',{method:'POST',body:{tenantId:single.tenantId}});replaceWorkspace(single.path);return;
    }
    const area=workspaceArea();
    if(area&& (area==='platform'||current())){if(area==='org')main.append(el('nav',{class:'subnav','aria-label':'教学组织'},el('a',{href:'/org/classes'},'班级管理'),el('a',{href:'/org/teachers'},'教师档案'),el('a',{href:'/org/students'},'学生档案与家长申请')));return homeViews.view(main,area);}
    main.append(heading('我的工作台','开始今天的工作','请先从顶部切换到要使用的机构和身份。'),section('选择工作范围',p(ctx.memberships.length?'选择后会显示该范围的待办、最近工作和提醒。':'请联系机构负责人建立账号并安排相应身份。')));
    return;
  }
  document.title = '我的工作台 · 开口小伙伴';
  main.append(heading('工作台', '选择机构和身份', '请确认要进入的机构。不同机构的任务和记录分别保存。'));
  const cards = el('div', { class: 'workspace-grid' });
  if(ctx.guardianLinks?.length)cards.append(el('article',{class:'workspace-card'},p('家长身份','eyebrow'),el('h2',{},'孩子的学习'),p(`已关联 ${ctx.guardianLinks.length} 项学生档案，按机构分别管理。`),el('a',{href:'/learn?view=children'},'查看孩子 →')));
  if (ctx.isPlatformAdmin) cards.append(el('article', { class: 'workspace-card' }, p('平台运营', 'eyebrow'), el('h2', {}, '平台管理'), p('开通机构，管理服务状态。'), el('a', { href: '/admin' }, '进入平台管理 →')));
  for (const access of ctx.memberships) cards.append(el('article', { class: 'workspace-card' }, badge(access.tenant.status), el('h2', {}, access.tenant.name), p(rolesText(access.membership.roles)),access.tenant.id===ctx.selectedTenantId?p('当前机构','form-note'):null,
    !access.serviceAvailable ? p(access.membership.roles.some(role=>['org_owner','org_admin'].includes(role))?'机构服务暂未开放，请联系平台管理员核对。':'机构服务暂未开放，请联系老师或机构负责人。') : null,
    el('div', { class: 'actions' }, ...linksFor(access).map(([url, text]) => button(text, async () => {
      await api('/api/workspace/switch', { method: 'POST', body: { tenantId: access.tenant.id } }); navigateWorkspace(url);
    })))));
  main.append(cards.children.length ? cards : empty('暂无可用身份', '请联系所在机构核对账号状态。家长请从学生分享的关联链接提交申请。'));
}
function usernameFields() { return [field('姓名', 'displayName', { maxlength: '80', autocomplete: 'off', placeholder: '成员姓名' }), field('指定账号', 'username', { pattern: '[a-zA-Z][a-zA-Z0-9_]{3,31}', maxlength: '32', autocomplete: 'off', autocapitalize: 'none', placeholder: '例如 teacher_lin', hint: '4—32 位字母、数字或下划线，以字母开头。已有账号请填写原账号。' })]; }
function invitationResult(invitation, container) {
  container.dataset.invitationId = invitation.id;
  const url = `${location.origin}/join#token=${invitation.token}`;
  const input = el('input', { value: url, readonly: '', 'aria-label': '邀请链接' });
  container.replaceChildren(el('div', { class: 'invite-result', role: 'status' }, el('h3', {}, '邀请已生成'), p(`请将链接私下交给 ${invitation.displayName}，账号：${invitation.username}。`), input,
    el('div', { class: 'actions' }, button('复制邀请链接', async () => {
      try { await navigator.clipboard.writeText(url); notice('邀请链接已复制。'); }
      catch { input.select(); notice('请复制已选中的邀请链接。'); }
    })), p(`有效期至 ${dateText(invitation.expiresAt)}。完整链接仅在本次生成后显示；丢失时请撤销后重建。`, 'form-note')));
}
function inviteList(items, prefix, refresh) {
  const list = el('div', { class: 'invite-list' });
  for (const item of items) list.append(el('div', { class: 'invite-row' }, el('div', {}, el('strong', {}, `${item.displayName} · ${item.username}`), p(`${item.organization || ''} ${rolesText(item.roles)}`), p(`截止 ${dateText(item.expiresAt)}`)),
    el('div', { class: 'actions' }, badge(item.status), ['pending', 'expired'].includes(item.status) ? button('撤销', async () => { await api(`${prefix}/${item.id}`, { method: 'DELETE' }); await refresh(item.id); notice('邀请已撤销。'); }, 'secondary small') : null)));
  return list.children.length ? list : empty('暂无邀请', '生成邀请后，可以在这里查看接受情况。');
}
async function admin(main) {
  const adminView=new URLSearchParams(workspacePage().query).get('view')??'tenants';
  if(['published','legacy'].includes(adminView))main.append(el('nav',{class:'subnav','aria-label':'课程库范围'},... [['published','已发布课时'],['legacy','历史课程']].map(([view,label])=>el('a',{href:`/admin?view=${view}`,'aria-current':view===adminView?'page':undefined},label))));
  if(adminView==='materials')return materialViews.view(main);
  if(adminView==='courses'&&['versions','availability'].includes(new URLSearchParams(workspacePage().query).get('courseView')))return learningViews.platform(main);
  if(['authoring','courses'].includes(adminView))return authoringViews.view(main);
  if(adminView==='models')return authoringViews.modelView(main);
  if(adminView==='speech')return speechViews.platform(main);
  if(adminView==='recordings') {
    const endpoint='/api/platform/recordings',setting=await api(endpoint);
    const days=field('录音保留天数','days',{type:'number',min:1,max:setting.maxDays,step:1});
    days.querySelector('input').value=setting.days;
    main.append(heading('系统设置','录音留存','适用于开启录音留存的作业。修改期限从新提交的录音开始生效。'),
      section('保留期限',!setting.available?p('作业录音存储尚未配置。','step-note'):null,
        form('保存保留期限',[days],async data=>{
          await api(endpoint,{method:'PUT',body:{days:Number(data.days)}});
          await render();notice('录音保留期限已更新。');
        })));
    return;
  }
  if(adminView==='issues')return issueViews.view(main);
  if(['review','published'].includes(adminView))return publicationViews.view(main);
  if(adminView==='usage'){main.append(p('这里管理机构的学生练习与服务额度。','form-note'),el('a',{href:'/admin?view=models&usage=1'},'查看课程制作 token 用量'));return createUsageViews({el,p,field,form,section,heading,api,render,notice,dateText}).platform(main);}
  if(new URLSearchParams(workspacePage().query).get('view')==='legacy')return learningViews.platform(main);
  return profileViews.platform(main);
}
async function organization(main) {
  const profileView=new URLSearchParams(workspacePage().query).get('view');
  if(['students','teachers'].includes(profileView)){main.append(teachingViews.orgTabs(profileView));return profileViews.directory(main,profileView==='students'?'student':'teacher');}
  if(!profileView)return teachingViews.organization(main);
  if(new URLSearchParams(workspacePage().query).get('view')==='issues'){main.append(teachingViews.orgTabs('issues'));return issueViews.view(main);}
  if(['review','published'].includes(new URLSearchParams(workspacePage().query).get('view'))){main.append(teachingViews.orgTabs(new URLSearchParams(workspacePage().query).get('view')));return publicationViews.view(main);}
  if(new URLSearchParams(workspacePage().query).get('view')==='authoring'){main.append(teachingViews.orgTabs('authoring'));return authoringViews.view(main);}
  if(new URLSearchParams(workspacePage().query).get('view')==='materials'){main.append(teachingViews.orgTabs('materials'));return materialViews.view(main);}
  if (['classes','students','courses'].includes(new URLSearchParams(workspacePage().query).get('view'))) return teachingViews.organization(main);
  const access = current(); if (!access) return navigateWorkspace('/workspaces');
  document.title = `${access.tenant.name} · 机构管理`;
  const base = `/api/org/${access.tenant.id}`;
  const members=await api(`${base}/members`);
  main.append(heading('机构管理', access.tenant.name, '管理现有账号的角色与状态；教师、学生在各自档案入口建档。'));
  main.append(teachingViews.orgTabs('members'));
  main.append(disclosure('第一次组织课堂，从这里开始',el('ol',{class:'setup-list'},
    el('li',{},el('strong',{},'建立教师和学生账号'),p('建档后即可安排班级。')),
    el('li',{},el('a',{href:'/org?view=classes'},'建立班级并安排师生')),
    el('li',{},el('a',{href:'/org?view=students'},'查看学生档案与家长申请')),
    el('li',{},el('a',{href:'/org?view=courses'},'查看可用课程'),p('课程就绪后，由任教老师布置练习。')))));
  if (!access.serviceAvailable) main.append(p('机构服务暂不可用。仍可撤销邀请或停用成员；如需恢复服务，请联系平台管理员。', 'step-note'));
  const owner = access.membership.roles.includes('org_owner');
  const list = section(`机构成员 · ${members.length}`);
  const memberRows=[];
  for (const member of members) {
    const isOwner = member.roles.includes('org_owner');
    const editable = owner || !member.roles.includes('org_admin') && !isOwner;
    const card = el('article', { class: 'member' }, el('div', { class: 'member-head' }, el('div', {}, el('h3', {}, member.displayName, member.id === access.membership.id ? '（你）' : ''), p(rolesText(member.roles))), badge(member.status)));
    if (editable) {
      const actions = el('div', { class: 'member-controls' });
      if (access.serviceAvailable) {
        const choices = isOwner ? [['org_owner', '机构负责人'], ['org_owner,teacher', '机构负责人 + 教师'], ['org_owner,org_admin', '机构负责人 + 教务管理员'], ['org_owner,org_admin,teacher', '机构负责人 + 教务管理员 + 教师']]
          : [['teacher', '教师'], ['student', '学生'], ...(owner ? [['org_admin', '教务管理员'], ['org_admin,teacher', '教务管理员 + 教师']] : [])];
        const select = el('select', { 'aria-label': `${member.displayName}的角色` }, ...choices.map(([value, text]) => el('option', { value }, text)));
        select.value = choices.find(([value]) => value.split(',').sort().join(',') === [...member.roles].sort().join(','))?.[0] ?? choices[0][0];
        actions.append(select, button('保存角色', async () => { await api(`${base}/members/${member.id}`, { method: 'PATCH', body: { roles: select.value.split(',') } }); await render(); notice('成员角色已更新。'); }, 'secondary small'));
      }
      if (!isOwner) {
        if (member.status === 'active' || access.serviceAvailable) actions.append(button(member.status === 'active' ? '停用' : '恢复', async () => {
          await api(`${base}/members/${member.id}`, { method: 'PATCH', body: { status: member.status === 'active' ? 'suspended' : 'active' } }); await render(); notice('成员状态已更新。');
        }, 'secondary small'));
        if (owner && access.serviceAvailable && member.status === 'active' && member.roles.some(role => ['teacher', 'org_admin'].includes(role))) actions.append(button('转交负责人', async () => {
          if (!await confirmAction(`转交负责人给 ${member.displayName}？`,'你将保留教务管理员身份；对方将负责本机构的人员与服务管理。','确认转交')) return;
          await api(`${base}/ownership`, { method: 'POST', body: { membershipId: member.id } }); await render(); notice('负责人已转交。');
        }, 'secondary small'));
      }
      card.append(disclosure('管理成员',actions));
    }
    memberRows.push({node:card,text:`${member.displayName} ${rolesText(member.roles)}`,tags:[member.status,...member.roles]});
  }
  searchableList(list,{label:'查找成员',rows:memberRows,filters:[['all','全部成员'],['teacher','教师'],['student','学生'],['org_admin','教务管理员'],['suspended','已停用']]});
  main.append(list);
}
async function account(main) {
  const query=new URLSearchParams(workspacePage().query);
  if(query.get('view')==='help')return renderWorkspaceHelp({el,p,section,heading},main,ctx,query,await api('/api/recordings/policy').catch(()=>null));
  document.title='账号设置 · 开口小伙伴';
  main.classList.add('account-main');
  const guidance=accountGuidance(ctx);
  if(ctx.mustChangePassword)main.append(p('请先修改机构发给你的初始密码，修改后即可进入工作台。','step-note'));
  const access=current();
  const facts=el('dl',{class:'account-facts'},el('dt',{},'登录账号'),el('dd',{},ctx.username));
  facts.append(el('dt',{},'账号身份'),el('dd',{},guidance.roleText));
  if(guidance.showTenant)facts.append(el('dt',{},'当前机构'),el('dd',{},access?.tenant.name??'尚未选择机构'));
  const help=disclosure(guidance.helpTitle,p(guidance.help),guidance.link?el('a',{href:guidance.link.href},guidance.link.label):null);
  main.append(heading('账号设置', '我的账号', guidance.description),
    section('账号信息',facts),
    section('修改密码',p('保存后，其他设备上的登录会退出。当前设备可继续使用。'), form('保存新密码', [
    field('原密码', 'currentPassword', { type: 'password', autocomplete: 'current-password', maxlength: '128' }), field('新密码', 'newPassword', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128', hint: '12—128 位，建议使用不易被猜中的短句。' }), field('再次输入新密码', 'confirmation', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128' }),
  ], async (data, node) => { if (data.newPassword !== data.confirmation) throw new Error('两次输入的新密码不一致。'); await api('/api/account/password', { method: 'POST', body: { currentPassword: data.currentPassword, newPassword: data.newPassword } }); node.reset(); ctx = await api('/api/workspace/context'); notice('密码已更新，其他登录设备已退出。');navigateWorkspace('/workspaces'); })),
    help,el('a',{href:'/account?view=help&returnTo=%2Faccount',target:'_blank',rel:'noopener'},'查看使用帮助（新页面）'));
}
let pageRenderGeneration=0;
async function renderPage() {
  const mark=++pageRenderGeneration;
  speechViews.clear();
  materialViews.clear();
  authoringViews.clear();
  learningViews.clear();
  familyViews.clear();
  if (path === '/login') return loginView();
  if (path === '/join') return joinView();
  if (path === '/family-join') return familyRequestToken?profileViews.familyJoin(familyRequestToken):familyViews.join(inviteToken);
  const context = await api('/api/workspace/context');
  if(mark!==pageRenderGeneration||path==='/learn'&&document.hidden)return;
  ctx=context;
  if(ctx.mustChangePassword&&path!=='/account'){replaceWorkspace('/account');return;}
  const main = shell();
  const loading=p('正在加载，请稍等…','inline-loading');loading.setAttribute('role','status');main.append(loading);main.setAttribute('aria-busy','true');
  try {
    if (path === '/admin') return await admin(main);
    if (path === '/org') return await organization(main);
    if (path === '/account') return await account(main);
    if (path === '/teach') {
      if(['profile','students','teachers'].includes(new URLSearchParams(workspacePage().query).get('view')))return new URLSearchParams(workspacePage().query).get('view')==='profile'?profileViews.detail(main,current().membership.id,'teach'):profileViews.directory(main,'student','teach');
      let canAuthor=false;try{canAuthor=(await api(`/api/teach/${current().tenant.id}/materials/access`)).canAuthor;}catch(error){if(error.status!==403)throw error;}
      const contentAccess=await api(`/api/teach/${current().tenant.id}/content/access`);
      const teachQuery=workspacePage().query;
      if(!isCourseWorkflow(teachQuery))main.append(el('nav',{class:'subnav','aria-label':'教学内容'},el('a',{href:'/teach'},'我的班级'),el('a',{href:'/teach?view=students'},'学生档案'),el('a',{href:'/teach?view=profile'},'我的资料'),...(canAuthor?[el('a',{href:'/teach?view=materials'},'我的编课材料'),el('a',{href:'/teach?view=authoring'},'课程制作')]:[]),...(contentAccess.canReview||contentAccess.canPublish?[el('a',{href:'/teach?view=review'},'内容审核')]:[]),el('a',{href:'/teach?view=published'},'发布课程'),el('a',{href:'/teach?view=issues'},'课程问题')));
      if(new URLSearchParams(workspacePage().query).get('view')==='materials')return await materialViews.view(main);
      if(new URLSearchParams(workspacePage().query).get('view')==='authoring')return await authoringViews.view(main);
      if(new URLSearchParams(workspacePage().query).get('view')==='issues')return await issueViews.view(main);
      if(['review','published'].includes(new URLSearchParams(workspacePage().query).get('view')))return await publicationViews.view(main);
      return await teachingViews.teacher(main);
    }
    if (path === '/learn') return new URLSearchParams(workspacePage().query).get('view')==='children'?await familyViews.learner(main):await teachingViews.learner(main);
    return await workspaces(main);
  } finally {loading.remove();main.removeAttribute('aria-busy');}
}
async function render() {
  const previousFocus=document.activeElement;
  const mark=pageRenderGeneration+1;
  try {
    await renderPage();
    if(previousFocus&&previousFocus!==document.body&&!previousFocus.isConnected){
      const title=document.querySelector('#main h1');if(title){title.tabIndex=-1;title.focus({preventScroll:true});}
    }
  }
  catch(error) {
    if(mark!==pageRenderGeneration||['/learn','/station'].includes(path)&&document.hidden)return;
    const recovery=pageRecovery(error,{context:ctx,path});
    document.title=`${recovery.title} · 开口小伙伴`;
    const panel=el('section',{class:'state-panel',role:'alert',tabindex:'-1'},p('暂时无法继续','eyebrow'),el('h1',{},recovery.title),p(recovery.detail),
      el('div',{class:'actions'},recovery.retry?button(['/learn','/station'].includes(path)?'重新连接':'重新打开页面',()=>['/learn','/station'].includes(path)?render():location.reload(),''):null,el('a',{href:'/workspaces'},'返回工作台'),el('a',{href:'/login'},'返回登录')));
    const main=document.querySelector('#main');
    if(main){main.replaceChildren(panel);main.classList.remove('is-practicing');}
    else app.replaceChildren(el('main',{id:'main',class:'main'},panel));
    panel.focus();
  }
}
const issueViews=createIssueViews({el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText});
const homeViews=createWorkspaceHomeViews({el,p,section,heading,api,dateText});
const learningViews=createLearningViews({issues:issueViews,el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText});
const materialViews=createMaterialViews({el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText});
const publicationViews=createPublicationViews({issues:issueViews,el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText});
const speechViews=createSpeechViews({el,p,button,field,form,section,heading,api,render,notice});
const authoringViews=createAuthoringViews({el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText,publication:publicationViews,noteActor:()=>ctx?.username});
const familyViews=createFamilyViews({el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText,authLayout,getContext:()=>ctx,setContext:value=>{ctx=value;}});
const profileViews=createProfileViews({el,p,button,field,form,section,heading,api,current,render,notice,setContext:value=>{ctx=value;}});
const teachingViews=createTeachingViews({el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText,learningViews,familyViews,profileViews});
window.addEventListener('pagehide',()=>familyViews.clear());
window.addEventListener('pagehide',()=>materialViews.clear());
window.addEventListener('pagehide',()=>authoringViews.clear());
window.addEventListener('pagehide',()=>speechViews.clear());
window.addEventListener('hashchange',()=>{
  if(!['/join','/family-join'].includes(path))return;
  const token=new URLSearchParams(location.hash.slice(1)).get('token');
  if(!token)return;
  inviteToken=token;history.replaceState(null,'',path);void render();
});
void render();
