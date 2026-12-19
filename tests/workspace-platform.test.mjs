import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createServiceUsage,beginUsage} from '../server/service-usage.mjs';
import {createWorkspaceHome} from '../server/workspace-home.mjs';
import {createFixtureModels} from './helpers/model-certification.mjs';
import {tenantState,tenantName,localMinute} from '../public/workspace-platform.js';
import {formatCny,periodInfo} from '../public/workspace-usage.js';

test('平台区分机构期限和练习周期，处理七天边界和同名机构',()=>{
  const now=Date.parse('2026-12-12T00:00Z');
  const row={id:'1',slug:'a',name:'口语课',status:'trial',serviceUntil:'2026-12-19T00:00Z',hasCurrentPeriod:true};
  assert.equal(tenantState(row,now).due,true);
  assert.equal(tenantState(row,now-1).due,false);
  assert.equal(tenantState({...row,status:'suspended'},now).attention,false);
  assert.equal(tenantState({...row,status:'closed'},now).label,'已关闭');
  assert.equal(tenantState({...row,serviceUntil:new Date(now).toISOString()},now).label,'已到期');
  assert.equal(tenantState({...row,status:'active',serviceUntil:null,hasCurrentPeriod:false},now).missing,true);
  assert.equal(tenantName(row,[row]),'口语课');
  assert.equal(tenantName(row,[row,{...row,id:'2',slug:'b'}]),'口语课 · a');
  assert.equal(Date.parse(localMinute(row.serviceUntil)),Date.parse(row.serviceUntil));
});

test('额度按生效周期显示，剩余 10% 预警，保留金额精度',()=>{
  const period={enabled:true,startsAt:'2026-01-01T00:00Z',endsAt:'2026-02-01T00:00Z',
    practiceLimit:100,practicesUsed:90,assessmentLimit:0,assessmentsUsed:0,callLimit:100,callsUsed:89};
  const now=Date.parse(period.startsAt);
  assert.deepEqual(periodInfo(period,now).quotas.map(q=>[q.left,q.low]),[[10,true],[0,true],[11,false]]);
  assert.equal(periodInfo(period,now-1).label,'未开始');
  assert.equal(periodInfo(period,Date.parse(period.endsAt)).label,'已结束');
  assert.equal(periodInfo({...period,enabled:false},now).current,false);
  assert.deepEqual([null,'0.00000000','0.00000001',1e-8,'1.20000000','9999999999.12345678'].map(formatCny),
    ['待核对','¥0.00','¥0.00000001','¥0.00000001','¥1.20','¥9999999999.12345678']);
});

test('历史账单按时间和编号稳定翻页，筛选先于分页，机构隔离，核对后提醒消失',async t=>{
  const f=await accountFixture(t),a=f.alpha.id,actor=f.platform.id;
  const now=Date.now(),usage=createServiceUsage(f.database,{now:()=>now}),home=createWorkspaceHome(f.database,{now:()=>now});
  const {task,learning,principal}=await seedLearning(f,{now:()=>now});t.after(()=>learning.close());
  const session=await learning.start(principal,{taskId:task.id,requestId:randomUUID()});
  const row={tenantId:a,sessionId:session.id,provider:'fixture',stage:'tts',model:'sample',now};
  const {older,alert}=await f.database.transaction(async tx=>{
    const older=await beginUsage(tx,{...row,now:now-5000});
    const alert=await beginUsage(tx,{...row,now:now-1000});
    for(let i=0;i<103;i++)await beginUsage(tx,row);
    await tx.query("UPDATE speaking.provider_usage SET status='responded' WHERE tenant_id=$1 AND id<>$2",[a,alert]);
    return {older,alert};
  });
  const read=options=>usage.read(actor,a,options);
  const page=await read();
  assert.equal(page.totals.calls,105);assert.equal(page.rows.length,100);
  assert.equal(page.rows.some(r=>r.id===alert),false);
  const next=await read({before:page.nextBefore});
  assert.equal(next.nextBefore,null);assert.equal(next.rows.at(-1).id,older);
  assert.equal(new Set([...page.rows,...next.rows].map(r=>r.id)).size,105);
  const only=await read({scope:'unknown'});
  assert.deepEqual(only.rows.map(r=>r.id),[alert]);
  assert.equal((await read({scope:'unknown',before:alert})).rows.length,0);
  const reminder=async()=>(await home.read(actor)).alerts.find(item=>item.title==='调用结果待核对');
  assert.equal((await reminder()).items[0].href,`/admin?view=usage&tenant=${a}&scope=unknown#billing`);
  await usage.reconcile(actor,a,alert,{actualCny:1e-8,billReference:'TEST-ALERT'});
  assert.equal((await read({scope:'reconciled'})).rows[0].id,alert);
  assert.equal((await read({scope:'pending'})).totals.unreconciled,104);
  assert.equal((await read({scope:'unknown'})).rows.length,0);
  assert.equal(await reminder(),undefined);
  await assert.rejects(read({scope:'bad'}),{code:'INVALID_USAGE_SCOPE'});
  await assert.rejects(read({before:'bad'}),{code:'INVALID_ID'});
  assert.deepEqual((await usage.read(actor,f.beta.id,{before:page.nextBefore})).rows,[]);
  await assert.rejects(usage.read(f.owner.id,a,{scope:'pending'}),{code:'PLATFORM_REQUIRED'});
  assert.equal((await f.tenants.listTenants(actor)).find(t=>t.id===a).hasCurrentPeriod,true);
  await f.database.query('UPDATE speaking.service_periods SET enabled=false WHERE tenant_id=$1',[a]);
  assert.equal((await f.tenants.listTenants(actor)).find(t=>t.id===a).hasCurrentPeriod,false);
});

test('图片服务不抵扣三个文字环节，启用最后一个环节后平台提醒消失',async t=>{
  const f=await accountFixture(t),actor=f.platform.id;
  const models=createFixtureModels(f.database,{env:{},invoke:async()=>({data:{},tokens:{input:1,output:1}})});
  t.after(()=>models.close());
  const text=await models.save(actor,{name:'合成文字',protocol:'codex',capability:'text',model:'default',vision:false});
  const image=await models.save(actor,{name:'合成图片',protocol:'codex',capability:'image',model:'image_gen',vision:false});
  await f.database.query("INSERT INTO speaking.authoring_bindings(purpose,connection_id,activated_by) VALUES('image',$1,$2)",[image.id,actor]);
  const home=createWorkspaceHome(f.database);
  const missing=async()=>(await home.read(actor)).alerts.find(alert=>alert.title==='课程制作模型尚未设置完整');
  for(const use of ['understand','generate','review']){
    await models.certifyFixture(actor,text.id,use,{requestId:randomUUID(),confirmed:true},{input:{}},()=>{});
    if(use==='review')assert.match((await missing()).detail,/1 个/);
    await models.activate(actor,text.id,use);
  }
  assert.equal(await missing(),undefined);
});
