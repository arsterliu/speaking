export function renderPronunciation(elements, session, { capability, audioAvailable = false, disabled = false, pending = false, message = '', assess = () => {} } = {}) {
  const { panel, note, consent, consentLabel, request, status, result, costs } = elements;
  panel.hidden = !session || session.provider !== 'live' || session.readOnly || session.endReason === 'safety';
  if (panel.hidden) return;
  const attempt = session.attempts?.at(-1);
  const ledger = session.pronunciationValidation;
  const entries = attempt?.inputMode === 'audio' ? ledger?.entries?.filter(item => item.attemptId === attempt.id) ?? [] : [];
  const provider = capability?.provider ?? entries.at(-1)?.provider;
  const sampleKey = `${session.id}:${attempt?.id ?? ''}:${provider ?? ''}`;
  const latest = entries.findLast(item => item.provider === provider);
  const modeOf = item => item?.identity?.mode === 'sentence' ? 'sentence' : 'unscripted';
  if (elements.mode.dataset.sampleKey !== sampleKey) {
    elements.mode.dataset.sampleKey = sampleKey;
    elements.mode.value = latest ? modeOf(latest) : capability?.mode ?? (provider === 'tencent' ? 'sentence' : 'unscripted');
    consent.checked = false;
  }
  if (elements.mode.dataset.confirmedMode !== elements.mode.value) {
    elements.mode.dataset.confirmedMode = elements.mode.value;
    consent.checked = false;
  }
  const sentence = provider === 'tencent' && elements.mode.value === 'sentence';
  const entry = entries.findLast(item => item.provider === provider && modeOf(item) === (sentence ? 'sentence' : 'unscripted'));
  elements.modeGroup.hidden = provider !== 'tencent';
  elements.mode.disabled = disabled || pending;
  elements.modeHint.textContent = audioAvailable
    ? '默认使用句子评测，先核对百炼转写；自由说仅供对照验证。两种模式可复用同段录音，需分别确认并预留费用。切换不会发送；继续对话或刷新后不再保留这段录音。'
    : '切换可查看已保存的各模式结果；需要在新录音后才能进行同一段录音的对照。';
  let referenceValid = true;
  if (elements.referenceGroup) elements.referenceGroup.hidden = !sentence;
  if (sentence) {
    const { reference, referenceHint } = elements;
    if (reference.dataset.sampleKey !== sampleKey) {
      reference.dataset.sampleKey = sampleKey;
      reference.value = entry?.referenceText ?? attempt?.transcript ?? '';
      consent.checked = false;
    }
    if (entry) reference.value = entry.referenceText ?? '';
    const plain = reference.value.replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"').trim().replace(/\s+/gu, ' ');
    const count = (plain.match(/[A-Za-z]+(?:['-][A-Za-z]+)*/gu) ?? []).length;
    referenceValid = /^[A-Za-z .,!?;:'"()-]+$/u.test(plain) && count >= 1 && count <= 30 && reference.value.length <= 1000;
    reference.disabled = disabled || pending || !audioAvailable || Boolean(entry);
    referenceHint.textContent = entry ? '本次句子评测使用上方确认文本，不是独立语音转写。'
      : count > 30 ? `共 ${count} 个英文单词，超过腾讯句子评测的 30 词上限，本段暂不能进行句子评测。百炼转写和正常对话不受此限制；请保留完整原话，不要删词迁就上限。`
      : referenceValid ? `共 ${count} 个英文单词；腾讯句子评测最多支持 30 词，不影响百炼转写和正常对话。请保留实际原话；修改仅用于发音评测，不改动对话记录。`
      : '请填写刚才实际说的话。腾讯句子评测支持 1～30 个英文单词，不支持中文、评测指令或音素标注；此限制不影响百炼转写和正常对话。';
  }
  if (elements.consentText) elements.consentText.textContent = sentence
    ? '确认上方文本与刚才实际说话一致、录音为自愿成人录音，同意将录音和确认文本发送给腾讯云评测，并了解会产生评测用量。'
    : '确认刚才是自愿成人录音，同意将这段录音发送给所选发音评测服务，并了解会产生评测用量。';
  const label = provider === 'azure' ? 'Azure' : '腾讯云新版';
  const currency = ledger?.currency ?? capability?.currency;
  note.textContent = capability?.ready
    ? `仅供成人验证。将刚才这段录音${sentence ? '及确认文本' : ''}发送到${label}${sentence ? '句子模式' : '自由说模式'}，每段至多 30 秒；每次费用预留 ${capability.reservation} ${capability.currency}，本次预算 ${capability.budget} ${capability.currency}。不影响任务完成，分数不代表教师诊断。`
    : capability?.message ?? '发音评测尚未配置，请检查本机配置并重启服务。';
  costs.textContent = ledger ? `本次评测已预留 ${ledger.reservedAmount} ${currency}；实际扣费未知，需核对供应商账单。` : '';
  costs.hidden = !ledger;
  consentLabel.hidden = Boolean(entry);
  consent.disabled = disabled || pending || !audioAvailable || !capability?.ready || Boolean(entry);
  request.hidden = Boolean(entry);
  request.disabled = disabled || pending || !audioAvailable || !capability?.ready || !consent.checked || !referenceValid;
  request.textContent = pending ? '正在评测这段录音…' : sentence ? '按确认文本评测刚才这段' : '自由说评测刚才这段';
  request.onclick = assess;
  status.textContent = pending ? '发音评测正在处理，可以结束练习取消等待。'
    : message || (entry?.status === 'failed' ? entry.message
      : entry?.status === 'submitted' ? '这段评测尚未确认，费用未知；不会自动重新发送。'
      : entry?.result?.status === 'unassessable' ? '这段没有可靠评测结果，不记为零分，也不影响任务成果。'
      : entry?.result?.status === 'assessed' ? sentence ? `已完成${label}句子评测。词项按确认文本对齐，分数仍需结合实际录音判断。` : `已完成${label}自由说评测。识别可能有误，请结合实际录音判断。`
      : !capability?.ready ? '补齐评测配置后再验证。'
      : audioAvailable ? sentence ? '先核对百炼转写，再勾选文本与发送确认，评测刚才这段录音。' : '勾选下面的发送确认，再评测刚才这段录音。'
      : attempt?.inputMode === 'audio' ? '本页已不保留刚才的录音，可以在下一段录音后验证；已有评测结果仍保留在记录中。'
      : '在场景中正常录音，说完后即可评测，无需上传文件。');
  result.replaceChildren();
  if (entry?.result?.status !== 'assessed') return;
  const document = result.ownerDocument;
  for (const segment of entry.result.segments) {
    const card = document.createElement('div');
    card.className = 'pronunciation-segment';
    const text = document.createElement('p');
    text.textContent = `${sentence ? '句子评测词项（按确认文本对齐）' : '评测服务识别'}：${segment.text}`;
    text.lang = 'en';
    const score = document.createElement('p');
    score.textContent = `发音准确度 ${segment.accuracy.toFixed(1)} / 100 · 流畅度 ${segment.fluency.toFixed(1)} / 100`;
    const words = document.createElement('ul');
    words.className = 'pronunciation-words';
    for (const word of segment.words) {
      const item = document.createElement('li');
      const problem = { Omission: '缺少词', Insertion: '新增词', Mispronunciation: '供应商标记为错读' }[word.errorType];
      item.textContent = `${word.word}：${word.accuracy == null ? '未评分' : word.accuracy.toFixed(1)}${problem ? `（${problem}）` : ''}`;
      words.append(item);
    }
    const limitation = document.createElement('p');
    limitation.className = 'muted';
    limitation.textContent = provider === 'tencent' ? `流畅度由供应商 0～1 映射为 0～100，不能与其他服务分数直接比较。${sentence ? '本页显示整体与词级分数，按确认文本对齐，不表示语音识别已验证正确。' : '词级时间和音素未提供时，不能据此定位具体错音。'}` : '不同供应商的分数不能直接比较。';
    card.append(text, score, words, limitation);
    result.append(card);
  }
}
