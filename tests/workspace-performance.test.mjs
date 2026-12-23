import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {accountFixture} from './helpers/accounts.mjs';

async function listen(t,options){
  const server=createWorkspaceApp(options);
  server.listen(Number(new URL(options.baseURL).port),'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
}

test('Compose 挂载的 Caddy 配置和两份示例均对 JS、CSS、SVG 启用代理压缩',()=>{
  const config=name=>readFileSync(new URL('../deploy/'+name,import.meta.url),'utf8');
  assert.match(config('compose.yaml'),/\.\/Caddyfile\.test:\/etc\/caddy\/Caddyfile:ro/);
  for(const name of ['Caddyfile.test','Caddyfile.example','Caddyfile.local.example']){
    const rules=config(name).match(/encode\s+zstd\s+gzip\s*\{\s*match\s*\{([^}]+)\}/);
    assert.ok(rules,name);
    assert.deepEqual(rules[1].trim().split(/\s*\r?\n\s*/),[
      'header Content-Type text/javascript*','header Content-Type text/css*','header Content-Type image/svg+xml*'
    ],name);
  }
});

test('登录首屏只加载公共基础模块，Node 直连返回原文，带版本静态资源可复用',async t=>{
  const f=await accountFixture(t);
  await listen(t,f);
  const page=await fetch(f.baseURL+'/login');
  assert.equal(page.headers.get('cache-control'),'no-store');
  const html=await page.text();
  const version=html.match(/data-build="([a-f0-9]{20})"/)[1];
  const prefix='/_ui/'+version;
  assert.match(html,/data-configured="true"/);
  assert.doesNotMatch(html,/learning-ui|practice-entry|workspace-operations|正在打开你的工作台/);
  const assets=[...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:js|css))"/g)].map(m=>m[1]);
  assert.equal(assets.length,6);
  for(const path of assets){
    assert.ok(path.startsWith(prefix+'/'));
    const resource=await fetch(f.baseURL+path,{headers:{'Accept-Encoding':'zstd, gzip'}});
    assert.equal(resource.status,200);
    assert.match(resource.headers.get('cache-control'),/immutable/);
    assert.equal(resource.headers.get('content-encoding'),null);
    assert.doesNotMatch(resource.headers.get('vary')??'',/accept-encoding/i);
    const code=await resource.text();
    assert.equal(Number(resource.headers.get('content-length')),Buffer.byteLength(code));
    if(path.endsWith('.js')){
      for(const [,dep] of code.matchAll(/(?:from|import)\s*['"](\.[^'"]+\.js)['"]/g)){
        assert.ok(assets.includes(new URL(dep,f.baseURL+path).pathname),dep);
      }
    }
  }
  for(const path of ['/_ui/previous/workspace.js',prefix+'/workspace.html',prefix+'/api/workspace/context',prefix+'/.env.local']){
    const response=await fetch(f.baseURL+path);
    assert.equal(response.status,404);
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  const legacy=await fetch(f.baseURL+'/workspace.js');
  assert.equal(legacy.headers.get('cache-control'),'no-store');
});

test('局部导航同样验证会话、平台权限与当前机构，版本不匹配回到完整文档',async t=>{
  const f=await accountFixture(t);
  await listen(t,f);
  const version=(await (await fetch(f.baseURL+'/login')).text()).match(/data-build="([^"]+)"/)[1];
  const platform=await f.signIn(f.platform),student=await f.signIn(f.student);
  const visit=(path,login,build=version)=>fetch(f.baseURL+path,{
    headers:{'X-Workspace-View':build,...(login?{cookie:login.cookie}:{})},redirect:'manual'
  });
  const denied=await visit('/admin');
  assert.equal(denied.status,303);
  assert.equal(denied.headers.get('location'),'/login');
  assert.equal((await visit('/admin/usage',student)).status,403);
  const noTenant=await visit('/teach',student);
  assert.equal(noTenant.headers.get('location'),'/workspaces');
  const before=await visit('/account',student);
  const ctx=await before.json();
  const switchTenant=await fetch(f.baseURL+'/api/workspace/switch',{method:'POST',
    headers:{origin:f.baseURL,cookie:student.cookie,'content-type':'application/json','x-csrf-token':ctx.csrf},
    body:JSON.stringify({tenantId:f.alpha.id})});
  assert.equal(switchTenant.status,200);
  assert.equal((await visit('/teach',student)).status,403);
  assert.equal((await (await visit('/learn?view=history',student)).json()).selectedTenantId,f.alpha.id);
  const ok=await visit('/admin/usage',platform);
  assert.equal(ok.headers.get('cache-control'),'no-store');
  assert.equal((await ok.json()).isPlatformAdmin,true);
  const changed=await visit('/admin/usage',platform,'old');
  assert.match(changed.headers.get('content-type'),/text\/html/);
  assert.equal(changed.headers.get('cache-control'),'no-store');
  const logout=await fetch(f.baseURL+'/api/account/logout',{method:'POST',headers:{
    origin:f.baseURL,cookie:student.cookie,'x-csrf-token':ctx.csrf,'content-type':'application/json'},body:'{}'});
  assert.equal(logout.status,200);
  assert.equal((await visit('/learn',student)).headers.get('location'),'/login');
});
