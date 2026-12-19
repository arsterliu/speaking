import {workspaceRoute} from './workspace-routes.js';
export function safeHelpReturn(value) {
  if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||value.includes('\\'))return '/workspaces';
  if(value==='/admin/lab'||/^\/(?:learn|admin|org|teach|workspaces|account)(?:\?[^#\\]*)?$/u.test(value))return value;
  try{if(workspaceRoute(value)?.deep)return value;}catch{}
  return '/workspaces';
}

// The full help page and the in-place reader share the same text and notice version.
function authorizationTopics(notice,policy) {
  return [
    ['family','家长关联与权限',[
      '学生在“家长陪伴”生成邀请，家长用自己的账号申请。学生确认、机构核对后，家长可以查看学习摘要、管理录音授权。申请、确认和核对须在生成邀请后的 72 小时内完成。',
      '机构直接邀请指定家长时，学习摘要和录音授权管理可以分别勾选，以邀请中列出的范围为准。已关联家长还可以回听符合留存条件的作业录音。',
      '关联不会自动开启录音，解除关联也不会撤回已有的录音授权。如要同时停止录音，请先在“孩子的学习”中停止授权。没有管理权限时请联系机构。']],
    ['voice','录音授权与麦克风',[
      '未成年学生由监护人确认，成年学生可自行确认。在学生账号的“语音与设备”中选择确认人身份，系统记录账号声明，不核验手机号或证件。具备录音授权管理权限的家长也可以在“孩子的学习”中确认或停止授权。',
      '在学生设备上确认后，授权有效期为 365 天。家长在“孩子的学习”中可以选择截止日期。授权停止或到期后，学生无法继续录音。再次使用时须由监护人或已成年的学生本人重新确认。',
      ...(notice?[`语音用途（告知版本 ${notice.version}）包括${notice.purpose}。`,notice.processing,notice.storage,notice.withdrawal]:['暂时无法读取当前语音告知，请在确认前重新打开使用帮助。']),
      '浏览器的麦克风许可与账号授权分开管理。首次录音时按提示允许，选择持续允许后不用每次登录都确认。换设备、清除权限或仅允许一次后，浏览器可能再次询问。']],
    ['realtime','边说边识别',[
      '仅对本次练习的作答生效。开启后，点击开始说话就会边录边把声音发给阿里云识别，可能产生用量。取消会停止上传，已发送的片段无法收回，取消的回答不计入练习。点击发送后才会判断回答和提供发音反馈。']],
    ['staff','机构与教师权限',[
      '机构负责人管理教务权限，也可以转交负责人。教务管理员可管理普通教师、学生和班级。',
      '机构分别授予编课、审核和发布权限，可以只开放审核。开放编课后，教师可选用公共材料、上传自己的材料，其他机构内材料仍需单独分配。收回编课权限后，机构保留并管理已有材料。',
      '确认一门课程引用材料的用途只适用于本课引用内容，不会开放整份材料或直接发布课程。']],
    ['recordings','作业录音与回听',[
      '老师布置作业时可以开启录音留存。完成录音授权后，每次练习会保留最近一段成功提交的作答录音。',
      '学生本人在练习回顾中听，已关联的家长在“孩子的学习”中听，任课老师在班级任务报告中听。',
      `录音按提交时的平台设置保存${policy?.days?`，当前期限为 ${policy.days} 天`:''}。到期或撤回录音授权后停止播放并清理原声。转写和反馈按学习记录的保存期限处理。`]]
  ];
}

function helpCard({section,p},[,title,texts]) {
  return section(title,...texts.map(text=>p(text)));
}

// An invitation is held only in memory. Reading help must not navigate away or reset a form.
export function usageHelp(ui,topic,notice) {
  const {el}=ui,topics=authorizationTopics(notice),current=topics.find(([id])=>id===topic);
  const open=el('button',{type:'button',class:'secondary small usage-help','aria-haspopup':'dialog',onclick:()=>{
    const close=el('button',{type:'button',class:'secondary',autofocus:'',onclick:()=>dialog.close()},'关闭');
    const related=topic==='voice'||topic==='family'?['recordings']:[];
    const dialog=el('dialog',{class:'config-panel panel-modal','aria-label':'使用帮助'},
      el('header',{class:'panel-header'},el('h2',{},'使用帮助'),close),
      el('div',{class:'panel-body'},helpCard(ui,current),...topics.filter(([id])=>related.includes(id)).map(part=>helpCard(ui,part))));
    dialog.addEventListener('close',()=>{dialog.remove();if(open.isConnected)open.focus({preventScroll:true});},{once:true});
    document.body.append(dialog);dialog.showModal();
  }},`使用帮助 · ${current[1]}`);
  return open;
}

export function renderWorkspaceHelp(ui,main,context,query,recordingPolicy) {
  const {el,p,section,heading}=ui,roles=new Set((context.memberships??[]).flatMap(x=>x.membership.roles));
  const staff=context.isPlatformAdmin||[...roles].some(r=>r!=='student');
  document.title='使用帮助 · 开口小伙伴';main.classList.add('workspace-help-page');
  const parts=[
    ['start','开始使用',[
      '进入后先核对身份和机构。学生在“我的练习”开始老师安排的任务；没有任务时请联系老师。',
      '练习前可以检查麦克风与声音，点击录音键后才开始录音。',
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
    ...authorizationTopics(recordingPolicy?.voiceNotice,recordingPolicy).filter(([id])=>id!=='staff'||staff),
    ...(context.isPlatformAdmin?[['lab','评测实验室的成人录音',[
      '实验室仅供成人技术验证。点击录音后才采集，说完后发送到所配置的百炼语音及模型服务，用于转写、回应和语音播放。中文参考、表达建议和发音评测也可能调用云端服务，真实调用会产生用量。',
      '本机保留对话与练习记录约 24 小时。供应商侧的数据处理以所用服务配置和条款为准。撤回数据发送确认并保存后，将停止新的云端验证请求。请勿输入个人身份信息。']]]:[]),
    ['questions','常见问题',[
      '没听到伙伴声音：打开“听与语速”，尝试重听；连续人物对话也可以逐句查看。',
      '不知道怎么回答时，选择“问问老师”，用中文或英语录音提问，也可以查看提示或示范。求助不会完成练习目标，准备好后选择“回到练习”。',
      '想稍后接着练时，在“练习选项”选择“稍后继续”。重新进入后可直接作答。结束本次练习后需要重新开始，未完成目标不会计为完成。',
      '发送后连接中断：先核对最新对话，系统不会自动重复发送；结果待确认时不要连续重发。',
      '想回听作答：打开对应的练习回顾。回顾没有录音时，可以查看转写和反馈，或重新练一句。',
      '账号或授权有问题：联系老师或机构负责人。协助人员不需要知道你的密码。']]
  ];
  main.append(el('a',{href:safeHelpReturn(query.get('returnTo'))},'← 返回原页面'),heading('使用帮助','找到下一步怎么做','帮助不会修改课程或学习记录。在新页面查看帮助时，关闭此页即可回到原来的编辑内容。'),
    el('nav',{class:'segmented-nav','aria-label':'帮助分类'},...parts.map(([id,title])=>el('a',{href:`#help-${id}`},title))),
    ...parts.map(part=>{const card=helpCard(ui,part);card.id=`help-${part[0]}`;return card;}),
    el('div',{class:'actions'},el('a',{class:'button-link secondary',href:'/device-check?returnTo='+encodeURIComponent('/account?view=help&returnTo='+encodeURIComponent(safeHelpReturn(query.get('returnTo'))))},'检查麦克风与声音'),el('a',{class:'button-link secondary',href:'/account'},'账号设置')));
  const topic=parts.find(([id])=>globalThis.location?.hash===`#help-${id}`);
  if(topic)main.querySelector(`#help-${topic[0]}`)?.scrollIntoView();
}
