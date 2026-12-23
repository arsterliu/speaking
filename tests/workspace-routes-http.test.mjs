import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {accountFixture} from './helpers/accounts.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {replaceWorkspaceState} from '../public/workspace-routes.js';

test('深层管理页面刷新、旧入口拒绝、权限和录音策略保留',async t=>{
  const f=await accountFixture(t),server=createWorkspaceApp(f);server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const platform=await f.signIn(f.platform),student=await f.signIn(f.student);
  const get=(path,cookie)=>fetch(f.baseURL+path,{headers:cookie?{cookie}:{},redirect:'manual'});
  const adminContext=await (await get('/api/workspace/context',platform.cookie)).json();
  for(const path of ['/api/platform/courses/versions','/api/platform/authoring-models/00000000-0000-0000-0000-000000000000/validate']){
    const response=await fetch(f.baseURL+path,{method:'POST',headers:{cookie:platform.cookie,origin:f.baseURL,'content-type':'application/json','x-csrf-token':adminContext.csrf},body:'{}'});
    assert.equal(response.status,404,path);
  }
  assert.equal((await get('/api/platform/courses/candidates',platform.cookie)).status,404);

  let r=await get('/admin/authoring/lessons/lesson?step=content',platform.cookie);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/html/);assert.match(r.headers.get('permissions-policy'),/microphone=\(self\)/);assert.match(await r.text(),/src="\/_ui\/[a-f0-9]{20}\/workspace\.js"/);
  for(const path of ['/admin?view=authoring','/admin?view=authoring&course=lesson&step=content','/admin?view=materials','/admin?view=review']){
    r=await get(path,platform.cookie);assert.equal(r.status,404);assert.equal(r.headers.get('location'),null);
  }
  r=await get('/admin/authoring/lessons/lesson',student.cookie);assert.equal(r.status,403);
  r=await get('/admin/authoring/lessons/lesson');assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/login');
  r=await get('/admin/materials',platform.cookie);assert.equal(r.status,200);assert.match(r.headers.get('permissions-policy'),/microphone=\(\)/);
  r=await get('/admin/courses',platform.cookie);assert.equal(r.status,200);assert.match(r.headers.get('permissions-policy'),/microphone=\(self\)/);
  r=await get('/admin/authoring/unknown/x',platform.cookie);assert.equal(r.status,404);
  r=await get('/workspace-routes.js');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/javascript/);
  const previous=Object.getOwnPropertyDescriptor(globalThis,'history');
  t.after(()=>previous?Object.defineProperty(globalThis,'history',previous):delete globalThis.history);
  let address;globalThis.history={replaceState:(_state,_title,href)=>{address=href;}};
  const owner=await f.signIn(f.owner);
  const ctx=await (await get('/api/workspace/context',owner.cookie)).json();
  const switched=await fetch(f.baseURL+'/api/workspace/switch',{method:'POST',headers:{cookie:owner.cookie,origin:f.baseURL,'content-type':'application/json','x-csrf-token':ctx.csrf},body:JSON.stringify({tenantId:f.alpha.id})});
  assert.equal(switched.status,200);
  for(const [input,expected]of [
    ['/org?view=review&status=approved&search=QA','/org/review?status=approved&search=QA'],
    ['/org?view=materials&material=synthetic&page=2','/org/materials?material=synthetic&page=2']
  ]){
    replaceWorkspaceState(null,'',input);assert.equal(address,expected);
    r=await get(address,owner.cookie);assert.equal(r.status,200,'用户操作写入地址后应可刷新打开');
  }
});
