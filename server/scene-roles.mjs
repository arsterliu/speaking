// The teaching policy is shared by scanning, planning, authoring and review.
export const sceneRolePolicy = `人物与互动顶层原则：活动内人物身份与关系保持一致，学生默认固定扮演一个角色；AI 可以扮演多个已定义人物，但每轮必须明确谁在说、对谁说，切换有情境依据。一个学生与一个AI交互不等于故事只能有两个人物。先识别人际关系、参与交流的人物和背景人物，再按学生交际目标组织活动；不因人物超过两人就判为不适合对话或强制拆课，不要求学生演遍所有人物。连续故事中AI从主人切到妈妈可以在同一活动的不同任务中完成，学生仍是客人；任务标明当前交流对象和切换依据。需要学生换身份时拆成明确的独立活动，并说明教学目的。不同活动可以练不同角色，不能仅因此判为角色混乱。帮助示范始终属于学生当前角色，AI台词不能算作学生完成证据。区分教材事实、已声明的教学模拟和未知信息；检查称谓、代词、人物关系、回应归属与目标是否一致。只有改变交际目标、学生身份或需要独立练习时才拆活动；拆分须说明保留及未覆盖的目标，不能把三方协商改成问候后仍声称覆盖协商。当前运行以任务为交流对象切换边界，每次回复由一个已确定人物说给学生；需要同一回合多个人物各自发言、任意打断或跨活动传递实际协商结果时，应明确能力限制和改编取舍，不虚构已支持。answer目标的partnerReply允许为null；是否需要回应取决于交流目的和实际后续台词，不能仅因null判错。`;

const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
const id = value => typeof value === 'string' && /^[a-z0-9-]{1,60}$/u.test(value);
const fields = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key));

export function sceneRoleIssues(pkg, { required = false } = {}) {
  const issues = [], add = (path, rule, details={}) => issues.push({ path, rule, summary: rule, ...details });
  const plan = pkg.rolePlan;
  if (plan === undefined) {
    if (required) add('rolePlan', '新生成活动必须声明人物、固定的学生身份及各任务的交流对象。');
    return issues;
  }
  if (!fields(plan, ['version', 'learnerRoleId', 'roles']) || plan.version !== 'scene-roles-v1'
    || !id(plan.learnerRoleId) || !Array.isArray(plan.roles) || plan.roles.length < 2 || plan.roles.length > 12) {
    add('rolePlan', '人物方案需含 version:scene-roles-v1、learnerRoleId 和2至12个人物。');
    return issues;
  }
  const roles = new Map();
  for (const [index, role] of plan.roles.entries()) {
    if (!fields(role, ['id', 'nameZh', 'kind', 'relationshipZh']) || !id(role.id) || role.id === 'platform' || roles.has(role.id)
      || !text(role.nameZh) || !text(role.relationshipZh) || !['learner', 'partner', 'background'].includes(role.kind)) {
      add(`rolePlan.roles.${index}`, '人物需有不重复的id、nameZh、relationshipZh及learner/partner/background类型。');
    } else roles.set(role.id, role);
  }
  const learner = roles.get(plan.learnerRoleId);
  if (learner?.kind !== 'learner' || plan.roles.filter(role => role?.kind === 'learner').length !== 1) add('rolePlan.learnerRoleId', '每个活动必须且只能绑定一个学生人物，学生换身份应另设活动。');
  for (const [index, task] of (pkg.tasks ?? []).entries()) {
    const partner = roles.get(task.partnerRoleId), path = `tasks.${index}`;
    if (partner?.kind !== 'partner') add(`${path}.partnerRoleId`, '当前交流对象必须引用已定义的AI人物，不能引用学生或背景人物。');
    if (learner && task.learnerRoleZh !== learner.nameZh) add(`${path}.learnerRoleZh`, '学生角色必须与本活动固定人物的nameZh一致。', {
      code:'LEARNER_ROLE_CHANGED',taskIndex:index,taskId:task.id,learnerRoleId:plan.learnerRoleId,
      expectedRoleZh:learner.nameZh,actualRoleZh:task.learnerRoleZh,
      summary:`本场景固定学生扮演“${learner.nameZh}”，但此任务让学生扮演“${task.learnerRoleZh}”，发生了学生身份切换。`,
    });
    if (partner && task.partnerRoleZh !== partner.nameZh) add(`${path}.partnerRoleZh`, '伙伴角色必须与当前交流人物的nameZh一致。');
    if (typeof task.roleTransitionZh !== 'string' || task.roleTransitionZh.length > 500
      || index > 0 && task.partnerRoleId !== pkg.tasks[index - 1].partnerRoleId && !task.roleTransitionZh.trim()) add(`${path}.roleTransitionZh`, '每个任务提供roleTransitionZh；切换AI人物时必须说明情境依据，不切换时可为空字符串。');
  }
  return issues;
}

export function sceneDialogue(pkg, task, { learner = false, platform = false } = {}) {
  if (!pkg.rolePlan) return undefined;
  const student = pkg.rolePlan.roles.find(role => role.id === pkg.rolePlan.learnerRoleId);
  const partner = pkg.rolePlan.roles.find(role => role.id === task?.partnerRoleId);
  if (!student || !platform && !partner) return undefined;
  const from = platform ? { id: 'platform', nameZh: '练习提示' } : learner ? student : partner;
  const to = learner ? partner : student;
  return { speakerRoleId: from.id, speakerRoleZh: from.nameZh, addresseeRoleId: to.id, addresseeRoleZh: to.nameZh };
}
