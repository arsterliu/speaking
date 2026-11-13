// Only product-owned copy reaches practice screens. Never render provider text.
export function practiceError(error, purpose='action') {
  const code=error?.code;
  if(error?.status===401)return '请重新登录，再接着练习。';
  if(error?.status===403)return '这次练习暂时无法继续，请返回练习列表，或请老师帮忙查看。';
  if(error?.status===404||['COURSE_ARCHIVED','SESSION_CLOSED','SESSION_EXPIRED'].includes(code))return '这次练习已无法继续，请返回练习列表查看。';
  if(['STALE_TURN','STALE_REQUEST','REVISION_CONFLICT','LEARNING_INTERRUPTED','PREVIEW_INTERRUPTED'].includes(code))return '练习进度可能已有变化，请先查看当前对话再继续。';
  if(['SESSION_BUSY','TURN_BUSY','REVIEW_BUSY'].includes(code))return '上一段对话还在准备，请稍等。';
  if(['INVALID_AUDIO','AUDIO_TOO_SHORT','AUDIO_TOO_LONG','AUDIO_TOO_LARGE'].includes(code))return '这段录音暂时无法使用，请重新录一段，最多 30 秒。';
  if(['SESSION_LIMIT','PREVIEW_LIMIT','SERVICE_LIMIT','SERVICE_BUDGET_EXCEEDED'].includes(code))return '本次练习暂时先到这里，请返回练习列表查看可用安排。';
  if(purpose==='help')return '老师的提示还没准备好，可以稍后再问，或先用快捷提示。';
  if(purpose==='review')return '本次表达建议还没准备好，已有的练习记录不受影响。';
  if(purpose==='record')return '录音暂时没准备好，请稍后再试。';
  if(purpose==='load')return '暂时无法打开这次练习，请稍后重新进入。';
  return '这次回应暂未确认，请稍等后查看当前对话，再继续练习。';
}
