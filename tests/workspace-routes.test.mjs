import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceRoute,canonicalWorkspaceHref,workspaceLocation} from '../public/workspace-routes.js';

const pairs=[
  ['/admin?view=authoring','/admin/authoring'],
  ['/admin?view=authoring&curriculum=c','/admin/authoring/curricula/c'],
  ['/admin?view=authoring&curriculum=c&section=production','/admin/authoring/curricula/c/production'],
  ['/admin?view=authoring&course=l&step=content&activity=a','/admin/authoring/lessons/l?step=content&activity=a'],
  ['/org?view=authoring&draft=d&details=checks','/org/authoring/drafts/d/checks'],
  ['/teach?view=authoring&job=j&batch=b','/teach/authoring/jobs/j?batch=b'],
  ['/admin?view=authoring&batchPlan=p','/admin/authoring/plans/p'],
  ['/admin?view=authoring&batch=b','/admin/authoring/batches/b'],
  ['/admin?view=authoring&batchStart=m','/admin/authoring/new/m'],
  ['/admin?view=authoring&course=l&help=1','/admin/authoring/lessons/l/help'],
  ['/admin?view=materials&material=m','/admin/materials?material=m'],
  ['/org?view=review','/org/review'],
  ['/admin?view=authoring&curriculum=c&lessonStatus=todo#lesson-l','/admin/authoring/curricula/c?lessonStatus=todo#lesson-l']
];
test('新旧页面路由往返一致并保留步骤、筛选、活动及锚点',()=>{
  for(const [old,next]of pairs){assert.equal(canonicalWorkspaceHref(old),next);assert.equal(canonicalWorkspaceHref(next),next);const parsed=workspaceRoute(next);assert.equal(parsed.area,new URL(old,'http://local').pathname);const original=new URL(old,'http://local');for(const [key,value]of original.searchParams)assert.equal(parsed.query.get(key),value,`${key} in ${next}`);assert.equal(parsed.hash,original.hash);}
});
test('路径标识优先于冲突参数，未知地址与 API 不被吞进管理页面',()=>{
  const r=workspaceRoute('/admin/authoring/lessons/right?view=materials&course=wrong&draft=wrong');assert.equal(r.query.get('view'),'authoring');assert.equal(r.query.get('course'),'right');assert.equal(r.query.has('draft'),false);
  for(const path of ['/admin/lab','/api/platform/authoring','/admin/authoring/unknown/x','/admin/authoring/lessons/x/unknown','/admin/authoring/lessons/%2Fbad','/admin/materials/extra'])assert.equal(workspaceRoute(path),null,path);
  for(const href of ['https://example.com','//example.com','/login','/learn?session=s','#main'])assert.equal(canonicalWorkspaceHref(href),href);
});
test('深层页面沿用正确管理身份和查询，前端适配器不改变真实浏览器地址',t=>{
  const before=Object.getOwnPropertyDescriptor(globalThis,'location');t.after(()=>before?Object.defineProperty(globalThis,'location',before):delete globalThis.location);
  globalThis.location={pathname:'/admin/authoring/lessons/l/checks',search:'?step=content&activity=a',hash:''};
  assert.equal(workspaceLocation.pathname,'/admin');assert.equal(new URLSearchParams(workspaceLocation.search).get('course'),'l');assert.equal(new URLSearchParams(workspaceLocation.search).get('details'),'checks');assert.equal(location.pathname,'/admin/authoring/lessons/l/checks');
  const destinations=[];location.assign=href=>destinations.push(href);location.replace=href=>destinations.push(href);
  workspaceLocation.assign('/admin?view=authoring&job=next');workspaceLocation.replace('/org?view=classes&class=c');
  assert.deepEqual(destinations,['/admin/authoring/jobs/next','/org/classes?class=c']);
});
