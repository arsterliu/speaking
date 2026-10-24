async (page) => {
  const checks = [];
  const errors = [];
  const requests = [];
  const check = (name, passed) => { checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(name); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST' && /\/language-review(?:-audio)?$/u.test(new URL(request.url()).pathname)) requests.push(request.url()); });
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.qaLastPlaybackRate = this.playbackRate;
      return play.call(this);
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4174/');
  await page.evaluate(() => localStorage.removeItem('fruit-practice-session'));
  await page.reload();
  await page.locator('#choose-party-scene:enabled').waitFor();
  await page.locator('#choose-party-scene').click();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === 'Hello!');
  check('练习中不显示集中反馈', await page.locator('#language-review').isHidden());
  const read = () => page.evaluate(async () => {
    const id = localStorage.getItem('fruit-practice-session');
    const response = await fetch(`/api/sessions/${id}`);
    const record = await response.json();
    return { revision: record.revision, status: record.status, endReason: record.endReason, goals: record.completedGoals?.length,
      review: record.languageReview, reviewUsage: record.usage.filter(item => item.qaReview).map(item => item.stage) };
  });
  async function submit(text) {
    const before = await read();
    await page.waitForFunction(() => !document.getElementById('debug-text').disabled);
    await page.evaluate(text => {
      document.getElementById('debug-text').value = text;
      document.getElementById('debug-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }, text);
    await page.waitForFunction(() => !document.getElementById('debug-text').value);
    const after = await read();
    check(`提交完成 ${text}`, after.revision === before.revision + 1);
    return after;
  }
  await submit('Where is you? Oh no, got wrong. Where are you?');
  await submit('What is your friend doing?');
  await submit('Could you invite your friends home?');
  check('没有逐轮表达复核费用', (await read()).reviewUsage.length === 0);
  await page.locator('[data-playback-rate="0.5"]').click();
  const completed = await submit('We can make a party together.');
  check('先确认实际任务完成', completed.status === 'completed' && completed.endReason === 'task_complete' && completed.goals === 4);
  check('完成提示不等待语言建议', await page.locator('#result-title').textContent() === '你完成了这次聊天任务！');
  await page.locator('.language-review-card').waitFor();
  check('只留下可靠建议', await page.locator('.language-review-card').count() === 1);
  check('可理解搭配标成更自然而非错误', await page.locator('.language-review-kind').textContent() === '这样说更自然');
  check('已自行纠正及单数正确表达不批评', !/Where is you|friend doing/u.test(await page.locator('#language-review-list').textContent()));
  check('英文建议保留原意', await page.locator('.language-review-better').textContent() === 'We can have a party together.');
  check('无自动纠正语音', !(await read()).reviewUsage.includes('tts'));
  check('不强制重新录音', /不用重新录音/u.test(await page.locator('#language-review-status').textContent()));
  const settled = await read();
  check('集中生成和复核各一次', JSON.stringify(settled.reviewUsage) === JSON.stringify(['generate', 'check']));
  check('反馈不改变成果或版本', settled.revision === completed.revision && settled.goals === completed.goals && settled.status === completed.status);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    check(`${width} 结束反馈无横向溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    check(`${width} 卡片内容在容器内`, await page.evaluate(() => {
      const card = document.querySelector('.language-review-card').getBoundingClientRect();
      return [...document.querySelector('.language-review-card').children].every(element => {
        const rect = element.getBoundingClientRect();
        return rect.left >= card.left - 1 && rect.right <= card.right + 1;
      });
    }));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#result-panel').screenshot({ path: 'output/playwright/end-review-party-mobile.png' });
  await page.locator('.review-listen').click();
  await page.waitForFunction(() => document.getElementById('language-review-audio-status').textContent.includes('听完'));
  check('点击才准备音频', (await read()).reviewUsage.filter(stage => stage === 'tts').length === 1);
  check('推荐语音沿用选择的 0.5 倍速', await page.evaluate(() => window.qaLastPlaybackRate === 0.5));
  await page.locator('.review-listen').click();
  await page.waitForFunction(() => document.getElementById('language-review-audio-status').textContent.includes('听完'));
  check('重听复用不再合成', (await read()).reviewUsage.filter(stage => stage === 'tts').length === 1);
  const oldCount = requests.length;
  await page.reload();
  await page.locator('#restore-button:enabled').waitFor();
  await page.locator('#restore-button').click();
  await page.locator('.language-review-card').waitFor();
  check('重新打开只读取已保存建议', requests.length === oldCount);
  await page.locator('#back-to-courses').click();
  await page.locator('#choose-scene:enabled').waitFor();
  await page.locator('#choose-scene').click();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === 'Do you like apples?');
  await submit('I likes apples.');
  await submit('No, I do not like bananas.');
  await submit('Do you like apples?');
  await submit('Do you like bananas?');
  const fruit = await submit('Apples.');
  check('第二场景同样确认完成', fruit.status === 'completed');
  await page.locator('.language-review-card').waitFor();
  check('真实语法错误单独标记', await page.locator('.language-review-kind').textContent() === '需要纠正');
  check('水果也使用通用原话建议', await page.locator('.language-review-better').textContent() === 'I like apples.');
  await page.locator('#result-panel').screenshot({ path: 'output/playwright/end-review-fruit-mobile.png' });
  await page.locator('#back-to-courses').click();
  await page.locator('#choose-scene:enabled').waitFor();
  await page.evaluate(async () => {
    const config = await (await fetch('/api/config')).json();
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': config.csrf };
    const session = await (await fetch('/api/practice/sessions', { method: 'POST', headers, body: JSON.stringify({ courseId: 'fruit-picnic' }) })).json();
    await fetch(`/api/sessions/${session.id}/turns`, { method: 'POST', headers, body: JSON.stringify({ revision: session.revision, requestId: crypto.randomUUID(), text: 'I likes apples.' }) });
    await fetch(`/api/sessions/${session.id}/stop`, { method: 'POST', headers, body: '{}' });
    localStorage.setItem('fruit-practice-session', session.id);
  });
  const beforeRestore = requests.length;
  await page.reload();
  await page.locator('#restore-button:enabled').waitFor();
  await page.locator('#restore-button').click();
  await page.locator('#language-review-request').waitFor();
  check('恢复旧记录不自动付费', requests.length === beforeRestore && !(await read()).review);
  await page.locator('#language-review-request').click();
  await page.locator('.language-review-card').waitFor();
  check('旧记录明确点击才能整理', requests.length === beforeRestore + 1);
  check('提前结束不伪称完成', await page.locator('#result-title').textContent() !== '你完成了这次聊天任务！');
  check('无页面异常', errors.length === 0);
  return { assertions: checks.length, failed: checks.filter(item => !item.passed), errors, paidCalls: 0,
    verification: 'fake-provider-and-silent-WAV-not-real-model-quality-or-spoken-TTS' };
}
