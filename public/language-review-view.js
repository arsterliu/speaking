const renderedReviews = new WeakMap();

export function renderLanguageReview(elements, session, { pending = false, audioBusy = false, audioItem = '', audioMessage = '', disabled = false, request, listen } = {}) {
  const allowed = session && session.status !== 'active' && !session.readOnly && session.endReason !== 'safety';
  elements.panel.hidden = !allowed;
  if (!allowed) return;
  const review = session.languageReview;
  elements.request.hidden = pending || Boolean(review);
  elements.request.disabled = disabled;
  elements.status.textContent = pending ? '聊天已经结束，正在整理值得学的一两点…'
    : review?.status === 'unavailable' ? '表达建议暂时没准备好，不影响这次练习的成果。'
      : !review ? '可以回顾刚才的表达，看看哪些地方能说得更清楚。'
        : !review.items?.length ? '这次没有要回顾的建议，和老师聊聊刚才的练习吧。'
          : '看看下面的表达。想试着再说一句也可以，不用重新录音。';
  elements.note.hidden = !review || review.status !== 'ready' || !review.items?.length;
  elements.note.textContent = `建议根据刚才的文字整理；自动识别可能有误，听错的内容可以忽略。${review?.partial ? '这次只回顾了最近的一部分表达。' : ''}`;
  elements.audioStatus.textContent = audioMessage;
  const document = elements.list.ownerDocument;
  const items = (review?.status === 'ready' ? review.items ?? [] : []).slice(0, 3);
  const signature = JSON.stringify(items);
  let state = renderedReviews.get(elements.list);
  if (!state || state.signature !== signature) {
    state = { signature, buttons: [], listen };
    const cards = items.map(item => {
      const card = document.createElement('li');
      card.className = 'language-review-card';
      const kind = document.createElement('p');
      kind.className = 'language-review-kind';
      kind.textContent = item.kind === 'correction' ? '试试这样说' : '这样说更自然';
      const originalLabel = document.createElement('p');
      originalLabel.className = 'muted';
      originalLabel.textContent = item.inputMode === 'audio' ? '刚才识别为（可能有误）' : '刚才的文字练习';
      const original = document.createElement('p');
      original.lang = 'en';
      original.className = 'language-review-original';
      original.textContent = item.original;
      const betterLabel = document.createElement('p');
      betterLabel.className = 'muted';
      betterLabel.textContent = '可以这样说';
      const better = document.createElement('p');
      better.lang = 'en';
      better.className = 'language-review-better';
      better.textContent = item.better;
      const explanation = document.createElement('p');
      explanation.textContent = item.explanationZh;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button secondary review-listen';
      button.addEventListener('click', () => state.listen?.(item.id));
      state.buttons.push({ id: item.id, button });
      card.append(kind, originalLabel, original, betterLabel, better, explanation, button);
      return card;
    });
    elements.list.replaceChildren(...cards);
    renderedReviews.set(elements.list, state);
  }
  state.listen = listen;
  for (const { id, button } of state.buttons) {
    button.textContent = audioBusy && audioItem === id ? '正在准备语音…' : '听听这句';
    button.disabled = disabled || audioBusy || pending;
  }
  elements.request.onclick = () => request?.();
}
