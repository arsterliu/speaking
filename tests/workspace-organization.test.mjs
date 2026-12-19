import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {accountFixture} from './helpers/accounts.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {createServiceUsage} from '../server/service-usage.mjs';
import {createWorkspaceApp} from '../server/workspace-http.mjs';
import {balanceText,classSummary,memberLabels} from '../public/workspace-organization.js';

test('待处理只计在读班级，待确认语音用途不等于成员失效',()=>{
  const group={status:'active',studentCount:2,authorizedCount:0,teachers:[{eligible:true}]};
  assert.deepEqual(classSummary(group).issues,[]);
  const mixed={...group,teachers:[{eligible:false},{eligible:true}],unavailableStudentCount:1};
  assert.deepEqual(classSummary(mixed).issues,['2 人身份待核对']);
  assert.equal(classSummary(mixed).teachers.length,1);
  assert.deepEqual(classSummary({...mixed,status:'archived'}).tags,['archived']);
  assert.deepEqual(classSummary({...group,teachers:[],studentCount:0}).tags,['active','attention','vacant','empty']);
});

test('角色变更和入班时使用固定编号区分同名成员',()=>{
  const members=['小林','小青','小林'].map((displayName,i)=>({id:String(i),displayName}));
  assert.deepEqual(members.map(memberLabels(members)),['小林 · 0','小青','小林 · 2']);
});

test('机构服务与练习次数分别提示，不将没有周期写成额度用完',()=>{
  const value=period=>balanceText({serviceAvailable:true},{serviceAvailable:true,period},String);
  assert.match(value(null).title,/没有生效/);
  assert.match(value({practice:0,assessment:1,low:true}).title,/练习次数已用完/);
  assert.match(value({practice:1,assessment:0,low:true}).title,/发音反馈次数已用完/);
  assert.match(value({practice:1,assessment:1,low:true}).title,/不足/);
  assert.equal(value({practice:10,assessment:10,low:false}).warning,false);
  for(const [status,reason] of [['closed','关闭'],['suspended','暂停'],['trial','到期']]){
    assert.match(balanceText({tenant:{status,serviceUntil:'2026-01-01'},serviceAvailable:false}).title,new RegExp(reason));
  }
});

test('班级统计按真实可用身份变化，教师端不返回不可用成员数量',async t=>{
  const f=await accountFixture(t),{teaching,learning}=await seedLearning(f);t.after(()=>learning.close());
  const a=f.alpha.id,o=f.owner.id;
  const list=async()=>(await teaching.listClasses(o,a))[0];
  assert.deepEqual(classSummary(await list()).issues,[]);
  await f.tenants.setMemberStatus(o,a,f.studentMember.id,'suspended');
  const changed=await list();
  assert.equal(changed.studentCount,0);assert.equal(changed.authorizedCount,0);
  assert.equal(changed.unavailableStudentCount,1);
  const teacherView=(await teaching.listClasses(f.teacher.id,a,'teach'))[0];
  assert.equal(Object.hasOwn(teacherView,'unavailableStudentCount'),false);
  await f.tenants.setMemberRoles(o,a,f.teacherMember.id,['org_admin']);
  assert.deepEqual(classSummary(await list()).issues,['待安排教师','待安排学生','2 人身份待核对']);
  await f.tenants.setMemberRoles(o,a,f.teacherMember.id,['teacher']);
  await f.tenants.setMemberStatus(o,a,f.studentMember.id,'active');
  assert.deepEqual(classSummary(await list()).issues,[]);
});

test('机构额度只显示本期教学余量，核对登录、身份、机构选择与停服边界',async t=>{
  const f=await accountFixture(t),{catalog,learning,task,principal}=await seedLearning(f);
  const app=createWorkspaceApp({...f,catalog,learning});
  app.listen(Number(new URL(f.baseURL).port),'127.0.0.1');await once(app,'listening');
  t.after(async()=>{app.closeAllConnections();await new Promise(resolve=>app.close(resolve));await learning.close();});
  const a=f.alpha.id,usage=createServiceUsage(f.database);
  const read=(actor,tenant=a)=>usage.classroomBalance(actor.id,tenant);
  for(const actor of [f.teacher,f.student,f.platform,f.other])await assert.rejects(read(actor),err=>[403,404].includes(err.status));
  await assert.rejects(read(f.owner,f.beta.id),err=>err.status===404);
  const admin=await f.account('coordinator');
  await f.tenants.addMember(f.owner.id,a,{userId:admin.id,displayName:'教务',roles:['org_admin']});
  await learning.start(principal,{taskId:task.id,requestId:randomUUID()});
  const data=await read(admin);
  assert.deepEqual(Object.keys(data).sort(),['period','serviceAvailable']);
  assert.deepEqual(data.period,{endsAt:data.period.endsAt,practice:99,assessment:100,low:false});
  const later=createServiceUsage(f.database,{now:()=>new Date(data.period.endsAt).getTime()});
  assert.equal((await later.classroomBalance(admin.id,a)).period,null);
  const url=`${f.baseURL}/api/org/${a}/classroom-balance`;
  assert.equal((await fetch(url)).status,401);
  const {cookie}=await f.signIn(f.owner);
  const context=await(await fetch(f.baseURL+'/api/workspace/context',{headers:{cookie}})).json();
  const request=tenant=>fetch(url,{headers:{cookie,'X-Tenant-Id':tenant}});
  assert.equal((await request(a)).status,409);
  await fetch(f.baseURL+'/api/workspace/switch',{method:'POST',headers:{cookie,Origin:f.baseURL,'Content-Type':'application/json','X-CSRF-Token':context.csrf},body:JSON.stringify({tenantId:a})});
  assert.equal((await request(f.beta.id)).status,409);
  assert.deepEqual(await(await request(a)).json(),JSON.parse(JSON.stringify(data)));
  await f.database.query('UPDATE speaking.service_periods SET practice_limit=1 WHERE tenant_id=$1',[a]);
  assert.equal((await read(f.owner)).period.low,true);
  await f.database.query('UPDATE speaking.service_periods SET enabled=false WHERE tenant_id=$1',[a]);
  assert.deepEqual(await read(admin),{serviceAvailable:true,period:null});
  await f.tenants.setTenantState(f.platform.id,a,{status:'suspended',serviceUntil:null});
  assert.deepEqual(await read(admin),{serviceAvailable:false,period:null});
});
