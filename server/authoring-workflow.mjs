import { createHash } from 'node:crypto';
import { stableJson, validateUnderstanding, validateProposal, validateReview, proposalRepairIssues } from './authoring-contract.mjs';
import { assessReview, practiceCoverageAtRisk } from './authoring-review-evidence.mjs';
import { sceneRolePolicy } from './scene-roles.mjs';
import {courseDialogueTraces} from './course-dialogue-checks.mjs';
import {minimalRevisionPolicy} from './authoring-revision-policy.mjs';
import {practiceTargets,validatePracticeGeneration} from './authoring-practice.mjs';

// Shared by real course production and the end-to-end connection test.
export const authoringRules = sceneRolePolicy + minimalRevisionPolicy + `三个环节使用相同的课程规则：simulation 是已声明的教学模拟，不要求它出现在教材插图中，但不可冒充教材事实。demoRules 是有限文字模拟的匹配规则，demoFullRules 是完整表达匹配规则，二者不是正式学习评分标准；不把模拟规则缺少冠词、助动词等直接判作课程语言错误。正式完成条件须按目标含义、角色、意图及表达核对。关键词、句子开头、完整示范分别是同一目标的三级帮助；示范不能代替学生完成目标。词表包含学生和伙伴语言。正常、偏题/否定、求助样例须最少充分，不要求穷举所有说法。平台通用恢复话术不属于课程专属内容。复核只列影响使用的具体错误、矛盾或缺失，不因可选教学增强而否决。机器复核不是人工批准。humanReview 是人工接手时看到的复核意见快照，只供生成时结合 requirements.feedback 核实处理，不是已证实缺陷或通过证明。未核实意见先对照当前 existing 与来源，成立才修改；可选建议不是阻塞项。以最新方案和本轮核实结果为准，已修正的问题不再重复处理。`;

export function workflowInput(source, requirements, outputs, stage, targetActivity) {
  const verifying=stage==='review'&&outputs.reviewVerification;
  // Manual handoff may follow an unverified review, which clears repairReview.
  // Continue the latest candidate; base remains the adopted draft for diff/scope.
  const existing = stage==='generate' || outputs.repairReview ? (outputs.generate??outputs.base) : outputs.base;
  const machineReview=stage==='generate'&&outputs.machineReview?.findings?outputs.machineReview:null;
  const practiceCoverage=machineReview?practiceCoverageAtRisk(existing,machineReview.findings):[];
  let structureRepair;
  if(stage==='generate'&&outputs.failedResponse?.stage==='generate'){
    const failure=outputs.failedResponse,validationIssues=requirements.practiceMode
      ? (failure.validationIssues??[]).slice(0,30):proposalRepairIssues(failure,source.sources);
    structureRepair={candidate:failure.data,field:failure.field,rule:failure.rule,validationIssues,
      ...(validationIssues.some(issue=>issue.code==='LEARNER_ROLE_CHANGED')?{strategy:'rebuild-scene-roles'}:{})};
  }
  return { ...source, requirements,
    ...(requirements.practiceMode==='fill'&&stage==='generate'?{practiceTargets:practiceTargets(outputs.base)}:{}),
    ...(requirements.practiceMode&&outputs.practicePlan&&stage!=='understand'?{practicePlan:outputs.practicePlan}:{}),
    ...(outputs.understand ? { understanding: outputs.understand } : {}),
    ...(existing&&!verifying ? { existing, targetActivity, ...(requirements.targetStage?{targetStage:requirements.targetStage,
      teachingScope:existing.activities.find(a=>a.id===targetActivity)?.package.stages?.find(s=>s.id===requirements.targetStage)}:{}) } : {}),
    ...(machineReview?{machineReview}:{}),
    ...(practiceCoverage.length?{practiceCoverage}:{}),
    ...(outputs.humanReview&&stage==='generate' ? {humanReview:outputs.humanReview} : {}),
    ...(verifying?{reviewMode:'independent-verification'}:{}),
    ...(outputs.reviewFeedback ? { reviewFeedback: outputs.reviewFeedback } : {}),
    ...(structureRepair?{structureRepair}:{}),
    ...(stage === 'review' ? { proposal: outputs.generate,dialogueTraces:courseDialogueTraces(outputs.generate) } : {}) };
}

export function validateWorkflowStage(stage, data, sources, outputs = {}, targetActivity,requirements={}) {
  if (stage === 'understand') return validateUnderstanding(data, sources);
  if (stage === 'review') return assessReview(validateReview(data),outputs.generate);
  try {
    if(requirements.practiceMode)return validatePracticeGeneration(data,sources,outputs.base,requirements.practiceMode);
    if(requirements.courseFormat==='complete-scene-v1'&&Array.isArray(data?.activities)&&data.activities.some(a=>a?.package?.schemaVersion!=='oral-scene-package-v1'))throw Object.assign(new Error('本次需要完整情境和多个可选角色，请使用 oral-scene-package-v1，不能生成固定学生角色的碎片任务。'),{code:'AUTHORING_INVALID',validationPath:'proposal.package'});
    return validateProposal(data, sources, { existing: outputs.scopeBase??outputs.base, targetActivity, targetStage:requirements.targetStage, generated: true });
  }
  catch(e) { e.validationPath ??= 'proposal'; throw e; }
}

const hash = value => createHash('sha256').update(stableJson(value)).digest('hex');
// A model may paraphrase the same critique on each pass. Compare its evidence
// location and category, and also bound repairs when the reported issue moves.
const reviewSignature=review=>hash(review.confirmed?.length?review.confirmed.map(f=>[f.category,f.path]).sort():[...(review.issues??[])].sort());
export function advanceWorkflow(stage, result, previous = {}) {
  const outputs = { ...previous, [stage]: result };
  let status = 'queued', next = stage, reason = null;
  if (stage === 'understand') {
    next = 'generate';
    if (result.questions.length) { status = 'needs_input'; reason = '有几项教学信息需要补充。'; }
  } else if (stage === 'generate') {
    if(result.practicePlan){
      const {practicePlan,...candidate}=result;
      outputs.practicePlan=practicePlan;
      outputs.generate=candidate;
    }
    delete outputs.failedResponse;
    outputs.automaticRepairCount=(previous.automaticRepairCount??0)+(previous.repairReview?1:0);
    const fingerprint = hash(result), seen = previous.candidateHashes ?? [];
    outputs.candidateHashes = [...new Set([...seen, fingerprint])];
    next = 'review';
    if (previous.repairReview && seen.includes(fingerprint)) {
      outputs.reviewVerification=true; reason = '自动修订未产生变化，正在独立核实当前课程，避免重复采纳旧意见。';
      // Keep the candidate which the previous negative review actually describes.
      outputs.generate = previous.generate;
      if(previous.practicePlan)outputs.practicePlan=previous.practicePlan;
    }
  } else if (result.ready) {
    status = 'reviewable'; delete outputs.repairReview; delete outputs.reviewVerification;
  } else if(result.unverified?.length&&!result.confirmed?.length){
    status='needs_revision';next='review';reason='复核意见缺少可核对的依据，需要人工判断；没有根据这些意见自动改写课程。';
    delete outputs.repairReview;delete outputs.machineReview;delete outputs.reviewVerification;
  } else {
    next = 'generate'; outputs.machineReview = result; outputs.repairReview = result;
    if(result.confirmed)outputs.machineReview={ready:false,summary:'仅处理以下定位和引文已核对的问题；核对证据不代表教学判断必然正确。',issues:result.confirmed.map(x=>x.issue),findings:result.confirmed};
    if(previous.reviewVerification){
      status='needs_revision';next='review';reason='自动完善暂未收敛：修订没有进展，独立核实后仍有未解决问题。已保存课程，尚未进入人工确认。';
      delete outputs.reviewVerification;
    }else if ((previous.repairReview && reviewSignature(previous.repairReview) === reviewSignature(result)) || (previous.automaticRepairCount??0)>=2) {
      next='review';outputs.reviewVerification=true;reason='复核重复提出相同意见，正在独立核实当前课程。';
    }
  }
  return { outputs, stage: next, status, reason };
}
