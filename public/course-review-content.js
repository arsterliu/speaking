import { createDesignHelpers } from './workspace-design.js';

export function createCourseReviewContent(ui) {
  const { el, p } = ui, { disclosure } = createDesignHelpers({ el, p });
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
  function activity(a) {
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
  return { activity, platformNote };
}
