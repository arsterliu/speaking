import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {createCourseAuthoring} from '../server/course-authoring.mjs';
import {loadConfig} from '../server/providers.mjs';

test('学生体验仿真：真实运行协议、覆盖门槛、隔离、恢复与中断（合成供应商）',async t=>{
  const f=await accountFixture(t);let calls=0,hold;
  const options=previewRuntimeOptions({pronunciation:true,onCall:()=>calls++,beforeCall:async(body,signal)=>{if(hold)await hold(body,signal);}});
  const h=await publicationFixture(f,{previewOptions:options});t.after(()=>h.close());
  const course=await h.make(),a=h.authoring,actor=course.actor.id,tenant=course.tenant,id=course.draft.id;
  const start=()=>({revision:1,activityId:'first',confirmed:true,requestId:randomUUID()});
  const read=p=>a.preview(actor,tenant,id,{previewId:p.id});
  const turn=(p,body)=>a.preview(actor,tenant,id,{revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId:randomUUID(),action:'submit',...body});
  let p;
  await t.test('准备检查不调用服务，重复开始不收费两次，角色和媒体使用共享契约',async()=>{
    const n=calls;assert.equal((await a.previewStatus(actor,tenant,id)).ready,true);assert.equal(calls,n);
    const input=start();p=await a.preview(actor,tenant,id,input);const used=calls;
    assert.ok(p.practiceView.response.audioUrl);assert.ok(p.practiceView.response.dialogue);
    assert.equal((await a.preview(actor,tenant,id,input)).id,p.id);assert.equal(calls,used);
    const mediaId=p.practiceView.response.audioUrl.split('/').at(-1);
    assert.ok((await a.previewMedia(actor,tenant,id,p.id,mediaId)).bytes.length);
    await assert.rejects(a.previewMedia(f.owner.id,tenant,id,p.id,mediaId),{code:'AUTHORING_NOT_FOUND'});
  });
  await t.test('真实协议接受规则外表达；纯文字完成仍不能提交审核',async()=>{
    for(const text of ['The robot is sketching.','Where are you?','What are you doing?'])p=await turn(p,{text});
    assert.equal(p.status,'completed');assert.equal(p.verification.interaction,true);assert.equal(p.verification.speechInput,false);assert.equal(p.verification.complete,false);
    await assert.rejects(h.publication.submit(actor,tenant,id,h.submission(1)),{code:'CONTENT_PREVIEW_REQUIRED'});
  });
  await t.test('录音、语义识别、伙伴语音、发音反馈完成后可提交，独立记录用量',async()=>{
    p=await a.preview(actor,tenant,id,start());
    hold=async()=>{throw new Error('synthetic service interruption');};p=await turn(p,{text:'The robot is drawing.'});hold=null;
    assert.equal(p.verification.complete,false);assert.equal(p.practiceView.outcome.achieved,0);
    p=await turn(p,{audio:syntheticAudio});
    for(const text of ['Where are you?','What are you doing?'])p=await turn(p,{text});
    await a.previewDrain();p=await read(p);
    assert.equal(p.verification.complete,true);assert.equal(p.practiceView.feedback[0].status,'succeeded');
    const stages=(await h.db.query('SELECT stage FROM speaking.authoring_preview_usage WHERE preview_id=$1',[p.id])).rows.map(r=>r.stage);
    for(const stage of ['asr','tts','understand','check','pronunciation'])assert.ok(stages.includes(stage),stage);
    assert.equal((await h.db.query('SELECT count(*)::int n FROM speaking.learning_sessions')).rows[0].n,0);
    assert.equal((await a.getDraft(actor,tenant,id)).previewProgress[0].completed,true);
    const stopped=await a.preview(actor,tenant,id,{previewId:p.id,action:'stop'});assert.equal(stopped.status,'completed');
  });
  await t.test('旧版文字记录保留但不能代替仿真验证',async()=>{
    await h.db.query("UPDATE speaking.authoring_previews SET runtime_version='limited-text-v1',public_view=NULL WHERE draft_id=$1",[id]);
    assert.equal((await read(p)).legacy,true);assert.equal((await a.getDraft(actor,tenant,id)).previewProgress[0].completed,false);
    await assert.rejects(h.publication.submit(actor,tenant,id,h.submission(1)),{code:'CONTENT_PREVIEW_REQUIRED'});
  });
  await t.test('没有语音服务时不启用规则模拟或产生调用',async()=>{
    const service=createCourseAuthoring(h.db,{materials:h.materials,models:h.models,publication:h.publication,autoRun:false,previewOptions:{config:loadConfig({}),assessmentConfig:()=>({})}});
    try{const n=calls;assert.equal((await service.previewStatus(actor,tenant,id)).ready,false);await assert.rejects(service.preview(actor,tenant,id,start()),{code:'PREVIEW_SERVICE_UNAVAILABLE'});assert.equal(calls,n);}finally{await service.close();}
  });
  await t.test('中断的调用不自动重发，终止后不能继续或取媒体',async()=>{
    p=await a.preview(actor,tenant,id,start());let entered,release;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
    hold=async()=>{entered();await wait;};
    const input={revision:1,activityId:'first',previewId:p.id,turnRevision:p.turnRevision,requestId:randomUUID(),action:'submit',text:'The robot is drawing.'};
    const work=a.preview(actor,tenant,id,input);const rejected=assert.rejects(work,{code:'PREVIEW_INTERRUPTED'});await ready;
    await a.preview(actor,tenant,id,{previewId:p.id,action:'stop'});release();await rejected;hold=null;
    const n=calls;await assert.rejects(a.preview(actor,tenant,id,input),{code:'REQUEST_UNCERTAIN'});assert.equal(calls,n);
    await assert.rejects(a.preview(actor,tenant,id,{previewId:p.id,action:'access'}),{code:'SESSION_ENDED'});
  });
  await t.test('修订改变时中断旧仿真，历史记录可回看但不再可操作',async()=>{
    p=await a.preview(actor,tenant,id,start());
    await h.db.query('INSERT INTO speaking.authoring_revisions(draft_id,revision,job_id,proposal,review) SELECT draft_id,2,job_id,proposal,review FROM speaking.authoring_revisions WHERE draft_id=$1 AND revision=1',[id]);
    await h.db.query('UPDATE speaking.authoring_drafts SET revision=2 WHERE id=$1',[id]);
    assert.equal((await read(p)).status,'stopped');
    await assert.rejects(turn(p,{text:'The robot is drawing.'}),{code:'AUTHORING_CHANGED'});
  });
});
