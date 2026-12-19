const HELP_LABELS = { focus: '看看还差什么', instruction: '用中文讲讲任务', keyword: '给我一个关键词', starter: '帮我开个头', example: '听一个完整示范' };
const CHOICE_LABELS = { apples: 'Apples', bananas: 'Bananas', none: 'No shared fruit' };

function message(id, role, kind, text, revision, occurredAt, inputMode, dialogue) {
  const roles = dialogue && Object.fromEntries(['speakerRoleId','speakerRoleZh','addresseeRoleId','addresseeRoleZh'].filter(key => typeof dialogue[key] === 'string').map(key => [key, dialogue[key]]));
  return { id, role, kind, text, revision, occurredAt, ...(inputMode ? { inputMode } : {}), ...(roles ? {dialogue: roles} : {}) };
}

export function conversationOf(session) {
  if (Array.isArray(session.conversation)) return {
    messages: session.conversation.map(item => message(item.id, item.role, item.kind, item.text, item.revision, item.occurredAt, item.inputMode, item.dialogue)),
    incomplete: session.conversationIncomplete === true
  };
  const messages = [];
  for (const [index, attempt] of (session.attempts ?? []).entries()) {
    const revision = attempt.response?.revision;
    const id = `legacy-${attempt.id ?? index}`;
    if (typeof attempt.transcript === 'string' && attempt.transcript) messages.push(message(`${id}-user`, 'user', 'submit', attempt.transcript, revision, attempt.occurredAt, attempt.inputMode, attempt.dialogue));
    if (typeof attempt.response?.text === 'string' && attempt.response.text) messages.push(message(`${id}-assistant`, 'assistant', 'submit', attempt.response.text, revision, attempt.occurredAt, undefined, attempt.response.dialogue));
  }
  const lastMessage = messages.at(-1);
  const currentRecorded = lastMessage?.role === 'assistant' && lastMessage.revision === session.revision && lastMessage.text === session.response?.text;
  if (typeof session.response?.text === 'string' && session.response.text && !currentRecorded) {
    messages.push(message(`legacy-current-${session.revision}`, 'assistant', 'restored', session.response.text, session.revision, undefined, undefined, session.response.dialogue));
  }
  return { messages, incomplete: true };
}

export function seedConversation(session) {
  const { messages, incomplete } = conversationOf(session);
  session.conversation = messages;
  session.conversationIncomplete = incomplete;
}

export function appendConversation(session, kind, input, timestamp) {
  const revision = session.revision;
  const add = (role, text, inputMode, messageKind = kind, dialogue) => session.conversation.push(message(`${revision}-${role}`, role, messageKind, text, revision, timestamp, inputMode, dialogue));
  if (kind === 'submit') {
    const attempt = session.attempts.at(-1);
    if (attempt?.transcript) add('user', attempt.transcript, attempt.inputMode, kind, attempt.dialogue);
    else add('system', attempt?.technicalError==='PREVIEW_LIMIT'?'本次录音因演练额度耗尽未能识别，已有进度保留。':'这次录音未获得可用转写，可以重新尝试。');
  } else if (kind === 'help') add('system', input.kind==='voice'?`语音求助：${session.helpHistory.at(-1)?.question??'请帮帮我'}`:`查看帮助：${HELP_LABELS[input.kind]??'任务提示'}`);
  else if (kind === 'skip') add('system', '跳过这一步');
  else if (kind === 'decide') add('system', `按钮选择：${CHOICE_LABELS[input.choice]}`);
  else if (kind === 'stop') add('system', '结束本次练习');
  if (typeof session.response?.text === 'string' && session.response.text) {
    if (session.response.speaker === 'system') session.conversation.push(message(`${revision}-recovery`, 'system', 'recovery', session.response.text, revision, timestamp));
    else if(session.response.dialogueTurns?.length)for(const [index,turn]of session.response.dialogueTurns.entries())session.conversation.push(message(`${revision}-assistant-${index}`, 'assistant',kind,turn.text,revision,timestamp,undefined,turn.dialogue));
    else add('assistant', session.response.text, undefined, kind, session.response.dialogue);
  }
  if (session.response?.recovery?.notice) session.conversation.push(message(`${revision}-recovery-notice`, 'system', 'recovery', session.response.recovery.notice, revision, timestamp));
}
