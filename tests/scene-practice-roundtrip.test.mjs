import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {visitingScene} from '../fixtures/scene-authoring-example.mjs';
import {createInstitutionLearning} from '../server/institution-learning.mjs';
import {summarizeLearningReport} from '../server/learning-feedback.mjs';
import {createProvider} from '../server/providers.mjs';
import {goalPracticePlan} from '../public/learning-review.js';
import {accountFixture} from './helpers/accounts.mjs';
import {arrivalPractice} from './helpers/arrival-practice.mjs';
import {seedLearning} from './helpers/learning.mjs';
import {previewRuntimeOptions,syntheticAudio} from './helpers/preview-runtime.mjs';
import {publicationFixture} from './helpers/publication-fixture.mjs';

test('课程修订中的沟通要点、提示和替代说法随发布版进入整课与换情境复练', async t => {
  const f = await accountFixture(t);
  const goalId = 'arrival-2', practice = arrivalPractice(), variant = practice.variation;
  const guestGoal = scene => scene.turns.find(turn => turn.id === goalId).goal;
  let transcript;
  const h = await publicationFixture(f, {
    scene:true,
    previewOptions:previewRuntimeOptions({
      asrText:() => transcript,
      goalExamples:Object.fromEntries(visitingScene().turns.map(turn => [turn.id,turn.text]))
    }),
    revise(proposal) {
      const goal = guestGoal(proposal.activities[0].package);
      goal.meaningZh = '感谢主人的欢迎，再称赞主人的家。';
      goal.practice = structuredClone(practice);
      return proposal;
    }
  });
  t.after(() => h.close());

  // Adopt the proposed change before preview and approval. No direct writes
  // to revisions, published snapshots, task definitions or student sessions.
  const course = await h.make(), {tenant, draft} = course, actor = course.actor.id;
  assert.equal(guestGoal(draft.proposal.activities[0].package).practice, undefined);
  const revision = await h.authoring.create(actor, tenant, {
    requestId:randomUUID(),selectionId:course.selection.id,draftId:draft.id,revision:draft.revision,
    targetActivity:'first',targetStage:'arrival',feedback:'为客人的道谢和称赞补充要点、不同说法、提示和换情境练习。'
  });
  await h.authoring.runNext();
  await h.authoring.runNext();
  const candidate = await h.authoring.get(actor, tenant, revision.id);
  assert.equal(candidate.status, 'reviewable', JSON.stringify(candidate.failure));
  await h.authoring.adopt(actor, tenant, revision.id, {revision:draft.revision});
  const revised = await h.authoring.getDraft(actor, tenant, draft.id);
  const scene = revised.proposal.activities[0].package;
  assert.deepEqual(guestGoal(scene).practice, practice);
  for (const role of scene.roles.filter(r => r.playable)) {
    transcript = scene.turns.find(turn => turn.speakerRoleId === role.id).text;
    const preview = await h.preview(course, 'first', role.id);
    assert.ok(preview.verification.complete, role.id);
  }
  const decision = await h.approve(course);
  const release = await h.publication.publish(f.owner.id, tenant, draft.id,
    h.publishInput(revised.revision, decision.reviewId, tenant));
  const published = await h.publication.published(actor, tenant, release.publicationId);
  assert.deepEqual(guestGoal(published.proposal.activities[0].package).practice, practice);

  const providerFactory = () => ({...createProvider({mode:'demo'}),transcribe:async () => ({text:transcript})});
  const {catalog,group,learning,principal} = await seedLearning(f, {providerFactory});
  t.after(() => learning.close());
  const task = await catalog.assign(actor, tenant, {
    classId:group.id,publicationId:release.publicationId,activityIds:['first'],studentIds:null,
    title:'到朋友家做客',dueAt:null,suitableConfirmed:true,requestId:randomUUID()
  });
  let service = learning;
  const start = fields => service.start(principal,{taskId:task.id,activityId:'first',requestId:randomUUID(),...fields});
  const act = (view, action, fields) => service.action(principal,view.id,action,{revision:view.revision,requestId:randomUUID(),...fields});
  const say = (view, text) => {
    transcript = text;
    return act(view,'submit',{audio:syntheticAudio});
  };
  const assertPrivate = (view, ...phrases) => {
    const payload = JSON.stringify(view);
    for (const phrase of phrases) assert.ok(!payload.includes(phrase), '学生数据提前给出了 '+phrase);
  };
  const assertNoReviewPoints = view => {
    assert.equal(view.status,'active');
    assert.ok(!view.goalPractice?.targets.some(g=>Object.hasOwn(g,'progress')));
    assert.ok(view.learningReview.goals.every(goal => !Object.hasOwn(goal,'expression')));
    assertPrivate(view.learningReview,'"terms":','"hintZh":','"alternatives":','"example":','"requiredPoints":');
  };
  const baseExpression = {points:['道谢','称赞主人的家']};
  const flowerExpression = {points:['道谢','称赞鲜花']};
  const progressOf = view => view.goalPractice.targets.find(g=>g.goalId===goalId).progress;
  const privateAnswers = [variant.example, ...variant.alternatives, ...variant.points.map(point => point.hintZh)];
  const baseHint = practice.points[1].hintZh;
  assertPrivate(await service.list(principal), ...privateAnswers, baseHint, ...practice.alternatives);
  let view = await start({roleId:'guest'});
  assert.equal(view.step, goalId);
  view = await say(view, 'Thank you!');
  assert.equal(view.step, goalId);
  assert.equal(view.canFocusHint, true);
  assert.equal(view.focusHintShown, undefined);
  assert.equal(view.outcome.help, 0);
  assertNoReviewPoints(view);
  assertPrivate(view, ...privateAnswers, baseHint, ...practice.alternatives);
  view = await act(view,'help',{kind:'focus'});
  assert.equal(view.response.text, baseHint);
  assert.equal(view.focusHintShown,true);
  assert.equal((await service.get(principal,view.id)).focusHintShown,true);
  assert.equal(view.outcome.help, 1);
  assert.equal(view.outcome.achieved, 0);
  for (const turn of scene.turns.filter(turn => turn.speakerRoleId === 'guest')) {
    assert.equal(view.step, turn.id);
    view = await say(view, turn.id === goalId ? practice.alternatives[0] : turn.text);
    if (turn.id === goalId) assertNoReviewPoints(view);
  }
  assert.equal(view.taskComplete, true);
  assert.equal(view.focusHintShown,undefined);
  assert.equal(view.learningReview.counts.assisted, 1);
  assert.deepEqual(view.learningReview.goals.find(g=>g.id===goalId).expression,baseExpression);
  const original = view, pick = goalPracticePlan(original).find(g => g.goalId === goalId);
  assert.equal(progressOf(original),undefined);
  assert.equal(pick.current,'assisted');
  assert.equal(pick.variant.id,variant.id);
  assertPrivate(original, ...privateAnswers);
  const retry = {sessionId:original.id,goalId};
  const beforeAssignment=summarizeLearningReport(await catalog.results(actor,tenant,task.id))
    .goalProgress.find(g=>g.goalId===goalId);
  assert.equal(beforeAssignment.students[0].assignable,true);
  assert.equal(beforeAssignment.variant.id,variant.id);
  const assignment={activityId:'first',versionId:original.versionId,roleId:'guest',goalId,
    variantId:variant.id,studentIds:[f.studentMember.id],requestId:randomUUID()};
  assert.deepEqual(await catalog.assignGoals(actor,tenant,task.id,assignment),{assigned:1});
  const pending=async()=>((await service.list(principal)).goalAssignments??[]).filter(a=>a.taskId===task.id);
  assert.equal((await pending())[0].variant.id,variant.id);
  assertPrivate(await pending(),...privateAnswers,...practice.alternatives);
  const solo = await start({retry});
  assertNoReviewPoints(solo);
  assert.equal(solo.outcome.help,0);
  assertPrivate(solo, baseHint, ...practice.alternatives);
  const independent = await say(solo, practice.alternatives[0]);
  // The first lesson included a question but was completed by restating the
  // entire answer after a hint. Only an actual paired answer gets followUp.
  const firstRepeat = [
    {sessionId:original.id,stage:'lesson',result:'assisted'},
    {sessionId:independent.id,stage:'repeat',result:'independent'}
  ];
  assert.deepEqual(progressOf(independent),firstRepeat);
  assert.equal(independent.learningReview.counts.independent,1);
  assert.deepEqual(independent.learningReview.goals[0].expression,baseExpression);
  assert.equal((await pending()).length,1,'只练原情境不完成老师指定的变式');
  assert.ok(goalPracticePlan(independent)[0].challenge);

  const challenge = await start({retry:{...retry,variantId:pick.variant.id}});
  assert.deepEqual(challenge.stepLabels,[variant.titleZh]);
  assert.equal(challenge.taskView.helpGoals[0].label,variant.titleZh);
  assert.equal(challenge.teachingActivities[0].context,variant.contextZh);
  assert.equal(challenge.teachingActivities[0].goals[0].title,variant.titleZh);
  assert.equal(challenge.response.text, variant.prompt);
  assert.equal(challenge.focusHintShown,undefined);
  assert.equal(challenge.response.dialogue.speakerRoleId, 'host');
  assert.equal(challenge.response.dialogue.addresseeRoleId, 'guest');
  assert.equal(challenge.instruction, variant.meaningZh);
  assertPrivate(challenge, ...privateAnswers, ...practice.alternatives);
  const repeated = await say(challenge, practice.alternatives[0]);
  assert.equal(repeated.status,'active');
  assert.equal(repeated.outcome.achieved,0);
  const partial = await say(repeated, 'Thank you!');
  assert.equal(partial.canFocusHint,true);
  assertNoReviewPoints(partial);
  assertPrivate(partial, ...privateAnswers);
  assert.deepEqual(progressOf(await service.get(principal,original.id)),firstRepeat);

  // Reconstruct the adapter from the fixed publication, including the new
  // partner prompt and the correct target, without relying on in-memory state.
  service = createInstitutionLearning(f.database,{enabled:true,preview:true,providerFactory});
  t.after(() => service.close());
  const resumed = await service.get(principal, partial.id);
  assertNoReviewPoints(resumed);
  assert.equal(resumed.canFocusHint, true);
  assert.equal(resumed.rehearsal.variant.id,variant.id);
  assert.deepEqual(resumed.stepLabels,[variant.titleZh]);
  assert.equal(resumed.learningReview.sentences[0].targetTitle,variant.titleZh);
  const completed = await say(resumed, variant.alternatives[0]);
  assert.equal(completed.status,'completed');
  assert.equal(completed.taskComplete,false);
  assert.equal(completed.outcome.help,0);
  assert.equal(completed.learningReview.counts.independent,1);
  assert.deepEqual(completed.completionEvidence.map(g => g.id),[goalId]);
  assert.equal(completed.completionEvidence[0].title,variant.titleZh);
  assert.equal(completed.learningReview.goals[0].title,variant.titleZh);
  // A complete new answer replaces the partial. Do not claim it relied on
  // the earlier question just because the learner received one.
  assert.deepEqual(completed.learningReview.goals[0].expression,flowerExpression);
  const firstVariant = [...firstRepeat,{sessionId:completed.id,stage:'variant',result:'independent'}];
  assert.deepEqual(progressOf(completed),firstVariant);
  const source = await service.get(principal,original.id);
  assert.deepEqual(progressOf(source),firstVariant);
  assert.ok(source.goalPractice.targets.filter(g=>g.goalId!==goalId).every(g=>!g.progress));
  assert.equal(source.learningReview.counts.assisted,1);
  assert.deepEqual(source.learningReview.goals.find(g=>g.id===goalId).expression,baseExpression);
  assert.equal(source.goalPractice.targets.find(g => g.goalId === goalId).variantIndependent,true);
  const rows = await catalog.results(actor,tenant,task.id);
  const single = rows.find(r=>r.id===completed.id).result.learningReview;
  assert.equal(single.goals[0].title,variant.titleZh);
  assert.deepEqual(single.goals[0].expression,flowerExpression);
  assert.equal(single.sentences.at(-1).achievedGoals[0].title,variant.titleZh);
  const report = summarizeLearningReport(rows);
  const goal = report.goalProgress.find(g => g.goalId === goalId);
  assert.equal(goal.roleId,'guest');
  assert.equal(goal.title,guestGoal(scene).labelZh);
  assert.equal(source.learningReview.goals.find(g=>g.id===goalId).title,goal.title);
  assert.equal(goal.improved,1);
  assert.equal(goal.variantIndependent,1);
  assert.deepEqual(goal.students[0].goalAssignment,{status:'completed',variantId:variant.id});
  assert.deepEqual(await pending(),[]);

  // A student in the partner's seat sees the normal dialogue, not the other
  // role's acceptable answers, hints or new situation as their own challenge.
  const host = await start({roleId:'host'});
  const hostResult = await say(host, scene.turns[0].text);
  const stopped = await service.stop(principal,hostResult.id);
  assertPrivate(stopped,...privateAnswers,variant.prompt,baseHint,...practice.alternatives);
  assert.ok(stopped.goalPractice.targets.every(g => !g.variant));
  assert.ok(stopped.goalPractice.targets.every(g => !g.progress));
  await assert.rejects(start({retry:{sessionId:host.id,goalId,variantId:variant.id}}),{code:'REHEARSAL_UNAVAILABLE'});

  await t.test('鲜花变式追问后重建服务，补答只完成一次，师生都能追溯两次录音和引导后完成的依据', async sub => {
    const first = 'Thank you!', second = 'Your flowers are beautiful.';
    const drill = await start({retry:{...retry,variantId:variant.id}});
    const asked = await say(drill, first);
    assert.equal(asked.status,'active');
    assert.equal(asked.step,goalId);
    assert.equal(asked.canContinueAnswer,true);
    assert.equal(asked.outcome.achieved,0);
    assert.equal(asked.outcome.help,0);
    assert.equal(asked.tutoring,false);
    assert.equal(asked.response.dialogue.speakerRoleId,'host');
    assert.equal(asked.response.dialogue.addresseeRoleId,'guest');
    assert.match(asked.response.text,/[a-z].*\?/iu);
    assert.doesNotMatch(asked.response.text,/\p{Script=Han}/u);
    assertNoReviewPoints(asked);
    assertNoReviewPoints((await catalog.results(actor,tenant,task.id)).find(row=>row.id===asked.id).result);
    assertPrivate(asked,...privateAnswers,second);

    const restored = createInstitutionLearning(f.database,{enabled:true,preview:true,providerFactory});
    sub.after(() => restored.close());
    const pending = await restored.get(principal,asked.id);
    assertNoReviewPoints(pending);
    assert.equal(pending.canContinueAnswer,true);
    assert.equal(pending.response.text,asked.response.text);
    assert.equal(pending.rehearsal.variant.id,variant.id);
    transcript = second;
    const finished = await restored.action(principal,pending.id,'submit',{
      revision:pending.revision,requestId:randomUUID(),audio:syntheticAudio
    });
    assert.equal(finished.status,'completed');
    assert.equal(finished.taskComplete,false);
    assert.equal(finished.canContinueAnswer,undefined);
    assert.equal(finished.outcome.spoken,2);
    assert.equal(finished.outcome.achieved,1);
    assert.equal(finished.outcome.help,0);
    assert.equal(finished.completionEvidence[0].result,'assisted');
    assert.equal(finished.learningReview.counts.assisted,1);
    assert.equal(finished.learningReview.counts.independent,0);
    const afterFollowUp = [...firstVariant,{sessionId:finished.id,stage:'variant',result:'assisted',followUp:true}];
    assert.deepEqual(progressOf(finished),afterFollowUp);
    const latest = await restored.get(principal,original.id);
    assert.deepEqual(progressOf(latest),afterFollowUp);
    const target = latest.goalPractice.targets.find(g=>g.goalId===goalId);
    assert.equal(target.latest,'assisted');
    assert.equal(target.variantIndependent,true);
    assert.equal(latest.learningReview.counts.assisted,1);
    // An older review ends at that session even after subsequent drills.
    assert.deepEqual(progressOf(await restored.get(principal,independent.id)),firstRepeat);
    assert.deepEqual(progressOf(await restored.get(principal,completed.id)),firstVariant);

    const teacher = (await catalog.results(actor,tenant,task.id)).find(row=>row.id===finished.id).result;
    assert.deepEqual(teacher.learningReview,finished.learningReview);
    const {sentences,goals} = teacher.learningReview;
    assert.deepEqual(sentences.map(s=>[s.inputMode,s.text]),[['audio',first],['audio',second]]);
    assert.equal(sentences[0].id,asked.learningReview.sentences[0].id);
    assert.deepEqual(sentences[0].achievedGoals,[]);
    assert.deepEqual(sentences[1].achievedGoals,[{id:goalId,title:variant.titleZh}]);
    assert.equal(goals[0].category,'assisted');
    assert.equal(goals[0].basisAttemptId,sentences[1].id);
    assert.equal(sentences[0].communication,'partial');
    assert.deepEqual(goals[0].evidence.map(e=>e.text),[first,second]);
    assert.equal(goals[0].evidence[1].priorAttemptId,sentences[0].id);
    assert.deepEqual(goals[0].expression,{
      points:['道谢'],question:asked.response.text,focus:'称赞鲜花',
      firstAttemptId:sentences[0].id,replyAttemptId:sentences[1].id
    });
    assertPrivate(teacher.learningReview,...privateAnswers,baseHint,'"terms":','"hintZh":','"alternatives":','"requiredPoints":');
    assert.ok(teacher.conversation.some(m=>m.role==='assistant' && m.text===asked.response.text));
  });
});
