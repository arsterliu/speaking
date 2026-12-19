import {verifyOralEvidence} from './oral-model-contract.mjs';

// Supply a successful semantic review, but no invented point citations.
// This probes the real evidence and transition rules without any model call.
export function checkSceneExample(course,state,text,context=course.context(state)) {
  const goal = context.goals.find(g=>g.id===state.step);
  const speechAct = goal.completionCheck?.speechAct ?? (goal.expectedIntent==='question'?'question':'description');
  const checked = verifyOralEvidence({
    intent:goal.expectedIntent, meaningUnderstood:true, clarifyGoalId:null,
    goalEvidence:[{goalId:goal.id, speechAct, evidenceText:text, meaningComplete:true,
      rolesConsistent:true, targetExpression:true}]
  },{text,context});
  const rejected = checked.rejectedEvidence[0];
  if (rejected) return {...rejected, blocking:rejected.issue!=='no_citation'};
  const decision = course.actionFor(checked,state,text);
  if (!decision.informationComplete || !decision.evidenceGoalIds.includes(goal.id))
    return {reason:'not_completed',blocking:true};
  return null;
}

export function sceneExampleIssues(root) {
  const issues=[];
  for (const role of root.availableRoles) {
    const course=root.forRole(role.id);
    let state=course.initialState();
    for (const [index,turn] of root.sceneDefinition.turns.entries()) {
      if (turn.speakerRoleId!==role.id) continue;
      const result=checkSceneExample(course,state,turn.text);
      if (result) {
        const reason={
          negated:'示范中的否定表达会拦截目标动作',
          narrative_request:'示范会被识别为转述，无法确认向对方提出请求',
          missing_concept:'示范需要模型逐项引用原话才能确认要点',
          ungrounded:'改口后的有效表达无法覆盖完整引文'
        }[result.reason]??'示范无法通过课堂判定';
        const problem=`${role.nameZh} · ${turn.goal.labelZh}（${turn.id}）：${reason}。`;
        issues.push({path:`turns.${index}.text`,roleId:role.id,turnId:turn.id,quote:turn.text,
          severity:result.blocking?'blocking':'warning',reason:result.reason,problem,summary:problem,
          rule:result.blocking?'核对台词和完成条件，保留全部要点，明确表达目标动作。':'预演时核对每个要点，必要时补充等价表达。'});
      }
      // Walk every role even after a failure. No session or progress is saved.
      state=course.skip(state).next;
    }
  }
  return issues;
}
