import {messageLabel} from './dialogue-label.js';
export {messageLabel} from './dialogue-label.js';
export { practiceReadiness, practicePartyCourse, progressiveHelp, studentError } from './child-view.js';
export { createChineseView } from './chinese-view.js';
export { renderTextbookCards } from './textbook-view.js';
export { picturebookPresentation } from './picturebook-view.js';
export { renderLanguageReview } from './language-review-view.js';
export { renderPronunciation } from './pronunciation-view.js';

const PLAYBACK_RATES = [0.5, 0.75, 1];
const renderedConversations = new WeakMap();
const renderedHelpTargets = new WeakMap();

export function managementReadiness(config, draft = config?.practiceSettings) {
  if (!config) return { state: 'connecting', title: '正在确认服务', message: '连接好以后，就能查看练习准备情况。' };
  if (config.capabilities?.live !== true || config.capabilities?.speech !== true) return { state: 'service', title: '还需要准备语音服务', message: '请在本机配置文字和语音服务，再重新检查。服务未准备好时不能开始语音练习。' };
  if (draft.consent !== true) return { state: 'consent', title: '请先确认数据处理说明', message: '服务已配置。确认云端服务使用后可进行教师预演；学生练习还需完成两项课堂确认。' };
  if (['provider', 'mode', 'partyCourseId', 'consent', 'classroomReviewed', 'classroomConsent'].some(key => draft[key] !== config.practiceSettings?.[key])) return { state: 'unsaved', title: '准备内容有更新', message: '请保存本次确认。未完成课堂确认时，仍可进行教师本人预演。' };
  if (!draft.classroomReviewed || !draft.classroomConsent) return { state: 'classroom', title: '服务已连接，课堂准备待确认', message: '完成下面两项课前确认后，再把设备交给学生。可以先展开教师预演检查课程。' };
  return { state: 'ready', title: '可以开始课堂试用了', message: '请教师在场陪同。换一批学生前，重新核对课程适配和录音授权；本页确认不替代正式教学审核。' };
}

export function courseEntryState(config, { busy = false, networkBlocked = false, hasSession = false } = {}) {
  const courses = config?.courses ?? (config?.course ? [config.course] : []);
  const oral = courses.find(course => course.id === 'surprise-party-oral-v1');
  const blocked = Boolean(busy || networkBlocked || hasSession);
  const notice = (course, label) => course?.available
    ? [course.versionLabel ?? label, course.notice].filter(value => typeof value === 'string' && value).join(' · ')
    : `${label}不可用：${course?.reason ?? '本机课包未就绪'}。`;
  return {
    sceneCount: new Set(courses.filter(course => course.available && course.id !== 'surprise-party-draft').map(course => course.sceneId ?? course.id)).size,
    oralDisabled: blocked || !oral?.available,
    oralNotice: notice(oral, '和妈妈通话')
  };
}

export function taskTitle(session, fallback) {
  const title = session?.taskView?.titleZh;
  return typeof title === 'string' && title ? title : fallback;
}

export function helpRequest(session, kind, selectedTarget) {
  const goals = session?.taskView?.helpGoals ?? [];
  const target = goals.find(goal => goal.id === selectedTarget)?.id ?? goals[0]?.id;
  return session?.taskView && target ? { kind, target } : { kind };
}

export function renderTaskView(elements, session) {
  const task = session?.taskView;
  elements.card.hidden = !task;
  for (const [name, field] of [['context', 'contextZh'], ['learnerRole', 'learnerRoleZh'], ['partnerRole', 'partnerRoleZh'], ['prerequisiteNote', 'prerequisiteNoteZh']]) {
    elements[name].textContent = typeof task?.[field] === 'string' ? task[field] : '';
  }
  if (task?.roleTransitionZh) elements.context.textContent = `${task.roleTransitionZh} ${task.contextZh}`;
  const document = elements.card.ownerDocument;
  const pending = (task?.pendingGoals ?? []).map(goal => {
    const item = document.createElement('li');
    item.textContent = goal.label;
    return item;
  });
  if (task && !pending.length) {
    const item = document.createElement('li');
    item.textContent = '本任务没有待办目标。';
    pending.push(item);
  }
  elements.pendingGoals.replaceChildren(...pending);
  const goals = task?.helpGoals ?? [];
  const signature = JSON.stringify([session?.id, task?.titleZh, goals.map(goal => goal.id).sort()]);
  const previous = renderedHelpTargets.get(elements.helpTarget);
  const selectedTarget = previous === signature ? elements.helpTarget.value : '';
  const options = goals.map(goal => {
    const option = document.createElement('option');
    option.value = goal.id;
    option.textContent = goal.label;
    return option;
  });
  elements.helpTarget.replaceChildren(...options);
  elements.helpTarget.value = goals.find(goal => goal.id === selectedTarget)?.id ?? goals[0]?.id ?? '';
  elements.helpTargetField.hidden = !task || !goals.length;
  if (task) renderedHelpTargets.set(elements.helpTarget, signature);
  else renderedHelpTargets.delete(elements.helpTarget);
}

export function applyPlaybackRate(player, value = 0.75) {
  const rate = PLAYBACK_RATES.includes(Number(value)) ? Number(value) : 0.75;
  player.preservesPitch = true;
  player.playbackRate = rate;
  return rate;
}

export function conversationScrollTop(previous, dimensions, sameSession) {
  const bottom = Math.max(0, dimensions.scrollHeight - dimensions.clientHeight);
  const following = previous.scrollHeight - previous.clientHeight - previous.scrollTop <= 32;
  return !sameSession || following ? bottom : Math.min(previous.scrollTop, bottom);
}

export function recoveryPresentation(session) {
  const response = session?.response;
  const system = response?.speaker === 'system';
  return { system, notice: system ? response.text ?? '' : response?.recovery?.notice ?? '' };
}


export function renderConversation(container, messages, sessionId, { createTranslation, renderKey = '', assistantLabel, userLabel } = {}) {
  const document = container.ownerDocument;
  const previousState = renderedConversations.get(container);
  const signature = JSON.stringify([messages, renderKey, assistantLabel, userLabel]);
  if (previousState?.sessionId === sessionId && previousState.signature === signature) return;
  const previous = { scrollTop: container.scrollTop, scrollHeight: container.scrollHeight, clientHeight: container.clientHeight };
  const items = messages.map(message => {
    const item = document.createElement('li');
    item.className = `conversation-message conversation-${['assistant', 'user'].includes(message.role) ? message.role : 'system'}`;
    const label = document.createElement('p');
    label.className = 'conversation-speaker';
    label.textContent = messageLabel(message, { assistantLabel, userLabel });
    const text = document.createElement('p');
    text.className = 'conversation-text';
    text.textContent = message.text;
    text.lang = /[\u3400-\u9fff]/u.test(message.text) ? 'zh-CN' : 'en';
    item.append(label, text);
    const translation = createTranslation?.(message, sessionId);
    if (translation) item.append(translation);
    return item;
  });
  container.replaceChildren(...items);
  container.scrollTop = conversationScrollTop(previous, container, previousState?.sessionId === sessionId);
  renderedConversations.set(container, { sessionId, signature });
}
