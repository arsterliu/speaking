import {pathToFileURL} from 'node:url';
import {createPostgresDatabase} from '../server/database.mjs';
import {createOralCourse} from '../server/oral-course.mjs';
import {createProvider, loadConfig} from '../server/providers.mjs';
import {goalVariation, withGoalVariation} from '../server/goal-variation.mjs';
import {redundantSceneHints, sceneSchema} from '../server/scene-course.mjs';
import {oralContentIntents} from '../server/oral-model-contract.mjs';
import {recoveryFor} from '../server/conversation-recovery.mjs';
import {currentFollowUp} from '../server/scene-follow-up.mjs';
import {checkSceneExample} from '../server/scene-example-check.mjs';

// Walk each playable role without opening a session. Skip a rejected line only
// in memory to inspect subsequent turns. Never count that role as a clean run.
export async function checkScenePractice(drafts) {
  const demo = createProvider({mode:'demo',config:loadConfig({})});
  const totals = {drafts:drafts.length, scenes:0, roles:0, rolesPassed:0, turns:0, passed:0, variations:0,
    configuredGoals:0, extraExamples:0, extraPassed:0, replayed:0, replayRejected:0,
    splitChecks:0, followUps:0, followUpsPassed:0};
  const failures = [], fullHints = [], exchanges = [], evidenceWarnings=[];
  async function attempt(course, state, text, followUp) {
    const context = course.context(state);
    if (followUp) context.followUp = followUp;
    const input = {text, context};
    const proposal = await demo.understandOralTask(input);
    const result = oralContentIntents.includes(proposal.intent)
      ? await demo.verifyOralUnderstanding({...input, proposal}) : proposal;
    const decision = course.actionFor(result, state, text);
    return {intent:result.intent, next:decision.next, result, action:decision.action, context,
      passed:decision.informationComplete && decision.evidenceGoalIds.includes(state.step)};
  }
  // Probe a split of the actual example, then use the partner's recorded
  // question for both a repeated answer and a genuine completion. A course
  // may legitimately have no natural split. Report that separately.
  async function checkSplit(course, state, line, item, points) {
    if (!points || points.length < 2) return;
    totals.splitChecks++;
    const cuts = [...line.matchAll(/[.!?;,]+\s+|\s+(?=(?:and|because|so)\s)/giu)].reverse();
    for (const cut of cuts) {
      const first = line.slice(0, cut.index).trim();
      const last = line.slice(cut.index + cut[0].length).replace(/^(?:and|because|so)\s+/iu,'').trim();
      if (!first || !last) continue;
      const {result, passed, action, context} = await attempt(course, state, first);
      if (!result.followUp) continue;
      const recovery = recoveryFor({understanding:result,action,context});
      const pending = currentFollowUp({...state,status:'active',attempts:[{
        transcript:first, target:state.step, understanding:result, response:{...recovery,recovery}
      }]});
      const exchange = {...item,cue:result.followUp.cue,missingPointId:result.followUp.missingPointId};
      exchanges.push(exchange);
      totals.followUps++;
      if (passed || !pending) {
        failures.push({...exchange,field:'followUp.question'});
        return;
      }
      const repeat = await attempt(course, state, first, pending);
      const reply = await attempt(course, state, last, pending);
      if (repeat.passed || repeat.result.followUp || !reply.passed || !reply.result.usesFollowUp)
        failures.push({...exchange,field:'followUp.answer'});
      else totals.followUpsPassed++;
      return;
    }
    exchanges.push({...item,cue:null});
  }
  async function checkExtra(course, state, text, item, field) {
    const result = await attempt(course, state, text);
    totals.extraExamples++;
    if (result.passed) totals.extraPassed++;
    else failures.push({...item, field, intent:result.intent});
  }
  for (const draft of drafts) for (const activity of draft.activities) {
    const scene = activity.package;
    if (scene?.schemaVersion !== sceneSchema) continue;
    const root = createOralCourse(scene);
    totals.scenes++;
    for (const role of root.availableRoles) {
      const course = root.forRole(role.id);
      let state = course.initialState(), clean = true;
      totals.roles++;
      for (const turn of scene.turns.filter(t => t.speakerRoleId === role.id)) {
        const item = {draftId:draft.id, revision:draft.revision, activityId:activity.id, roleId:role.id, turnId:turn.id};
        if (state.step !== turn.id) throw new Error('角色出场顺序与练习步骤不一致。');
        totals.turns++;
        const practice = turn.goal.practice;
        if (practice) {
          totals.configuredGoals++;
          await checkSplit(course, state, turn.text, item, practice.points);
          for (const [i,line] of practice.alternatives.entries())
            await checkExtra(course, state, line, item, 'alternatives.' + i);
        }
        const variant = goalVariation(course, turn.id);
        if (variant) {
          totals.variations++;
          const isolated = withGoalVariation(course, turn.id, variant.id), start = isolated.initialState();
          const other = {...item,variantId:variant.id};
          for (const [index,line] of [turn.text,...(practice?.alternatives ?? [])].entries()) {
            const replay = await attempt(isolated, start, line);
            totals.replayed++;
            if (!replay.passed) totals.replayRejected++;
            else failures.push({...other,field:'variation.replayed',index});
          }
          await checkSplit(isolated, start, isolated.helpText('example', start), other, practice?.variation?.points);
          for (const kind of redundantSceneHints(isolated, start)) fullHints.push({...item,variantId:variant.id,kind});
          await checkExtra(isolated, start, isolated.helpText('example', start), item, 'variation.example');
          for (const [i,line] of (practice?.variation?.alternatives ?? []).entries())
            await checkExtra(isolated, start, line, item, 'variation.alternatives.' + i);
        }
        for (const kind of redundantSceneHints(course, state)) fullHints.push({...item,kind});
        const result = await attempt(course, state, turn.text);
        const evidence = checkSceneExample(course,state,turn.text,result.context);
        if (evidence && !evidence.blocking) evidenceWarnings.push({...item,...evidence});
        if (result.passed && !evidence?.blocking) {
          totals.passed++;
          state = result.next;
        } else {
          failures.push({...item, intent:result.intent,...(evidence?.blocking?{field:'evidence',...evidence}:{})});
          clean = false;
          state = course.skip(state).next;
        }
      }
      if (clean && state.step === 'done') totals.rolesPassed++;
    }
  }
  return {mode:'demo', totals, failures, evidenceWarnings, fullHints, exchanges};
}

async function main(curriculumId) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(curriculumId)) throw new Error('请指定课程目录 ID。');
  const db = createPostgresDatabase({connectionString:process.env.SPEAKING_DATABASE_URL, max:1});
  try {
    const drafts = await db.transaction(async tx => {
      await tx.query('SET TRANSACTION READ ONLY');
      const {rows} = await tx.query(`
        SELECT d.id, d.revision, r.proposal->'activities' AS activities
        FROM speaking.authoring_drafts d
        JOIN speaking.authoring_revisions r ON r.draft_id=d.id AND r.revision=d.revision
        WHERE EXISTS (SELECT 1 FROM speaking.authoring_revisions prev
          JOIN speaking.authoring_jobs j ON prev.job_id=j.id
          WHERE j.curriculum_id=$1 AND prev.draft_id=d.id)
        ORDER BY d.id`, [curriculumId]);
      return rows;
    });
    const report = await checkScenePractice(drafts);
    if (!report.totals.turns) throw new Error('这个课程目录没有可检查的情境课稿。');
    console.log(JSON.stringify(report, null, 2));
    if (report.failures.length || report.totals.rolesPassed !== report.totals.roles) process.exitCode = 1;
  } finally { await db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch(error => {
    console.error(error.code ?? '检查失败', error.code ? '请核对数据库和课程配置。' : error.message);
    process.exitCode = 1;
  });
}
