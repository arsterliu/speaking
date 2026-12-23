import test from 'node:test';
import assert from 'node:assert/strict';
import { accountGuidance,authoringGuidance,teachingBlock,homeGuidance } from '../public/workspace-guidance.js';
import { pageRecovery } from '../public/workspace-design.js';
import { createPublicationViews } from '../public/workspace-publication.js';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { accountFixture } from './helpers/accounts.mjs';
import { createCoursePublication } from '../server/course-publication.mjs';
import { createWorkspaceHome } from '../server/workspace-home.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';

const access=(roles,serviceAvailable=true)=>({tenant:{id:'alpha'},membership:{roles},serviceAvailable});
const context=(roles=[],extra={})=>({memberships:roles.length?[access(roles)]:[],...extra});

test('账号支持覆盖平台、负责人、教务、教师、学生、家长和混合身份',()=>{
  for(const [ctx,expected,contact] of [
    [context([],{isPlatformAdmin:true}),'平台管理员','部署维护人员'],
    [context(['org_owner']),'机构负责人','平台管理员'],
    [context(['org_admin']),'教务管理员','机构负责人'],
    [context(['teacher']),'教师','机构负责人'],
    [context(['student']),'学生','老师'],
    [context([],{guardianLinks:[{id:'child'}]}),'家长','孩子的老师'],
    [context(['org_owner','teacher']),'机构负责人 · 教师','平台管理员']
  ]){
    const info=accountGuidance(ctx);assert.equal(info.roleText,expected);assert.ok(info.help.includes(contact));
    assert.equal(info.help.includes('学生请联系老师；教师'),false);
  }
  const platform=accountGuidance(context([],{isPlatformAdmin:true}));assert.equal(platform.showTenant,false);assert.equal(platform.link,null);
  const guardian=accountGuidance(context([],{guardianLinks:[{id:'child'}]}));assert.equal(guardian.showTenant,false);assert.equal(guardian.link.href,'/learn?view=children');
  assert.equal(accountGuidance(context(['teacher'])).link.label,'返回我的工作台');
  assert.equal(accountGuidance(context(['student'])).link.label,'返回我的学习');
  assert.equal(accountGuidance(context()).showTenant,false);
});

test('错误恢复按照身份和访问范围指导，不让管理员联系自己',()=>{
  const recovery=(ctx,path='/account')=>pageRecovery({status:403},{context:ctx,path});
  assert.match(recovery(context([],{isPlatformAdmin:true}),'/admin').detail,/部署维护人员/);
  assert.match(recovery(context(['org_owner'])).detail,/平台管理员/);
  assert.match(recovery(context(['org_admin'])).detail,/机构负责人/);
  assert.match(recovery(context(['student'])).detail,/老师/);
  assert.match(recovery(context([],{guardianLinks:[{id:'child'}]})).detail,/孩子的老师/);
  assert.match(recovery(context([],{isPlatformAdmin:true}),'/teach').detail,/不会自动获得机构教学权限/);
  assert.equal(recovery(context(['teacher'])).retry,false);
  assert.match(pageRecovery({status:404},{context:context([],{isPlatformAdmin:true}),path:'/admin'}).detail,/平台管理范围/);
});

test('制作与批次恢复区分平台、机构和教师，兼任负责人不被要求联系自己',()=>{
  assert.match(authoringGuidance('platform').retry,/核对制作调用记录/);
  assert.match(authoringGuidance('platform').publication,/发布权限/);
  assert.match(authoringGuidance('org').retry,/平台管理员/);
  assert.match(authoringGuidance('teach',access(['teacher'])).retry,/机构负责人/);
  assert.match(authoringGuidance('teach',access(['org_owner','teacher'])).retry,/平台管理员/);
  assert.match(authoringGuidance('platform').source,/课件材料/);
  assert.match(authoringGuidance('platform').modelSetup,/模型服务/);
  assert.match(authoringGuidance('org').modelSetup,/平台管理员/);
  assert.match(authoringGuidance('teach',access(['teacher'])).modelSetup,/机构负责人/);
  assert.match(authoringGuidance('teach',access(['org_owner','teacher'])).modelSetup,/平台管理员/);
});

test('布置受阻时按原因及实际管理身份给出可执行下一步',()=>{
  const group={id:'class-1',status:'active'},teacher=access(['teacher']),owner=access(['org_owner','teacher']);
  assert.equal(teachingBlock({access:teacher,group}),null);
  assert.match(teachingBlock({access:access(['org_owner'],false),group}).text,/平台管理员/);
  assert.match(teachingBlock({access:access(['teacher'],false),group}).text,/机构负责人/);
  const archived=teachingBlock({access:owner,group:{...group,status:'archived'}});
  assert.match(archived.text,/班级已归档/);assert.equal(archived.href,'/org?view=classes&class=class-1');
  const noStudents=teachingBlock({access:owner,group,hasStudents:false});assert.match(noStudents.text,/入班安排/);assert.match(noStudents.href,/\/org\?/);
  const noCourse=teachingBlock({access:owner,group,hasCourse:false});assert.equal(noCourse.href,'/org?view=courses');
  assert.equal(teachingBlock({access:teacher,group,hasStudents:false}).href,undefined);
  assert.equal(teachingBlock({access:teacher,group,hasCourse:false}).href,undefined);
});

test('只审核、只发布和普通教师的首页不承诺未授权的制作工作',()=>{
  for(const capabilities of [{},{review:true},{publish:true}]){
    const info=homeGuidance({area:'teach',capabilities});
    assert.doesNotMatch(info.todo,/制作|退回修改/);assert.doesNotMatch(info.recent,/工作稿|制作|批次/);assert.doesNotMatch(info.emptyDetail,/制作|准备课程材料/);
  }
  assert.match(homeGuidance({area:'teach',capabilities:{review:true}}).todo,/课程审核/);
  assert.doesNotMatch(homeGuidance({area:'teach',capabilities:{review:true}}).todo,/课程发布/);
  assert.match(homeGuidance({area:'platform',capabilities:{author:true}}).todo,/制作问题/);
});

test('首页能力使用当前授权，恢复提示与静态模块通过真实 HTTP 可用',async t=>{
  const f=await accountFixture(t),publication=createCoursePublication(f.database),home=createWorkspaceHome(f.database);
  for(const [canReview,canPublish]of [[false,false],[true,false],[false,true]]){
    await publication.setPermissions(f.owner.id,f.alpha.id,{requestId:randomUUID(),membershipId:f.teacherMember.id,canReview,canPublish});
    const view=await home.read(f.teacher.id,{area:'teach',tenantId:f.alpha.id});
    assert.equal(view.capabilities.author,false);assert.equal(view.capabilities.review,canReview);assert.equal(view.capabilities.publish,canPublish);
    const shortcut=view.quickLinks.find(link=>link.href.includes('view=review'));
    if(canReview)assert.doesNotMatch(shortcut.detail,/发布/);else if(canPublish)assert.match(shortcut.detail,/发布/);else assert.equal(shortcut,undefined);
    assert.equal(view.quickLinks.some(link=>link.href.includes('view=authoring')),false);
  }
  await f.tenants.setTenantState(f.platform.id,f.alpha.id,{status:'suspended',serviceUntil:null});
  const paused=await home.read(f.owner.id,{area:'org',tenantId:f.alpha.id});
  assert.match(paused.alerts.find(alert=>alert.title==='机构服务暂不可用').detail,/平台管理员/);
  assert.equal(paused.serviceAvailable,false);
  const server=createWorkspaceApp(f);server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.authoringClosed;await server.materialsClosed;});
  const module=await fetch(`${f.baseURL}/workspace-guidance.js`);assert.equal(module.status,200);assert.match(module.headers.get('content-type'),/javascript/);
  const skin=await fetch(`${f.baseURL}/theme.css`);assert.equal(skin.status,200);assert.match(skin.headers.get('content-type'),/text\/css/);
  const loginPage=await fetch(f.baseURL+'/login');
  const theme=(await loginPage.text()).match(/href="(\/_ui\/[a-f0-9]{20}\/theme\.css)"/);
  assert.ok(theme);
  const versionedSkin=await fetch(f.baseURL+theme[1]);
  assert.equal(versionedSkin.status,200);
  assert.equal(await versionedSkin.text(),await skin.text());
  const studioModule=await fetch(`${f.baseURL}/workspace-authoring-studio.js`);assert.equal(studioModule.status,200);assert.match(studioModule.headers.get('content-type'),/javascript/);assert.match(await studioModule.text(),/export function createAuthoringStudio/);
  const reportModule=await fetch(`${f.baseURL}/workspace-preview-report.js`);assert.equal(reportModule.status,200);assert.match(reportModule.headers.get('content-type'),/javascript/);assert.match(await reportModule.text(),/export function createPreviewReport/);
  for(const path of ['/practice-conversation.js','/preview-notes.js']){const resource=await fetch(f.baseURL+path);assert.equal(resource.status,200);assert.match(resource.headers.get('content-type'),/javascript/);}
  const courseModule=await fetch(`${f.baseURL}/workspace-course-state.js`);assert.equal(courseModule.status,200);assert.match(courseModule.headers.get('content-type'),/javascript/);
  const login=await f.signIn(f.teacher);assert.equal((await fetch(`${f.baseURL}/admin`,{headers:{cookie:login.cookie}})).status,403);
});

// Render the real publication view with only its UI/HTTP boundaries replaced.
// Regression: selecting an institution must not add a teaching action to /admin.
test('正式版布置入口取决于当前工作范围和服务状态，不能借平台的机构选择显示',async()=>{
  const oldLocation=globalThis.location,oldDocument=globalThis.document;
  const el=(tag,attrs={},...children)=>({tag,attrs,children:children.filter(x=>x!=null),append(...nodes){this.children.push(...nodes);}});
  const walk=node=>typeof node==='object'?[node,...node.children.flatMap(walk)]:[];
  try{
    globalThis.document={title:''};
    for(const [path,roles,available,expected] of [
      ['/admin',['student'],true,false],['/admin',['org_owner','teacher'],true,false],
      ['/org',['org_owner'],true,true],['/teach',['teacher'],true,true],['/teach',['teacher'],false,false]
    ]){
      globalThis.location={pathname:path,search:'?view=published&publication=published-1'};
      const root=el('main'),ui={el,p:text=>el('p',{},text),section:(title,...nodes)=>el('section',{},el('h2',{},title),...nodes),heading:(...text)=>el('header',{},...text),dateText:()=>'',current:()=>access(roles,available),
        api:async()=>({id:'published-1',draftId:'draft-1',title:'合成课程',revision:1,state:'active',visibility:'platform_shared',assignable:true,proposal:null,history:[],canManage:false,canCreateRevision:false})};
      await createPublicationViews(ui).view(root);
      const links=walk(root).filter(node=>node.tag==='a'&&node.children.includes('选择班级并布置课时'));
      assert.equal(links.length,expected?1:0,`${path} ${roles} ${available}`);
      if(expected)assert.equal(links[0].attrs.href,path==='/org'?'/org?view=classes':'/teach');
    }
  }finally{if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;}
});
