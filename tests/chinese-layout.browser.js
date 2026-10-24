async (page) => {
  const checks = [];
  const errors = [];
  const apiRequests = [];
  const check = (name, passed) => { checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(name); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
  await page.route('**/app.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.route('**/api/**', route => route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4173/');
  await page.evaluate(async () => {
    const { createChineseView } = await import('/chinese-view.js');
    const byId = id => document.getElementById(id);
    document.body.dataset.hasSession = 'true';
    document.body.dataset.hasHistory = 'true';
    byId('scene-page').hidden = true;
    byId('workspace').hidden = false;
    byId('picturebook-scene').hidden = false;
    byId('picturebook-art').src = '/assets/picturebook/party-call.png';
    byId('picturebook-title').textContent = '生日派对';
    byId('picturebook-subtitle').textContent = '说说爸爸在做什么';
    byId('picturebook-caption').textContent = '爸爸正在给妈妈打电话。';
    byId('response-text').textContent = 'What is Dad doing?';
    const response = document.querySelector('.response-card');
    document.querySelector('.audio-row').append(byId('response-chinese'), byId('audio-status'));
    response.prepend(byId('picturebook-companion'));
    byId('practice-controls').append(response, document.querySelector('.playback-settings'), byId('speaking-controls'));
    byId('replay-button').disabled = false;
    byId('record-label').textContent = '轮到你啦';
    byId('audio-status').textContent = '播放完毕，可以开口啦';
    window.__layoutTranslation = { mode: 'normal', text: '爸爸正在做什么？' };
    window.__resetChineseLayout = () => {
      const view = createChineseView({ document, canRequest: () => true, requestTranslation: async (id, messageId) => {
        if (window.__layoutTranslation.mode === 'pending') await new Promise(resolve => { window.__releaseLayoutTranslation = resolve; });
        if (window.__layoutTranslation.mode === 'error') throw new Error('layout-fixture-only');
        return { messageId, textZh: window.__layoutTranslation.text };
      } });
      view.setSession('layout-fixture', 0);
      view.renderCurrent(byId('response-chinese'), { id: 'question', role: 'assistant', text: 'What is Dad doing?' }, 'layout-fixture');
    };
    window.__resetChineseLayout();
  });
  const measure = () => page.evaluate(() => {
    const bounds = selector => { const box = document.querySelector(selector).getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width }; };
    return { row: bounds('.audio-row'), replay: bounds('#replay-button'), toggle: bounds('#response-chinese .chinese-toggle'), reference: bounds('#response-chinese .chinese-reference-text'), status: bounds('#audio-status'), english: bounds('#response-text') };
  });
  const validate = async (name, expanded) => {
    const layout = await measure();
    check(`${name}两个按钮保持同一行`, Math.abs(layout.replay.top - layout.toggle.top) < 1);
    check(`${name}按钮互不重叠`, layout.replay.right <= layout.toggle.left + 1);
    if (expanded) {
      check(`${name}中文位于按钮下方`, layout.reference.top >= Math.max(layout.replay.bottom, layout.toggle.bottom) - 1);
      check(`${name}中文完整留在操作区内`, layout.reference.left >= layout.row.left - 1 && layout.reference.right <= layout.row.right + 1);
      check(`${name}播放提示位于中文下方`, layout.status.top >= layout.reference.bottom - 1);
    }
    check(`${name}英文仍可见`, await page.locator('#response-text').isVisible());
    check(`${name}页面无水平溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    return layout;
  };
  await page.locator('#response-chinese .chinese-toggle').click();
  await page.getByText('中文参考：爸爸正在做什么？', { exact: true }).waitFor();
  await page.screenshot({ path: 'artifacts/private/chinese-layout-current.png', fullPage: true });
  const initial = await measure();
  if (Math.abs(initial.replay.top - initial.toggle.top) >= 1 || initial.reference.left < initial.row.left - 1) throw new Error(`中文展开错位：${JSON.stringify(initial)}`);
  for (const width of [320, 390, 480, 552, 720, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    await validate(`${width}展开`, true);
    await page.locator('#response-chinese .chinese-toggle').click();
    await validate(`${width}收起`, false);
    await page.locator('#response-chinese .chinese-toggle').click();
    await validate(`${width}再次展开`, true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { window.__layoutTranslation = { mode: 'pending', text: '爸爸正在做什么？' }; window.__resetChineseLayout(); });
  await page.locator('#response-chinese .chinese-toggle').click();
  await page.getByText('正在准备中文…', { exact: true }).waitFor();
  await validate('加载状态', true);
  await page.evaluate(() => window.__releaseLayoutTranslation());
  await page.getByText('中文参考：爸爸正在做什么？', { exact: true }).waitFor();
  await page.evaluate(() => { window.__layoutTranslation = { mode: 'error', text: '' }; window.__resetChineseLayout(); });
  await page.locator('#response-chinese .chinese-toggle').click();
  await page.getByRole('button', { name: '重新看中文' }).waitFor();
  await validate('失败状态', true);
  await page.evaluate(() => { window.__layoutTranslation = { mode: 'normal', text: '爸爸正在给妈妈打电话。这是中文参考，可以先看懂，再试着用自己的话说。'.repeat(20) }; window.__resetChineseLayout(); });
  await page.locator('#response-chinese .chinese-toggle').click();
  await page.waitForFunction(() => document.querySelector('#response-chinese .chinese-reference-text').textContent.startsWith('中文参考：'));
  await validate('长中文', true);
  await page.locator('.response-card').screenshot({ path: 'artifacts/private/chinese-layout-long.png' });
  await page.evaluate(() => { window.__layoutTranslation = { mode: 'normal', text: '爸爸正在做什么？' }; window.__resetChineseLayout(); });
  await page.locator('#response-chinese .chinese-toggle').click();
  await page.getByText('中文参考：爸爸正在做什么？', { exact: true }).waitFor();
  await page.screenshot({ path: 'artifacts/private/chinese-layout-current.png', fullPage: true });
  check('没有触发真实接口或模型调用', apiRequests.length === 0);
  check('没有脚本异常', errors.length === 0);
  return { checks, errors, apiRequests: apiRequests.length, note: '使用真实 HTML、CSS 与中文组件，仅翻译回调为本地替身，不是语音质量验证。' };
}
