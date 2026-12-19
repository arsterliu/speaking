import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {batchFixture} from './helpers/batch-fixture.mjs';
import {createAuthoringProgress} from '../public/workspace-authoring-progress.js';
import {ViewNode,walkView} from './helpers/view-dom.mjs';

test('制作进度展示真实步骤、等待与历史，断线保留最后状态，不提供虚构百分比',()=>{
 const ui={el:(...a)=>new ViewNode(...a),p:(s,c)=>new ViewNode('p',{class:c},s)};
 const job={status:'running',stage:'generate',understanding:{},progress:{observedAt:'2026-11-03T01:02:00Z',phaseStartedAt:'2026-11-03T01:00:00Z',waitLimitSeconds:600,steps:[{id:'understand',title:'理解材料',state:'complete'},{id:'generate',title:'生成课程',state:'active'},{id:'review',title:'检查与复核',state:'pending'}],events:[{at:'2026-11-03T00:59:00Z',title:'理解材料已完成'}]}};
 const view=createAuthoringProgress(ui,job);assert.match(view.root.textContent,/理解材料已完成/);assert.match(view.root.textContent,/已等待 2 分 0 秒/);assert.doesNotMatch(view.root.textContent,/%/);
 assert.equal(view.root.querySelector('[aria-current=step] strong').textContent,'生成课程');
 view.disconnected();assert.match(view.root.textContent,/最近确认的进度/);assert.match(view.root.textContent,/已等待 2 分 0 秒/);
 view.update({...job,stage:'review',progress:{...job.progress,automaticRevision:true,activityCount:2}});assert.match(view.root.textContent,/根据检查结果完善/);assert.match(view.root.textContent,/已保存 2 个完整情境/);
 assert.equal(walkView(view.root).filter(n=>n.tagName==='FORM').length,0);
 view.update({...job,status:'failed',progress:{activityCount:2}});
 assert.doesNotMatch(view.root.textContent,/正在准备制作|进度自动更新|正在继续检查|进行中/);
 assert.match(view.root.textContent,/已暂停/);
 assert.equal(view.root.querySelector('.authoring-events').hidden,true);
});

test('刷新制作记录只读取真实阶段与调用时刻，自动修正仍显示当前步骤且不泄露模型信息',async t=>{
 const f=await accountFixture(t),h=await batchFixture(f,{pages:1});t.after(()=>h.close());const actor=f.owner.id,tenant=f.alpha.id;
 const s=await h.materials.select(actor,tenant,h.source.id,{requestId:randomUUID(),revision:h.source.revision,pages:[1]});
 const job=await h.authoring.create(actor,tenant,{requestId:randomUUID(),selectionId:s.id});await h.authoring.runNext();
 const callId=randomUUID();await f.database.transaction(async tx=>{await h.models.beginCall(tx,{id:callId,connectionId:h.connection.id,purpose:'generate',jobId:job.id,actor,tenant});await tx.query("UPDATE speaking.authoring_jobs SET status='running',active_call=$2 WHERE id=$1",[job.id,callId]);});
 const count=h.calls.length,current=await h.authoring.get(actor,tenant,job.id),again=await h.authoring.get(actor,tenant,job.id);
 assert.equal(h.calls.length,count);assert.deepEqual(current.progress.steps.map(x=>x.state),['complete','active','pending']);assert.ok(current.progress.phaseStartedAt);assert.equal(current.progress.waitLimitSeconds,600);assert.match(current.progress.events[0].title,/理解材料已完成/);assert.equal(current.progress.phaseStartedAt.toISOString(),again.progress.phaseStartedAt.toISOString());
 assert.doesNotMatch(JSON.stringify(current.progress),/connection_id|credential|fixture|token|base_url/);
 await f.database.query("UPDATE speaking.authoring_jobs SET outputs=jsonb_set(outputs,'{repairReview}','{}'::jsonb) WHERE id=$1",[job.id]);
 assert.equal((await h.authoring.get(actor,tenant,job.id)).progress.automaticRevision,true);
 await assert.rejects(h.authoring.get(f.other.id,f.beta.id,job.id),{code:'AUTHORING_NOT_FOUND'});
});
