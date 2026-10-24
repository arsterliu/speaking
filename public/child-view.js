export function practicePartyCourse() {
  return 'surprise-party-oral-v1';
}

export function practiceReadiness(config) {
  const settings = config?.practiceSettings;
  const ready = settings?.provider === 'live' && settings.consent === true && settings.classroomReviewed === true && settings.classroomConsent === true && config?.capabilities?.live === true && config?.capabilities?.speech === true;
  const message = !config ? '还没连上服务，请老师检查连接后重新试试。'
    : config.capabilities?.live !== true || config.capabilities?.speech !== true ? '语音服务还没准备好，请老师检查服务配置。'
      : '请老师先完成教师准备页的数据发送确认和课堂试用确认，再来开口练习。';
  return { ready, message: ready ? '' : message };
}

export function studentError(message) {
  if (/老师|信任的大人|姓名|联系方式|不要说/u.test(message)) return message;
  if (/麦克风|录音设备/u.test(message)) return '麦克风还没准备好，请老师帮忙检查。准备好后可以再试。';
  if (/过期|不存在|无法访问/u.test(message)) return '上次练习已经结束，可以重新选一课。';
  if (/离线|网络|连接|超时/u.test(message)) return '连接有点慢，请老师检查一下。刚才的操作不会自动重发。';
  return '这一步暂时没准备好，请老师帮忙看看。可以稍后再试。';
}

export function progressiveHelp() {
  const kinds = ['instruction', 'keyword', 'starter', 'example'];
  let signature = '';
  let level = 0;
  function request(session) {
    const task = session?.taskView;
    const goal = task?.pendingGoals?.find(item => task.helpGoals?.some(option => option.id === item.id));
    const next = JSON.stringify([session?.id, session?.step, goal?.id]);
    if (next !== signature) { signature = next; level = 0; }
    if (task && !goal) return null;
    return goal ? { kind: kinds[level], target: goal.id } : { kind: kinds[level] };
  }
  return {
    request,
    accept(session) { if (request(session)) level = Math.min(level + 1, kinds.length - 1); },
    level(session) { request(session); return level; }
  };
}
