export function messageLabel(message, { assistantLabel = '练习伙伴', userLabel = '我', student = false } = {}) {
  const writtenLabel = student ? '打字练习' : '文字调试，不计入口语成果';
  if (message.role !== 'system' && message.dialogue?.speakerRoleZh) {
    const label = message.dialogue.addresseeRoleZh ? `${message.dialogue.speakerRoleZh} → ${message.dialogue.addresseeRoleZh}` : message.dialogue.speakerRoleZh;
    return message.role === 'user' ? `${label} · ${message.inputMode === 'audio' ? '自动识别，可能有误' : writtenLabel}` : label;
  }
  if (message.role === 'assistant') return assistantLabel === '妈妈' && message.kind === 'help' ? '小提示' : assistantLabel;
  if (message.role === 'system') return message.kind === 'recovery' ? '练习提示' : '操作记录';
  return message.inputMode === 'audio' ? `${userLabel} · 自动识别，可能有误` : `${userLabel} · ${writtenLabel}`;
}
