import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { accountFixture } from './helpers/accounts.mjs';
import { seedLearning } from './helpers/learning.mjs';
import { beginUsage } from '../server/service-usage.mjs';
import { createWorkspaceApp } from '../server/workspace-http.mjs';
import { createPlatformOperations } from '../server/platform-operations.mjs';
import { saveProbe, probeStatus, backupStatus } from '../server/operations-evidence.mjs';
import { backupView,probeView } from '../public/workspace-operations.js';
import { workspaceRoute,canonicalWorkspaceHref } from '../public/workspace-routes.js';
import { adminDestination } from '../public/workspace-design.js';

test('平台运维入口、管理员与跨角色 HTTP 边界和语音记录聚合',async t=>{
  assert.equal(workspaceRoute('/org/operations'),null);
  assert.equal(adminDestination(workspaceRoute('/admin/operations').query),'/admin?view=operations');
  assert.equal(canonicalWorkspaceHref('/admin?view=operations'),'/admin/operations');
  const f=await accountFixture(t), now=Date.now();
  const {task,learning,principal}=await seedLearning(f,{now:()=>now});
  const session=await learning.start(principal,{taskId:task.id,requestId:randomUUID()});
  const params={sessionId:session.id,tenantId:f.alpha.id,provider:'private-provider',stage:'tts',model:'private-model',now};
  await f.database.transaction(async tx=>{
    const active=await beginUsage(tx,params);
    const complete=await beginUsage(tx,params);
    const pending=await beginUsage(tx,params);
    const old=await beginUsage(tx,params);
    for(const reason of ['timeout','unauthorized']){
      const id=await beginUsage(tx,{...params,stage:'pronunciation'});
      await tx.query("UPDATE speaking.provider_usage SET metrics=$2 WHERE id=$1",[id,JSON.stringify({assessmentDiagnostic:{reason,outcome:'unknown'}})]);
    }
    await tx.query("UPDATE speaking.provider_usage SET created_at=$2 WHERE id=$1",[pending,new Date(now-121000)]);
    await tx.query("UPDATE speaking.provider_usage SET created_at=$2 WHERE id=$1",[old,new Date(now-86401000)]);
    await tx.query("UPDATE speaking.provider_usage SET status='responded',metrics=$2 WHERE id=$1",[complete,JSON.stringify({latencyMs:53,token:'secret-mark'})]);
    assert.ok(active);
  });
  const ops=createPlatformOperations(f.database,{now:()=>now,env:{SPEAKING_CLASSROOM_ENABLED:'true'}});
  ops.record('course');ops.record('course');ops.record('secret-mark');
  const server=createWorkspaceApp({...f,learning,operations:ops});
  server.listen(Number(new URL(f.baseURL).port),'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await learning.close();});
  const get=async(user,path='/api/platform/operations')=>fetch(f.baseURL+path,{headers:user?(await f.signIn(user)).headers:{},redirect:'manual'});
  assert.equal((await get(null)).status,401);
  for(const who of [f.owner,f.teacher,f.student])assert.equal((await get(who)).status,403);
  assert.equal((await get(f.owner,'/admin/operations')).status,403);
  assert.equal((await get(f.platform,'/admin/operations')).status,200);
  const response=await get(f.platform);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const data=await response.json();
  assert.ok(data.db && data.host.rss>0 && data.storage);
  const row=data.speech.find(s=>s.stage==='tts');
  assert.deepEqual([row.calls,row.responded,row.recent,row.unresolved,row.ms],[3,1,1,1,53]);
  assert.equal(data.events.find(e=>e.code==='course').count,2);
  const diagnostic=data.events.find(e=>e.code==='pronunciation');
  assert.deepEqual([diagnostic.count,diagnostic.timeout,diagnostic.denied],[2,1,1]);
  for(const key of [session.id,f.alpha.id,'secret-mark','private-model','private-provider',f.secret])
    assert.ok(!JSON.stringify(data).includes(key));
});

test('旧探测不能冒充新桶，备份文件仅输出白名单字段，超时与失败分开呈现',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ops-evidence-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const env={SPEAKING_ASSETS_COS_BUCKET:'private-123'};
  await saveProbe(dir,env,'ASSETS',{上传:1,回读:2,删除:3,删除确认:4});
  const probe=await probeStatus(dir,env,'ASSETS');
  assert.equal(probe.ms,10);
  assert.equal(probeView({type:'COS',probe})[0],'上次通过');
  assert.equal(await probeStatus(dir,{...env,SPEAKING_ASSETS_COS_BUCKET:'new-123'},'ASSETS'),null);
  await saveProbe(dir,env,'ASSETS',null);
  assert.equal((await probeStatus(dir,env,'ASSETS')).ok,false);
  const path=join(dir,'daily.json'),now=Date.now();
  assert.equal(backupView(await backupStatus(path,now))[0],'暂无记录');
  for(const [state,label] of [['running','超过 2 小时'],['ok','超过 36 小时'],['failed','备份失败']]){
    await writeFile(path,JSON.stringify({state,updated:new Date(now-37*3600000),hash:'private',stage:'private'}));
    const view=await backupStatus(path,now);
    assert.equal(backupView(view)[0],label);
    assert.ok(!JSON.stringify(view).includes('private'));
  }
  await writeFile(path,'{}');
  await assert.rejects(backupStatus(path,now));
});

test('运维采样并发合并，错误分区降级，异常列表有界',async()=>{
  let n=0,now=Date.now();
  const ops=createPlatformOperations({async query(){throw Error('secret');}},{now:()=>now,env:{},sample:async()=>({rss:++n})});
  for(let i=0;i<100;i++)ops.record(i%2?'media':'request');
  const [a,b]=await Promise.all([ops.read(),ops.read()]);
  assert.equal(a,b);assert.equal(n,1);
  assert.equal(a.events.length,12);
  assert.ok(!JSON.stringify(a).includes('secret'));
  assert.equal(a.speech,null);assert.equal(a.db,null);
  assert.equal(a.host.rss,1);
  now+=6000;
  assert.equal((await ops.read()).host.rss,2);
});
