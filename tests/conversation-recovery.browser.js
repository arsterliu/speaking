async (page) => {
  const checks = [];
  const errors = [];
  const check = (name, passed) => { checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(name); };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const source = context.createOscillator();
      const destination = context.createMediaStreamDestination();
      source.connect(destination);
      source.start();
      destination.stream.getTracks().forEach(track => track.addEventListener('ended', () => { source.stop(); context.close(); }));
      return destination.stream;
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4174/');
  await page.evaluate(() => localStorage.removeItem('fruit-practice-session'));
  await page.reload();
  await page.locator('#choose-party-scene:enabled').waitFor();
  await page.locator('#choose-party-scene').click();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === 'Hello!');
  async function submit(text) {
    const result = await page.evaluate(async text => {
      const config = await (await fetch('/api/config')).json();
      const id = localStorage.getItem('fruit-practice-session');
      const session = await (await fetch(`/api/sessions/${id}`)).json();
      const response = await fetch(`/api/sessions/${id}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': config.csrf },
        body: JSON.stringify({ text, revision: session.revision, requestId: crypto.randomUUID() }) });
      if (!response.ok) throw new Error('QA submission failed');
      const updated = await response.json();
      return { revision: updated.revision, text: updated.response.text, recovery: updated.response.recovery?.kind, goals: updated.completedGoals.length };
    }, text);
    await page.waitForFunction(() => !document.getElementById('sync-button').disabled);
    await page.evaluate(() => document.getElementById('sync-button').click());
    await page.waitForFunction(text => document.getElementById('response-text').textContent === text, result.text);
    return result;
  }
  let result = await submit('qa unclear');
  check('不明确时伙伴请求换种说法', result.recovery === 'meaning_unclear' && result.text === 'Could you say that another way?');
  check('保持妈妈角色', await page.locator('#response-speaker').textContent() === '妈妈');
  check('不显示工程拒绝话术', !/不太确定|提示或跳过/u.test(await page.locator('#response-text').textContent()));
  result = await submit('qa understood');
  check('听懂但非目标不强迫重说', result.recovery === 'conversation' && result.text === "I'm listening." && result.goals === 0);
  check('明确含义仍显示妈妈对话', await page.locator('.response-card').isVisible() && await page.locator('#recovery-notice').isHidden());
  result = await submit('qa service');
  check('服务错误独立提示', result.recovery === 'service_error' && await page.locator('#recovery-notice').isVisible());
  check('不冒充妈妈也不播放错误语音', await page.locator('.response-card').isHidden() && await page.locator('#play-button').isDisabled());
  check('错误不完成目标', result.goals === 0);
  await page.locator('#record-button:enabled').waitFor();
  check('系统错误后麦克风仍可用', await page.locator('#record-button').isEnabled());
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    check(`${width} 系统提示不溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'artifacts/browser/conversation-recovery-system-mobile.png', fullPage: true });
  await page.locator('#conversation-title').click();
  check('系统历史标成练习提示', (await page.locator('.conversation-system .conversation-speaker').allTextContents()).includes('练习提示'));
  await page.locator('#conversation-title').click();
  async function recordArtificialAudio() {
    await page.locator('#record-button:enabled').waitFor();
    await page.locator('#record-button').click();
    await page.waitForFunction(() => document.getElementById('record-label').textContent === '我说完了');
    await page.waitForTimeout(400);
    await page.locator('#record-button').click();
    await page.locator('#record-button:enabled').waitFor();
  }
  await recordArtificialAudio();
  await page.waitForFunction(() => document.getElementById('recovery-notice').textContent.includes('没有识别出'));
  check('空识别单独解释不算答错', /不算答错/u.test(await page.locator('#recovery-notice').textContent()));
  check('识别失败后仍可再次录音', await page.locator('#record-button').isEnabled());
  await recordArtificialAudio();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === "I'm at work.");
  check('重新录音成功回到妈妈角色', await page.locator('#response-speaker').textContent() === '妈妈' && await page.locator('.response-card').isVisible());
  check('成功后清除错误提示', await page.locator('#recovery-notice').isHidden());
  check('恢复成功仍只有实际目标证据', (await submit('Invite your friends.')).goals === 1);
  check('缺失信息只追问地点', /Home or work\?/u.test(await page.locator('#response-text').textContent()));
  await page.screenshot({ path: 'artifacts/browser/conversation-recovery-dialog-mobile.png', fullPage: true });
  check('后续补全不自动完成全部任务', (await submit('Home.')).goals === 2);
  check('无页面错误', errors.length === 0);
  return { assertions: checks.length, failed: checks.filter(item => !item.passed), errors, paidCalls: 0, verification: 'artificial-audio-and-fake-provider-not-real-ASR' };
}
