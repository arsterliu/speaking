import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {accountFixture} from './helpers/accounts.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';
import {previewRuntimeOptions} from './helpers/preview-runtime.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';

const turns = proposal => proposal.activities[0].package.turns;
const target = proposal => turns(proposal).find(t=>t.id==='arrival-2').goal;
const {points,alternatives}=arrivalPractice();
const practice={points,alternatives};

test('新制情境课默认逐目标处理，生成和复核共用一份清单，课稿只保存教学字段',async t=>{
  const f=await accountFixture(t),h=await publicationFixture(f,{scene:true});
  t.after(()=>h.close());
  const original=h.models.execute,stages=[];
  h.models.execute=async(...args)=>{
    const [,stage,input]=args;
    stages.push(stage);
    assert.equal(input.requirements.practiceMode,'auto');
    const response=await original(...args);
    if(stage==='generate'){
      target(response.data).practice=structuredClone(practice);
      response.data.practicePlan=response.data.practicePlan.filter(item=>item.turnId!=='arrival-2');
    }else if(stage==='review'){
      assert.deepEqual(target(input.proposal).practice,practice);
      assert.equal(input.practicePlan.length,turns(input.proposal).length-1);
      assert.ok(!Object.hasOwn(input.proposal,'practicePlan'));
    }
    return response;
  };
  const {draft}=await h.make();
  assert.deepEqual(stages,['understand','generate','review']);
  assert.equal(draft.practiceSummary.configured,1);
  assert.equal(draft.practiceSummary.skipped.length,turns(draft.proposal).length-1);
  assert.ok(!Object.hasOwn(draft.proposal,'practicePlan'));
  assert.deepEqual(target(draft.proposal).practice,practice);
});

async function setup(t,{omitFirst=false}={}) {
  const f=await accountFixture(t), calls=[];
  let spoken;
  const h=await publicationFixture(f,{
    scene:true,
    previewOptions:previewRuntimeOptions({asrText:()=>spoken,
      goalExamples:Object.fromEntries(visitingScene().turns.map(turn=>[turn.id,turn.text]))}),
    revise(data,input) {
      if(input.requirements.practiceMode!=='fill') return data;
      calls.push(input);
      const practicePlan=input.practiceTargets.map(({activityId,turnId})=>({
        activityId,turnId,...(turnId==='arrival-2'?{practice}:{skipReason:'context'})
      }));
      if(omitFirst && calls.length===1) practicePlan.pop();
      return {practicePlan};
    }
  });
  t.after(()=>h.close());
  const course=await h.make(), {authoring:a,publication:p}=h;
  const {draft:d,tenant}=course, actor=course.actor.id;
  const request={requestId:randomUUID(),selectionId:d.selectionId,draftId:d.id,revision:d.revision,practiceMode:'fill'};
  const draft=()=>a.getDraft(actor,tenant,d.id);
  const create=(fields={})=>a.create(actor,tenant,{...request,...fields});
  const previewAll=async()=>{
    for(const role of d.proposal.activities[0].package.roles.filter(r=>r.playable)) {
      spoken=turns(d.proposal).find(turn=>turn.speakerRoleId===role.id).text;
      await h.preview(course,'first',role.id);
    }
  };
  return {f,h,a,p,d,actor,tenant,request,calls,draft,create,previewAll};
}

test('一键完善在原稿上逐项目标校验，自动修正漏项，采用后普通修订不会继承补齐模式',async t=>{
  const {a,d,actor,tenant,request,calls,draft,create}=await setup(t,{omitFirst:true});
  const job=await create();
  assert.equal(job.operation,'revise');
  assert.equal((await create()).id,job.id);
  await assert.rejects(create({requestId:randomUUID()}),{code:'AUTHORING_CHANGED'});
  await assert.rejects(create({requestId:randomUUID(),feedback:'顺便改动课程目标'}),{code:'AUTHORING_INVALID'});
  assert.equal((await draft()).revisionTask.id,job.id);
  await a.runNext();
  const incomplete=await a.get(actor,tenant,job.id);
  assert.equal(incomplete.status,'queued');
  assert.equal(incomplete.stage,'generate');
  assert.equal(incomplete.candidate,null);
  await assert.rejects(a.adopt(actor,tenant,job.id,{revision:1}),{code:'AUTHORING_CHANGED'});
  await a.runNext();
  await a.runNext();
  const ready=await a.get(actor,tenant,job.id);
  assert.equal(ready.status,'reviewable');
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].practiceTargets.map(row=>row.turnId).sort(),turns(d.proposal).map(turn=>turn.id).sort());
  assert.ok(calls[1].structureRepair);
  const expected=structuredClone(d.proposal);
  target(expected).practice=practice;
  assert.deepEqual(ready.candidate,expected);
  assert.deepEqual((await draft()).proposal,d.proposal);
  assert.equal(ready.practiceSummary.added,1);
  assert.equal(ready.practiceSummary.skipped.length,turns(d.proposal).length-1);
  await a.adopt(actor,tenant,job.id,{revision:1});
  await a.adopt(actor,tenant,job.id,{revision:1});
  const updated=await draft();
  assert.equal(updated.revision,2);
  assert.equal(updated.approval,'unreviewed');
  assert.equal(updated.practiceSummary.configured,1);
  assert.deepEqual(updated.proposal,expected);
  await assert.rejects(create({requestId:randomUUID()}),{code:'AUTHORING_CHANGED'});
  const again=await create({requestId:randomUUID(),revision:2});
  await a.runNext();
  await a.runNext();
  const noop=await a.get(actor,tenant,again.id);
  assert.equal(noop.status,'reviewable');
  assert.ok(calls[2].practiceTargets.every(t=>t.turnId!=='arrival-2'));
  assert.deepEqual(noop.candidate,expected);
  assert.equal(noop.practiceSummary.added,0);
  await assert.rejects(a.adopt(actor,tenant,again.id,{revision:2}),{code:'AUTHORING_CHANGED'});
  await a.cancel(actor,tenant,again.id);
  const {practiceMode,...regular}=request;
  const normal=await a.create(actor,tenant,{...regular,requestId:randomUUID(),revision:2,feedback:'修改标题'});
  assert.notEqual(normal.requirements.practiceMode,practiceMode);
  await a.runNext();
  await a.runNext();
  const revision=await a.get(actor,tenant,normal.id);
  assert.equal(revision.status,'reviewable');
  assert.equal(revision.candidate.activities[0].title,'修订后的教室对话');
  assert.deepEqual(target(revision.candidate).practice,practice);
  assert.equal(calls.length,3);
});

test('已发布情境课可以单独补充要点，原快照持续生效，待审核稿不能绕过审核锁',async t=>{
  const {f,h,a,p,d,actor,tenant,draft,create,previewAll}=await setup(t);
  await previewAll();
  const submitted=await p.submit(actor,tenant,d.id,h.submission(1));
  await assert.rejects(create({requestId:randomUUID()}),{code:'COURSE_UNDER_REVIEW'});
  await p.decide(f.owner.id,tenant,d.id,{requestId:randomUUID(),revision:1,reviewId:submitted.reviewId,
    decision:'approve',note:'已核对各角色的情境与表达。',confirmed:true});
  const release=await p.publish(f.owner.id,tenant,d.id,h.publishInput(1,submitted.reviewId,tenant));
  const published=async()=>(await h.db.query(`SELECT p.snapshot,s.state FROM speaking.course_publications p
    JOIN speaking.course_publication_state s ON s.publication_id=p.id WHERE p.id=$1`,[release.publicationId])).rows[0];
  const before=await published();
  assert.equal(before.state,'active');
  assert.equal(target(before.snapshot.proposal).practice,undefined);
  const job=await create();
  await a.runNext();
  await a.runNext();
  const ready=await a.get(actor,tenant,job.id), current=await draft();
  assert.equal(ready.status,'reviewable');
  assert.equal(current.approval,'published');
  assert.equal(current.revision,1);
  assert.equal(current.editable,false);
  assert.equal(current.revisionTask.id,job.id);
  assert.equal(current.workflow.key,'candidate');
  const course=(await a.list(actor,tenant)).courses.find(c=>c.draftId===d.id);
  assert.equal(course.jobId,job.id);
  assert.equal(course.workflow.key,'candidate');
  assert.deepEqual(current.proposal,d.proposal);
  assert.deepEqual(await published(),before);
  await a.adopt(actor,tenant,job.id,{revision:1});
  const next=await draft();
  assert.equal(next.revision,2);
  assert.equal(next.approval,'unreviewed');
  assert.deepEqual(target(next.proposal).practice,practice);
  assert.deepEqual(await published(),before);
  await assert.rejects(p.submit(actor,tenant,d.id,h.submission(2)),{code:'CONTENT_PREVIEW_REQUIRED'});
});

test('补齐结果已保存但制作中断时直接恢复，不再调用生成模型；通过或待修订的候选都能放弃',async t=>{
  const {h,a,d,actor,tenant,calls,draft,create}=await setup(t);
  const job=await create();
  // Interrupt after persisting the actual validated output, before the job
  // advances. No hand-crafted replacement for the stored result.
  const finish=h.models.finishCall;
  h.models.finishCall=async(...args)=>{
    await finish(...args);
    if(args[1]==='succeeded') {
      h.models.finishCall=finish;
      throw new Error('模拟保存课程进度前中断');
    }
  };
  await a.runNext();
  assert.equal((await a.get(actor,tenant,job.id)).status,'unknown');
  const restored=await a.resume(actor,tenant,job.id,{});
  assert.equal(restored.stage,'review');
  assert.equal(restored.status,'queued');
  assert.deepEqual(target(restored.candidate).practice,practice);
  await a.runNext();
  assert.equal((await a.get(actor,tenant,job.id)).status,'reviewable');
  assert.equal(calls.length,1);
  await a.cancel(actor,tenant,job.id);
  assert.equal((await a.get(actor,tenant,job.id)).status,'canceled');
  await assert.rejects(a.adopt(actor,tenant,job.id,{revision:1}),{code:'AUTHORING_CHANGED'});
  assert.equal((await draft()).revisionTask,null);

  const retry=await create({requestId:randomUUID()});
  const execute=h.models.execute;
  h.models.execute=async (connection,purpose,...rest)=>{
    const result=await execute(connection,purpose,...rest);
    if(purpose==='review') result.data={ready:false,issues:['道谢含义需要人工核实。'],summary:'未给出可核对的引文。'};
    return result;
  };
  await a.runNext();
  await a.runNext();
  assert.equal((await a.get(actor,tenant,retry.id)).status,'needs_revision');
  await a.cancel(actor,tenant,retry.id);
  assert.equal((await a.get(actor,tenant,retry.id)).status,'canceled');
  const current=await draft();
  assert.equal(current.revisionTask,null);
  assert.equal(current.revision,1);
  assert.deepEqual(current.proposal,d.proposal);
});
