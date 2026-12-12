import {workspaceRoute} from './workspace-routes.js';
export function safeHelpReturn(value) {
  if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||value.includes('\\'))return '/workspaces';
  if(/^\/(?:learn|admin|org|teach|workspaces|account)(?:\?[^#\\]*)?$/u.test(value))return value;
  try{if(workspaceRoute(value)?.deep)return value;}catch{}
  return '/workspaces';
}

export function renderWorkspaceHelp(ui,main,context,query,recordingPolicy) {
  const {el,p,section,heading}=ui,roles=new Set((context.memberships??[]).flatMap(x=>x.membership.roles));
  const staff=context.isPlatformAdmin||[...roles].some(r=>r!=='student');
  document.title='使用帮助 · 开口小伙伴';main.classList.add('workspace-help-page');
  const parts=[
    ['start','开始使用',[
      '进入后先核对身份和机构。学生在“我的练习”开始老师安排的任务；没有任务时请联系老师。',
      '练习前可以检查麦克风与声音。首次录音需要浏览器允许使用麦克风，之后仍要点击才开始录音。',
      '家长在“孩子的学习”查看获授权的摘要；孩子练习时使用自己的学生账号。']],
    ...(staff?[
      ['create','制作课程',[
        '先从材料创建课程，在课程页管理范围与统一设置，在课时页核对情境、角色和目标。',
        '配图与人物声音确认后，逐角色完成正式预演。修改内容或声音会产生新修订，需要重新验证。',
        '提交审核、审核通过和发布是分别确认的步骤。发布后的课程还需要在班级中布置，才会成为学生任务。']],
      ['teach','教学与查看记录',[
        '进入任教班级，选择可用课程和学生后布置任务；前置活动按课程要求完成。',
        '在班级任务报告查看目标、语音与文字练习，以及可用的发音反馈。提前结束不等于完成目标。',
        '需要再次练习时，可在任务报告中安排。原来的练习记录会保留。']]
    ]:[]),
    ['recordings','作业录音与回听',[
      '老师可以在布置作业时开启录音留存。完成语音授权后，每次练习会保留最近一段成功提交的作答录音。',
      '学生本人在练习回顾中听，已绑定的家长在“孩子的学习”中听，任课老师在班级任务报告中听。',
      `录音按提交时的平台设置保存${recordingPolicy?`，当前期限为 ${recordingPolicy.days} 天`:'，默认 14 天'}。到期或撤回录音授权后，系统停止播放并自动删除原声。转写和反馈按学习记录的保存期限处理。`]],
    ['questions','常见问题',[
      '没听到伙伴声音：打开“听与语速”，尝试重听；连续人物对话也可以逐句查看。',
      '不知道怎么回答：选择“问问老师”，用中文或英语录音提问，也可以打开“快捷提示”查看任务说明、关键词、开头或示范。求助不会完成练习目标，准备好后选择“回去试试”。',
      '想稍后接着练：在“本次练习”选择“稍后继续”。结束本次练习后需要重新开始，未完成目标不会计为完成。',
      '发送后连接中断：先核对最新对话，系统不会自动重复发送；结果待确认时不要连续重发。',
      '想回听作答：打开对应的练习回顾。回顾没有录音时，可以查看转写和反馈，或重新练一句。',
      '账号或授权有问题：联系老师或机构负责人。协助人员不需要知道你的密码。']]
  ];
  main.append(el('a',{href:safeHelpReturn(query.get('returnTo'))},'← 返回原页面'),heading('使用帮助','找到下一步怎么做','帮助不会修改课程或学习记录。在新页面查看帮助时，关闭此页即可回到原来的编辑内容。'),
    el('nav',{class:'segmented-nav','aria-label':'帮助分类'},...parts.map(([id,title])=>el('a',{href:`#help-${id}`},title))),
    ...parts.map(([id,title,texts])=>{const card=section(title,...texts.map(text=>p(text)));card.id=`help-${id}`;return card;}),
    el('div',{class:'actions'},el('a',{class:'button-link secondary',href:'/device-check?returnTo='+encodeURIComponent('/account?view=help&returnTo='+encodeURIComponent(safeHelpReturn(query.get('returnTo'))))},'检查麦克风与声音'),el('a',{class:'button-link secondary',href:'/account'},'账号设置')));
}
