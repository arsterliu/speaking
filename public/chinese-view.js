export function createChineseView({ document, requestTranslation, canRequest, onBusyChange = () => {} }) {
  const cache = new Map();
  const rendered = new WeakMap();
  let sessionId = '';
  let revision;
  let generation = 0;
  let pending = null;

  function cancelPending() {
    generation += 1;
    pending?.controller.abort();
    pending = null;
    onBusyChange(false);
  }

  async function lookup(message, id) {
    const key = JSON.stringify([id, message.id, message.text]);
    if (id !== sessionId) throw new Error('stale session');
    if (cache.has(key)) return cache.get(key);
    if (pending?.key === key) return pending.promise;
    if (pending || !canRequest()) throw new Error('operation busy');
    const token = generation;
    const task = { key, controller: new AbortController() };
    pending = task;
    onBusyChange(true);
    task.promise = Promise.resolve().then(() => requestTranslation(id, message.id, task.controller.signal)).then(result => {
      if (task.controller.signal.aborted || token !== generation || id !== sessionId) throw new Error('cancelled');
      if (result?.messageId !== message.id || typeof result.textZh !== 'string' || !result.textZh.trim() || result.textZh.length > 1000) throw new Error('invalid translation');
      cache.set(key, result.textZh);
      return result.textZh;
    }).finally(() => {
      if (pending === task) { pending = null; onBusyChange(false); }
    });
    return task.promise;
  }

  function createControls(message, id) {
    if (!message || message.role !== 'assistant' || typeof message.text !== 'string' || !/[a-z]/iu.test(message.text) || /[\u3400-\u9fff]/u.test(message.text)) return null;
    const container = document.createElement('div');
    container.className = 'chinese-reference';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-button chinese-toggle';
    button.textContent = '看中文';
    button.setAttribute('aria-expanded', 'false');
    const reference = document.createElement('p');
    reference.className = 'chinese-reference-text';
    reference.lang = 'zh-CN';
    reference.hidden = true;
    reference.setAttribute('role', 'status');
    let state = 'closed';
    let sequence = 0;
    button.addEventListener('click', async () => {
      if (['open', 'loading'].includes(state)) {
        sequence += 1;
        state = 'closed';
        reference.hidden = true;
        button.textContent = '看中文';
        button.setAttribute('aria-expanded', 'false');
        return;
      }
      const token = ++sequence;
      state = 'loading';
      reference.hidden = false;
      reference.textContent = '正在准备中文…';
      button.textContent = '收起中文';
      button.setAttribute('aria-expanded', 'true');
      try {
        const textZh = await lookup(message, id);
        if (token !== sequence) return;
        state = 'open';
        reference.textContent = `中文参考：${textZh}`;
      } catch (error) {
        if (token !== sequence) return;
        state = 'error';
        reference.textContent = error.code === 'TRANSLATION_LIMIT' ? '这次先看到这里，已准备好的中文还可以看。' : canRequest() ? '中文暂时没准备好，可以再试一次。' : '先完成当前操作，再看中文。';
        button.textContent = '重新看中文';
      }
    });
    container.append(button, reference);
    return container;
  }

  return {
    get renderKey() { return generation; },
    setSession(id, nextRevision) {
      if (id === sessionId && nextRevision === revision) return;
      cancelPending();
      sessionId = id;
      revision = nextRevision;
      cache.clear();
    },
    cancelPending,
    createControls,
    renderCurrent(container, message, id) {
      const signature = JSON.stringify([generation, id, message?.id, message?.text]);
      if (rendered.get(container) === signature) return;
      const control = createControls(message, id);
      container.replaceChildren(...(control ? [control] : []));
      container.hidden = !control;
      rendered.set(container, signature);
    }
  };
}
