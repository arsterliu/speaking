import {workspaceLocation as location,canonicalWorkspaceHref} from './workspace-routes.js';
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
const path = location.pathname;
const identityChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('speaking-workspace-identity') : null;
const protectedPage = !['/login','/join','/family-join','/station'].includes(path);
identityChannel?.addEventListener('message', event => {
  if (!protectedPage && path !== '/station') return;
  if (event.data === 'student-mode') { app.replaceChildren(); location.replace('/station'); }
  if (event.data === 'identity-changed') { app.replaceChildren(); location.replace('/workspaces'); }
});
// Do not preserve a teacher's roster in browser back/forward cache on a shared device.
window.addEventListener('pagehide', () => { if (protectedPage) app.replaceChildren(); });
window.addEventListener('pageshow', event => { if (event.persisted && protectedPage && path!=='/learn') location.reload(); });
const roleNames = { org_owner: '机构负责人', org_admin: '教务管理员', teacher: '教师', student: '学生' };
const stateNames = { trial: '试用中', active: '已启用', suspended: '已停用', closed: '已关闭', removed: '已移除', pending: '待接受', accepted: '已接受', revoked: '已撤销', expired: '已过期' };
let ctx;
let joinGeneration=0;
let inviteToken = ['/join','/family-join'].includes(path) ? new URLSearchParams(location.hash.slice(1)).get('token') : null;
if (inviteToken) history.replaceState(null, '', path);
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
    if (response.status === 401 && !anonymous && !['/join','/family-join','/station'].includes(path)) location.assign('/login?reason=expired');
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
  if (!status.configured) return authLayout('登录暂未开放', '平台正在准备账号服务。启用后，即可通过机构邀请加入。', p('如果你已经收到邀请，请联系邀请人为你确认开放时间。'));
  authLayout('登录账号', '使用统一账号登录，进入你的工作台或学习页面。',
  new URLSearchParams(location.search).get('reason')==='handoff'?p('家长已退出。请学生本人登录，并核对自己的姓名和机构。','step-note'):null,
  new URLSearchParams(location.search).get('reason')==='expired'?p('登录已到期，请重新登录后继续。','step-note'):null,form('登录', [
    field('账号', 'username', { autocomplete: 'username', placeholder: '请输入账号', maxlength: '32', autocapitalize: 'none' }),
    field('密码', 'password', { type: 'password', autocomplete: 'current-password', placeholder: '请输入密码', maxlength: '128' }),
  ], async data => {
    await api('/api/account/login', { method: 'POST', body: data, anonymous: true });
    ctx=await api('/api/workspace/context');const destination=singleWorkspace(ctx);
    if(destination?.tenantId&&ctx.selectedTenantId!==destination.tenantId)await api('/api/workspace/switch',{method:'POST',body:{tenantId:destination.tenantId}});
    location.assign(destination?.path??'/workspaces');
  }),
  disclosure('首次使用或忘记密码',p('首次使用：受邀用户请打开完整邀请链接，完成账号设置后加入。平台管理员账号由部署维护人员开通。'),p('忘记密码：学生和家长可联系老师或所在机构；教师请联系机构负责人；机构负责人和平台管理员请联系部署维护人员。恢复账号时，无需向协助人员提供密码。')),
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
    const area=new URLSearchParams(location.search).get('area');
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
    location.assign(choice.href);
  },'secondary')))});
}
function shell() {
  const access = current(); const nav = el('nav', { 'aria-label': '工作台导航' });
  const helpQuery=new URLSearchParams(location.search),inHelp=path==='/account'&&helpQuery.get('view')==='help';
  const helpHref=`/account?view=help&returnTo=${encodeURIComponent(inHelp?safeHelpReturn(helpQuery.get('returnTo')):location.pathname+location.search)}`;
  if(usesLearningShell(ctx,path)){
    const practicing=new URLSearchParams(location.search).has('session');
    const familyView=path==='/learn'&&new URLSearchParams(location.search).get('view')==='children'||!ctx.memberships.some(x=>x.membership.roles.includes('student'))&&ctx.guardianLinks?.length>0;
    const identityLabel=`${familyView?'家长':'学生'} · ${familyView?ctx.username:access?.membership.displayName||ctx.username}`;
    const identity=disclosure(practicing?'更多':identityLabel,
      p(familyView?'按机构与孩子分别查看':access?.tenant.name??'选择学习机构'),...(ctx.memberships.some(x=>x.membership.roles.includes('student'))?[el('a',{href:'/workspaces'},'我的学习')]:[]),...(ctx.guardianLinks?.length?[el('a',{href:'/learn?view=children'},'孩子的学习')]:[]),el('a',{href:'/account'},'账号设置'),el('a',{href:'/workspaces'},'切换身份与机构'),
      el('a',{href:helpHref,target:inHelp?undefined:'_blank',rel:'noopener','aria-current':inHelp?'page':undefined},inHelp?'使用帮助':'使用帮助（新页面）'),button('退出登录',async()=>{await api('/api/account/logout',{method:'POST',body:{}});location.assign('/login');},'secondary small'));
    identity.classList.add('identity-menu');
    if(practicing)identity.querySelector('.disclosure-body').prepend(p(identityLabel,'eyebrow'));
    const main=el('main',{id:'main',class:'learning-main'}),logo=brand();logo.href=familyView?'/learn?view=children':'/learn';
    const header=practicing?el('header',{class:'learning-header practice-header'},el('a',{href:'/learn',class:'exit-practice'},'← 返回我的练习'),p('口语练习','practice-header-title'),identity):el('header',{class:'learning-header'},logo,el('div',{class:'actions'},identity,path!=='/learn'?el('a',{href:familyView?'/learn?view=children':'/learn',class:'exit-practice'},familyView?'孩子的学习':'回到练习'):null));
    app.replaceChildren(el('div',{class:`learning-shell${practicing?' is-practice-shell':''}`},header,main));
    return main;
  }
  const studioQuery=new URLSearchParams(location.search);
  if(studioQuery.get('view')==='authoring'&&['course','draft','job'].some(key=>studioQuery.has(key))){const main=el('main',{id:'main',class:'studio-main'});app.replaceChildren(el('div',{class:'studio-shell'},main));return main;}
  const area=workspaceArea(),home=area?`/workspaces?area=${area}`:'/workspaces';
  const links = [[home, '我的工作台'], ...(ctx.isPlatformAdmin ? adminLinks : []), ...(access ? linksFor(access) : []),...(ctx.guardianLinks?.length?[['/learn?view=children','孩子的学习']]:[]), ['/account', '账号设置']];
  const destination=adminDestination(new URLSearchParams(location.search));
  for (const [url, title, group] of links) {
    if(group)nav.append(el('p',{class:'nav-group-label'},group));
    const selected=inHelp?false:path==='/admin'&&url.startsWith('/admin')?url===destination:path===url.split('?')[0];
    nav.append(el('a',{href:url,'aria-current':selected?'page':undefined},title));
  }
  nav.append(el('a',{href:helpHref,target:inHelp?undefined:'_blank',rel:'noopener','aria-current':inHelp?'page':undefined},inHelp?'使用帮助':'使用帮助（新页面）'));
  const main = el('main', { id: 'main', class: 'main' });
  app.replaceChildren(el('div', { class: 'shell' }, el('aside', { class: 'sidebar' }, brand(), nav,
    el('div', { class: 'identity' }, p(`账号 · ${ctx.username}`), button('退出登录', async () => { await api('/api/account/logout', { method: 'POST', body: {} }); location.assign('/login'); }, 'secondary small'))),
  el('div', { class: 'main-wrap' }, el('header', { class: 'topbar' }, p(area==='platform'?'平台管理员':access?`${access.tenant.name} · ${area==='org'?'机构管理':area==='teach'?'教师':rolesText(access.membership.roles)}`:'欢迎回来'),identityPicker()), main)));
  return main;
}
async function workspaces(main) {
  if(!usesLearningShell(ctx,path)){
    const single=singleWorkspace(ctx);
    if(single?.path.startsWith('/workspaces')&&!current()){
      await api('/api/workspace/switch',{method:'POST',body:{tenantId:single.tenantId}});location.replace(single.path);return;
    }
    const area=workspaceArea();
    if(area&& (area==='platform'||current()))return homeViews.view(main,area);
    main.append(heading('我的工作台','开始今天的工作','请先从顶部切换到要使用的机构和身份。'),section('选择工作范围',p(ctx.memberships.length?'选择后会显示该范围的待办、最近工作和提醒。':'接受机构邀请后，就能开始教学与课程工作。')));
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
      await api('/api/workspace/switch', { method: 'POST', body: { tenantId: access.tenant.id } }); location.assign(url);
    })))));
  main.append(cards.children.length ? cards : empty('等待机构邀请', '你已成功登录。请打开机构发来的邀请链接，加入后就能在这里找到工作台。'));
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
  const adminView=new URLSearchParams(location.search).get('view')??'tenants';
  if(['published','legacy'].includes(adminView))main.append(el('nav',{class:'subnav','aria-label':'课程库范围'},... [['published','已发布课时'],['legacy','历史课程']].map(([view,label])=>el('a',{href:`/admin?view=${view}`,'aria-current':view===adminView?'page':undefined},label))));
  if(adminView==='materials')return materialViews.view(main);
  if(adminView==='courses'&&['versions','availability'].includes(new URLSearchParams(location.search).get('courseView')))return learningViews.platform(main);
  if(['authoring','courses'].includes(adminView))return authoringViews.view(main);
  if(adminView==='models')return authoringViews.modelView(main);
  if(adminView==='speech')return speechViews.platform(main);
  if(adminView==='issues')return issueViews.view(main);
  if(['review','published'].includes(adminView))return publicationViews.view(main);
  if(adminView==='usage'){main.append(p('这里管理机构的学生练习与服务额度。','form-note'),el('a',{href:'/admin?view=models&usage=1'},'查看课程制作 token 用量'));return createUsageViews({el,p,field,form,section,heading,api,render,notice,dateText}).platform(main);}
  if(new URLSearchParams(location.search).get('view')==='legacy')return learningViews.platform(main);
  document.title = '平台管理 · 开口小伙伴';
  const [organizations, invitations] = await Promise.all([api('/api/platform/tenants'), api('/api/platform/invitations')]);
  main.append(heading('平台管理', '机构与服务', '开通机构账号，管理各机构的服务状态和使用期限。'));
  const pendingCount = el('strong', {}, String(invitations.filter(x => x.status === 'pending').length));
  main.append(el('div', { class: 'stats' }, ...[[organizations.length, '机构总数'], [organizations.filter(x => ['trial', 'active'].includes(x.status)).length, '试用 / 启用']].map(([count, text]) => el('div', { class: 'stat' }, el('strong', {}, String(count)), el('span', {}, text))), el('div', { class: 'stat' }, pendingCount, el('span', {}, '待接受邀请'))));
  const output = el('div'); const pending = section('负责人邀请');
  const refresh = async revokedId => {
    if (revokedId && output.dataset.invitationId === revokedId) output.replaceChildren(p('这份邀请已撤销。', 'step-note'));
    const items = await api('/api/platform/invitations');
    pendingCount.textContent = String(items.filter(x => x.status === 'pending').length);
    pending.replaceChildren(el('h2', {}, '负责人邀请'), inviteList(items, '/api/platform/invitations', refresh));
  };
  pending.append(inviteList(invitations, '/api/platform/invitations', refresh));
  const create = el('div',{class:'panel-stack'}, p('负责人接受邀请后，机构正式建立。邀请有效期为 72 小时。'), form('生成负责人邀请', [
    field('机构名称', 'name', { maxlength: '80', placeholder: '例如 向阳英语' }), field('机构标识', 'slug', { pattern: '[a-z][a-z0-9-]{2,47}', maxlength: '48', placeholder: '例如 xiangyang-english', hint: '唯一的小写英文标识，创建后保持不变。' }),
    ...usernameFields(), field('服务状态', 'status', { choices: [['trial', '试用'], ['active', '启用']] }), field('服务到期时间', 'serviceUntil', { type: 'datetime-local', hint: '可在机构建立后调整。' }),
  ], async (data, node) => {
    const invitation = await api('/api/platform/invitations', { method: 'POST', body: { username: data.username, displayName: data.displayName, tenant: { name: data.name, slug: data.slug, status: data.status, serviceUntil: new Date(data.serviceUntil).toISOString() } } });
    node.reset(); invitationResult(invitation, output); await refresh();
  }), output);
  const orgList = section('已开通机构');
  const tenantRows=[];
  for (const org of organizations) {
    const controls = form('保存服务状态', [el('div', { class: 'field-row' }, field('状态', 'status', { choices: ['trial', 'active', 'suspended', 'closed'].map(value => [value, stateNames[value]]) }), field('到期时间', 'serviceUntil', { type: 'datetime-local', required: undefined, hint: '启用状态可留空，表示长期有效。' }))], async data => {
      if (data.status === 'closed' && !await confirmAction(`关闭「${org.name}」？`,'关闭后不能从此页面恢复，机构将不能开始新的服务使用。','确认关闭',true)) return;
      await api(`/api/platform/tenants/${org.id}`, { method: 'PATCH', body: { status: data.status, serviceUntil: data.serviceUntil ? new Date(data.serviceUntil).toISOString() : null } });
      await render(); notice('机构服务状态已更新。');
    });
    controls.elements.status.value = org.status;
    if (org.serviceUntil) controls.elements.serviceUntil.value = new Date(new Date(org.serviceUntil).getTime() - new Date(org.serviceUntil).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    const card=el('article', { class: 'member tenant-card' }, el('div', { class: 'member-head' }, el('div', {}, el('h3', {}, org.name), p(`服务至 ${dateText(org.serviceUntil)}`)), badge(org.status)), org.status === 'closed' ? p('机构已关闭。') : actionPanel({label:'服务设置',ariaLabel:`管理${org.name}服务`,title:`${org.name} · 服务设置`,autoOpen:new URLSearchParams(location.search).get('tenant')===org.id,description:'调整此机构的服务状态和到期时间。',variant:'modal',content:[p(`机构标识：${org.slug}`),controls]}));
    tenantRows.push({node:card,text:`${org.name} ${org.slug}`,tags:[org.status]});
  }
  if(organizations.length)searchableList(orgList,{label:'查找机构',rows:tenantRows,filters:[['all','全部状态'],...['trial','active','suspended','closed'].map(v=>[v,stateNames[v]])],placeholder:'机构名称或标识'});
  if (!organizations.length) orgList.append(empty('第一家机构，从邀请开始', '点击“开通新机构”，邀请机构负责人加入。'));
  main.append(el('div',{class:'config-toolbar'},p('按机构查看状态，需要时再打开服务设置。','form-note'),actionPanel({label:'开通新机构',title:'开通新机构',description:'填写机构和负责人信息，生成专属邀请。',content:create,variant:'modal',primary:true})),orgList,disclosure(`负责人邀请 · ${invitations.length}`,pending),disclosure('平台工具', p('供应商验证与成人录音测试仅供平台管理员使用。'), el('a', { href: '/admin/lab' }, '打开评测实验室 →')));
}
async function organization(main) {
  if(new URLSearchParams(location.search).get('view')==='issues'){main.append(teachingViews.orgTabs('issues'));return issueViews.view(main);}
  if(['review','published'].includes(new URLSearchParams(location.search).get('view'))){main.append(teachingViews.orgTabs(new URLSearchParams(location.search).get('view')));return publicationViews.view(main);}
  if(new URLSearchParams(location.search).get('view')==='authoring'){main.append(teachingViews.orgTabs('authoring'));return authoringViews.view(main);}
  if(new URLSearchParams(location.search).get('view')==='materials'){main.append(teachingViews.orgTabs('materials'));return materialViews.view(main);}
  if (['classes','students','courses'].includes(new URLSearchParams(location.search).get('view'))) return teachingViews.organization(main);
  const access = current(); if (!access) return location.assign('/workspaces');
  document.title = `${access.tenant.name} · 机构管理`;
  const base = `/api/org/${access.tenant.id}`;
  const [members, invitations] = await Promise.all([api(`${base}/members`), api(`${base}/invitations`)]);
  main.append(heading('机构管理', access.tenant.name, '邀请同事与学生，管理大家在机构中的身份。'));
  main.append(teachingViews.orgTabs('members'));
  main.append(disclosure('第一次组织课堂，从这里开始',el('ol',{class:'setup-list'},
    el('li',{},el('strong',{},'邀请教师与学生'),p('成员接受邀请后，再安排班级。')),
    el('li',{},el('a',{href:'/org?view=classes'},'建立班级并安排师生')),
    el('li',{},el('a',{href:'/org?view=students'},'核对逐位学生的录音授权')),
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
  const output = el('div'); const pending = section('邀请记录');
  const refresh = async revokedId => {
    if (revokedId && output.dataset.invitationId === revokedId) output.replaceChildren(p('这份邀请已撤销。', 'step-note'));
    pending.replaceChildren(el('h2', {}, '邀请记录'), inviteList(await api(`${base}/invitations`), `${base}/invitations`, refresh));
  };
  pending.append(inviteList(invitations, `${base}/invitations`, refresh));
  const create = access.serviceAvailable ? section('邀请成员', form('生成邀请链接', [...usernameFields(), field('加入身份', 'role', { choices: [['teacher', '教师'], ['student', '学生'], ...(owner ? [['org_admin', '教务管理员'], ['org_admin,teacher', '教务管理员 + 教师']] : [])] })], async (data, node) => {
    const invitation = await api(`${base}/invitations`, { method: 'POST', body: { username: data.username, displayName: data.displayName, roles: data.role.split(',') } }); node.reset(); invitationResult(invitation, output); await refresh();
  }), output) : null;
  main.append(el('div', { class: 'split' }, el('div', { class: 'member-list' }, list, pending), create));
}
async function account(main) {
  const query=new URLSearchParams(location.search);
  if(query.get('view')==='help')return renderWorkspaceHelp({el,p,section,heading},main,ctx,query);
  document.title='账号设置 · 开口小伙伴';
  main.classList.add('account-main');
  const guidance=accountGuidance(ctx);
  const access=current();
  const facts=el('dl',{class:'account-facts'},el('dt',{},'登录账号'),el('dd',{},ctx.username));
  facts.append(el('dt',{},'账号身份'),el('dd',{},guidance.roleText));
  if(guidance.showTenant)facts.append(el('dt',{},'当前机构'),el('dd',{},access?.tenant.name??'尚未选择机构'));
  const help=disclosure(guidance.helpTitle,p(guidance.help),guidance.link?el('a',{href:guidance.link.href},guidance.link.label):null);
  main.append(heading('账号设置', '我的账号', guidance.description),
    section('账号信息',facts),
    section('修改密码',p('保存后，其他设备上的登录会退出。当前设备可继续使用。'), form('保存新密码', [
    field('原密码', 'currentPassword', { type: 'password', autocomplete: 'current-password', maxlength: '128' }), field('新密码', 'newPassword', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128', hint: '12—128 位，建议使用不易被猜中的短句。' }), field('再次输入新密码', 'confirmation', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128' }),
  ], async (data, node) => { if (data.newPassword !== data.confirmation) throw new Error('两次输入的新密码不一致。'); await api('/api/account/password', { method: 'POST', body: { currentPassword: data.currentPassword, newPassword: data.newPassword } }); node.reset(); ctx = await api('/api/workspace/context'); notice('密码已更新，其他登录设备已退出。'); })),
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
  if (path === '/station') return teachingViews.station();
  if (path === '/login') return loginView();
  if (path === '/join') return joinView();
  if (path === '/family-join') return familyViews.join(inviteToken);
  const context = await api('/api/workspace/context');
  if(mark!==pageRenderGeneration||path==='/learn'&&document.hidden)return;
  ctx=context;
  const main = shell();
  const loading=p('正在加载，请稍等…','inline-loading');loading.setAttribute('role','status');main.append(loading);main.setAttribute('aria-busy','true');
  try {
    if (path === '/admin') return await admin(main);
    if (path === '/org') return await organization(main);
    if (path === '/account') return await account(main);
    if (path === '/teach') {
      let canAuthor=false;try{canAuthor=(await api(`/api/teach/${current().tenant.id}/materials/access`)).canAuthor;}catch(error){if(error.status!==403)throw error;}
      const contentAccess=await api(`/api/teach/${current().tenant.id}/content/access`);
      main.append(el('nav',{class:'subnav','aria-label':'教学内容'},el('a',{href:'/teach'},'我的班级'),...(canAuthor?[el('a',{href:'/teach?view=materials'},'我的编课材料'),el('a',{href:'/teach?view=authoring'},'课程制作')]:[]),...(contentAccess.canReview||contentAccess.canPublish?[el('a',{href:'/teach?view=review'},'内容审核')]:[]),el('a',{href:'/teach?view=published'},'发布课程'),el('a',{href:'/teach?view=issues'},'课程问题')));
      if(new URLSearchParams(location.search).get('view')==='materials')return await materialViews.view(main);
      if(new URLSearchParams(location.search).get('view')==='authoring')return await authoringViews.view(main);
      if(new URLSearchParams(location.search).get('view')==='issues')return await issueViews.view(main);
      if(['review','published'].includes(new URLSearchParams(location.search).get('view')))return await publicationViews.view(main);
      return await teachingViews.teacher(main);
    }
    if (path === '/learn') return new URLSearchParams(location.search).get('view')==='children'?await familyViews.learner(main):await teachingViews.learner(main);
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
const teachingViews=createTeachingViews({el,p,button,field,form,empty,section,heading,api,current,render,notice,dateText,learningViews,familyViews});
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
