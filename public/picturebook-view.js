export function picturebookPresentation(session, course) {
  const party = course?.sceneId === 'surprise-party';
  const fruit = course?.sceneId === 'fruit-picnic' || session?.courseId === 'fruit-picnic';
  const describing = session?.taskView?.taskType === 'describe' || ['g-describe', 'describe'].includes(session?.step);
  const calling = party && session?.status === 'active' && ['surprise-party-oral-v1', 'surprise-party-warmup-v1'].includes(session.courseId) && describing;
  const phone = party && session?.courseId === 'surprise-party-oral-v1' && !describing;
  return {
    visible: Boolean(session),
    compactInstruction: calling,
    title: party ? '生日派对' : fruit ? '水果时光' : '一起聊聊',
    subtitle: session?.status === 'active' ? session.taskView?.titleZh ?? (fruit ? '和小橙聊聊' : '说说你的想法') : '这次聊天结束啦',
    image: party ? `/assets/picturebook/${calling ? 'party-call' : 'party-scene'}.png` : fruit ? '/assets/picturebook/fruit-scene.png' : '',
    caption: calling ? '爸爸正在给妈妈打电话。' : phone ? session.status === 'active' ? '你是 Max，正在和妈妈通电话。' : '你和妈妈的这通电话结束啦。' : party ? '我们一起，把故事接下去。' : fruit ? '和小伙伴一起，选一份喜欢的水果。' : '先听一听，再说说你的想法。',
    speaker: phone ? '妈妈' : party ? '故事练习伙伴' : '水果小伙伴',
    learner: phone ? 'Max' : '我',
    hideCompanion: phone,
    alt: calling ? '情境插画：爸爸在生日派对上打电话，女孩在旁边听。非教材原图。' : party ? '情境插画：生日蛋糕、礼物和鲜花。非教材原图。' : fruit ? '情境插画：苹果和香蕉小伙伴。' : ''
  };
}
