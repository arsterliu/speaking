// Display guidance only. All access decisions remain in the server APIs.
const roleNames={org_owner:'机构负责人',org_admin:'教务管理员',teacher:'教师',student:'学生'};
const manages=access=>access?.membership.roles.some(role=>['org_owner','org_admin'].includes(role))??false;

export function accountGuidance(context={}) {
  const roles=new Set((context.memberships??[]).flatMap(access=>access.membership.roles));
  const guardian=Boolean(context.guardianLinks?.length),platform=Boolean(context.isPlatformAdmin);
  const labels=[...(platform?['平台管理员']:[]),...Object.entries(roleNames).filter(([role])=>roles.has(role)).map(([,label])=>label),...(guardian?['家长']:[])];
  const learningOnly=!platform&&![...roles].some(role=>role!=='student');
  const help=platform
    ? '登录或账号权限遇到问题，请联系部署维护人员核对账号。协助人员不需要知道你的密码。'
    : roles.has('org_owner')?'账号或权限遇到问题，请联系平台管理员。管理员可重置临时密码，无需提供原密码。'
    : roles.has('org_admin')||roles.has('teacher')
      ? '机构身份或权限遇到问题，请联系机构负责人。负责人可重置临时密码，无需提供原密码。'
      : roles.has('student')?'账号或学习身份遇到问题，请联系老师，说明你的账号与机构名称。协助人员不需要知道你的密码。'
        : guardian?'账号或孩子的关联遇到问题，请联系孩子的老师或所在机构。协助人员不需要知道你的密码。'
          : '请联系所在机构核对账号状态；家长请从学生分享的关联链接提交申请。无需向协助人员提供原密码。';
  return {roleText:labels.join(' · ')||'尚未加入机构',showTenant:roles.size>0,
    description:platform?'管理平台登录账号与密码。':guardian&&!roles.size?'管理登录账号；孩子的学习与关联由所在机构分别管理。':'账号用于登录；课堂身份和学习记录由所在机构分别管理。',
    helpTitle:platform?'账号支持':'账号或身份有问题',help,
    link:!roles.size&&guardian?{href:'/learn?view=children',label:'查看孩子的学习'}:roles.size?{href:'/workspaces',label:learningOnly?'返回我的学习':'返回我的工作台'}:null};
}

export function authoringGuidance(area,access) {
  if(area==='teach'&&manages(access))area='org';
  return {
    retry:area==='platform'?'请先核对制作调用记录和供应商处理结果。':area==='org'?'请先核对制作进度，必要时联系平台管理员确认处理结果。':'请先联系机构负责人核实处理结果。',
    source:area==='teach'?'请联系机构内容管理者核对来源状态。':'请在课件材料中核对来源状态和使用范围。',
    blocked:area==='platform'?'请核对来源状态、制作开关与课程 token 预算。':area==='org'?'请核对本机构来源与服务状态，需要恢复制作时联系平台管理员。':'请联系机构负责人核对来源与制作权限。',
    modelSetup:area==='platform'?'请在模型服务中检查课程制作开关与模型设置。':area==='org'?'请联系平台管理员核对制作开关与模型设置。':'请联系机构负责人核对课程制作服务。',
    publication:'请核对发布范围、引用用途与当前修订，由有发布权限的人员确认上线。'
  };
}

export function teachingBlock({access,group,hasCourse=true,hasStudents=true}) {
  const manager=manages(access);
  if(!access?.serviceAvailable)return {text:manager?'机构服务暂不可用，请联系平台管理员核对服务状态。':'机构服务暂不可用，请联系机构负责人。'};
  if(group.status!=='active')return {text:manager?'班级已归档，请恢复班级后再布置练习。':'班级已归档，请联系机构管理员核对教学安排。',...(manager?{href:`/org?view=classes&class=${group.id}`,label:'管理这个班级'}:{})};
  if(!hasStudents)return {text:manager?'班级还没有可布置的学生，请先核对成员和入班安排。':'班级还没有可布置的学生，请联系机构管理员安排入班。',...(manager?{href:`/org?view=classes&class=${group.id}`,label:'安排班级学生'}:{})};
  if(!hasCourse)return {text:manager?'当前没有适用的在线课程，请查看可用课程或准备并审核新课。':'当前没有适用的在线课程，请联系机构负责人安排。',...(manager?{href:'/org?view=courses',label:'查看可用课程'}:{})};
  return null;
}

export function homeGuidance({area,capabilities={}}) {
  const tasks=[capabilities.review?'课程审核':null,capabilities.publish?'课程发布':null,capabilities.author?'退回修改与制作问题':null,'课程问题跟进'].filter(Boolean);
  return {todo:`后续需要你处理的${tasks.join('、')}会集中显示在这里。`,
    recent:capabilities.author?'选择课程进入小节列表；需要处理的具体事项见上方待办。':'最近更新的教学安排；审核与课程问题请查看上方待处理事项。',
    emptyTitle:area==='platform'?'从第一节课程开始':area==='org'?'从机构教学安排开始':'查看你的教学安排',
    emptyDetail:area==='platform'?'先添加课件材料，再制作并审核课程。':area==='org'?'添加教师与学生、建立班级，再准备适用的课程。':capabilities.author?'进入任教班级安排练习，或继续准备课程材料。':capabilities.review||capabilities.publish?'进入任教班级查看教学安排，有课程提交后可在待办中处理。':'进入任教班级查看任务；还没有班级时，请联系机构管理员安排。'};
}
