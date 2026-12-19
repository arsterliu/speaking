import { createDesignHelpers } from './workspace-design.js';

export function createCourseReviewContent(ui) {
  const { el, p } = ui, { disclosure } = createDesignHelpers({ el, p });
  function practiceOverview(proposal,summary) {
    if (!proposal?.activities?.every(a=>a.package?.schemaVersion==='oral-scene-package-v1')) return null;
    const goals=proposal.activities.flatMap(a=>a.package.turns.filter(t=>t.goal).map(t=>({a,t})));
    if (!goals.length) return null;
    // Older revisions have no summary. Count the actual saved goals, ignoring
    // outdated skip reasons for turns that have since been edited or removed.
    const configured=goals.filter(({t})=>t.goal.practice?.points?.length).length;
    const skipped=[];
    for (const {a,t} of goals) {
      if (t.goal.practice) continue;
      const decision=summary?.skipped?.find(item=>item.activityId===a.id&&item.turnId===t.id);
      if (!decision) continue;
      const stage=a.package.stages.find(s=>s.id===t.stageId);
      const speaker=a.package.roles.find(r=>r.id===t.speakerRoleId);
      skipped.push(el('li',{},el('strong',{},[stage?.titleZh,speaker?.nameZh,t.goal.labelZh].filter(Boolean).join(' · ')),
        p(t.text,'course-english'),p(decision.reason,'form-note')));
    }
    const added=summary?.added>0?` · 本次新增 ${summary.added} 个`:'';
    const root=el('section',{class:'studio-practice-overview','aria-label':'表达要点'},
      el('div',{class:'practice-overview-line'},el('strong',{},'表达要点'),
        p(`已配置 ${configured} / ${goals.length} 个目标${added}`,'form-note')),
      skipped.length?disclosure(`查看 ${skipped.length} 个目标保留原判断的原因`,el('ol',{},...skipped)):null);
    return {root,remaining:goals.length-configured-skipped.length};
  }
  function goal(g) {
    const rows = [['一级 · 关键词', g.help.keyword], ['二级 · 句子开头', g.help.starter], ['三级 · 完整示范', g.help.example]];
    const table = el('table', { class: 'course-help-table' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, '提示层级'), el('th', { scope: 'col' }, '内容'))),
      el('tbody', {}, ...rows.map(([label, value]) => el('tr', {}, el('th', { scope: 'row' }, label), el('td', {}, value)))));
    return el('section', { class: 'course-review-goal' }, el('h5', {}, g.labelZh), p(g.meaningZh),
      p(`学生表达范本：${g.help.example}`, 'course-english'),
      g.partnerReply ? p(`伙伴回应范本：${g.partnerReply}`, 'course-english') : null,
      disclosure('任务说明与三级帮助', p(`中文任务说明：${g.help.instruction}`), table),
      g.clarification ? disclosure('本目标的澄清', p(g.clarification.meaningZh), p(g.clarification.prompt, 'course-english')) : null);
  }
  function task(t) {
    return el('section', { class: 'course-review-task' }, el('h4', {}, t.titleZh), p(t.contextZh,'course-task-context'),
      p(`学生：${t.learnerRoleZh} · AI：${t.partnerRoleZh}`, 'form-note course-task-roles'), p(`任务：${t.instructionZh}`,'course-task-instruction'),
      t.roleTransitionZh ? p(`人物衔接：${t.roleTransitionZh}`, 'form-note course-task-transition') : null,
      p(`伙伴开场：${t.entryText}`, 'course-english course-task-entry'), ...t.goals.map(goal),
      disclosure('伙伴继续引导语',
        p('使用时机：学生完成了部分目标，当前任务仍有目标未完成，且没有需要使用的专门伙伴回应时，用这句话引导学生继续。', 'form-note'),
        p(t.continueText, 'course-english'),
        p('有“伙伴回应范本”时优先回应；进入下一个任务时使用新任务的开场白。这句话由伙伴说，不是学生要照读的答案。', 'form-note')));
  }
  function practiceDetails(plan) {
    const multiple = plan.points.length > 1;
    return el('div', {class:'scene-practice-details'},
      el('strong', {}, multiple ? '表达要点与按需提示' : '表达要点'),
      multiple ? null : p('单一要点仅使用常规帮助，以下提示供审核。','form-note'),
      el('ol', {class:'scene-practice-points'}, ...plan.points.map(point =>
        el('li', {}, el('strong', {}, point.labelZh),
          el('p', {}, el('span', {class:'form-note'}, '参考表达　'), el('span',{class:'course-english',lang:'en'},point.terms.join(' / '))),
          el('p', {}, el('span', {class:'form-note'}, multiple ? '漏说时可查看的提示　' : '提示文案　'), point.hintZh)))),
      el('strong', {}, '其他完整说法举例'),
      el('ul', {class:'course-english'}, ...plan.alternatives.map(line => el('li', {}, line))));
  }
  function sceneGoal(goal, learner, partner) {
    const plan = goal.practice, variant = plan?.variation;
    const title = ['这个角色的目标与帮助', plan && `${plan.points.length} 个表达要点`, variant && '换情境练习'].filter(Boolean).join(' · ');
    const hints = help => el('dl', {class:'scene-practice-hints'},
      el('dt', {}, '关键词'), el('dd', {}, help.keyword),
      el('dt', {}, '句子开头'), el('dd', {}, help.starter));
    return disclosure(title, p(goal.meaningZh), hints(goal.help),
      plan ? practiceDetails(plan) : null,
      variant ? el('section', {class:'scene-practice-variation'},
        el('h5', {}, `换情境练习 · ${variant.titleZh}`),
        p(variant.contextZh, 'form-note'),
        el('dl', {class:'scene-practice-lines'},
          el('dt', {}, `伙伴开场 · ${partner}`), el('dd', {class:'course-english'}, variant.prompt),
          el('dt', {}, `学生任务 · ${learner}`), el('dd', {}, variant.meaningZh),
          el('dt', {}, '完整示范'), el('dd', {class:'course-english'}, variant.example)),
        hints(variant.help), practiceDetails(variant)) : null);
  }
  function activity(a) {
    if(a.package.schemaVersion==='oral-scene-package-v1'){
      const pkg=a.package,roles=new Map(pkg.roles.map(r=>[r.id,r]));
      function turn(t) {
        const speaker=roles.get(t.speakerRoleId).nameZh, addressee=roles.get(t.addresseeRoleId).nameZh;
        return el('div',{class:'scene-dialogue-turn'},p(`${speaker} → ${addressee}`,'eyebrow'),
          p(t.text,'course-english'),t.goal?sceneGoal(t.goal,speaker,addressee):null);
      }
      return el('article',{class:'member course-review-activity'},el('div',{class:'member-head'},el('h3',{},a.title),el('span',{class:'badge'},`${a.minutes} 分钟 · 完整情境`)),
        p(`本课情境包含 ${pkg.stages.length} 个教学活动，按顺序连成一次完整练习。开始时选择角色，其余人物由 AI 承担。`,'form-note'),
        el('section',{class:'scene-role-overview'},...pkg.roles.map(r=>el('article',{},el('h4',{},r.nameZh),p(r.relationshipZh),p(r.playable?`可选择 · ${pkg.turns.filter(t=>t.speakerRoleId===r.id).length} 次表达机会`:'由 AI 承担','form-note')))),
        ...pkg.stages.map((s,i)=>el('section',{class:'scene-stage','data-teaching-activity':s.id,tabindex:'-1'},el('h4',{},`教学活动 ${i+1} · ${s.titleZh}`),p(s.contextZh),...pkg.turns.filter(t=>t.stageId===s.id).map(turn))),
        disclosure('本课范围与结束反馈',p(pkg.fixed.range),p(pkg.fixed.complete),p(pkg.fixed.skipped)));
    }
    return el('article', { class: 'member course-review-activity' },
      el('div', { class: 'member-head' }, el('h3', {}, a.title), el('span', { class: 'badge' }, `${a.minutes} 分钟 · 对话`)),
      p('对话范本与帮助在制作时生成，审核后随课程版本保存。学生可以用符合目标的其他说法。', 'form-note'),
      a.package.rolePlan ? disclosure('本活动的人物与关系', ...a.package.rolePlan.roles.map(r => p(`${r.nameZh}（${r.kind==='learner'?'学生扮演':r.kind==='partner'?'AI扮演':'背景人物'}）：${r.relationshipZh}`))) : null,
      ...a.package.tasks.map(task),
      disclosure('本课范围与结束反馈', ...[['range', '范围引导'], ['complete', '完成反馈'], ['skipped', '未完整完成反馈']]
        .filter(([key]) => a.package.fixed?.[key]).map(([key, label]) => p(`${label}：${a.package.fixed[key]}`))));
  }
  function platformNote() {
    return disclosure('平台通用提示说明', p('没听清、服务异常、求助入口、退出与安全提醒由平台统一维护。新课程引用固定版本，不需要逐课生成或审核这些话术。'),
      p('涉及本课含义的澄清、练习范围和结束反馈，仍在对应课程目标中核对。历史课程保留发布时的话术。', 'form-note'));
  }
  function exampleReview({checked,issues,references}) {
    const box=el('div',{class:'member'},el('h3',{},'示范与发音检查'));
    if(checked){
      const blocked=issues.filter(i=>i.severity==='blocking').length;
      box.append(p(`已按课堂规则检查 ${checked} 句示范，${blocked} 句需要修订，${issues.length-blocked} 句建议在预演时核对。`,blocked?'step-note':'form-note'));
      if(issues.length)box.append(disclosure('查看判定详情',...issues.map(i=>el('article',{class:'member'},
        p(`${i.activity} · ${i.problem}`),p(i.quote),p(i.rule,'form-note')))));
    }
    if(references.length)box.append(disclosure(`${references.length} 句示范可能无法自动评测发音`,
      p('按示范原文检查。实际评测使用语音识别结果，以下提示不影响发布。','form-note'),
      ...references.map(i=>el('article',{class:'member'},p(i.label),p(i.text),p(i.problem,'form-note')))));
    else box.append(p('示范原文未发现发音参考文本格式问题。','form-note'));
    return box;
  }
  return { activity, platformNote, practiceOverview, practiceDetails, exampleReview };
}
