async (page) => {
  const checks = [];
  const errors = [];
  const settingsWrites = [];
  const check = (name, passed) => { checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(name); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().endsWith('/api/practice-settings') && request.method() === 'POST') settingsWrites.push(request.postDataJSON()); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4174/manage');
  await page.waitForFunction(() => document.getElementById('management-readiness').dataset.state === 'ready');
  check('就绪只有打开练习主动作', await page.locator('#save-settings').textContent() === '打开练习页');
  check('没有旧版、服务和回应开关', await page.locator('#choose-party-legacy,#manage-party-course,input[name="provider"],input[name="mode"],#management-advanced').count() === 0);
  const courses = await page.evaluate(async () => (await (await fetch('/api/config')).json()).courses.map(item => item.id));
  check('生产列表不含旧版', !courses.includes('surprise-party-draft'));
  await page.locator('#live-consent').uncheck();
  check('撤回操作有明确文案', await page.locator('#save-settings').textContent() === '暂停新练习');
  await page.locator('#save-settings').click();
  await page.waitForFunction(() => document.getElementById('management-readiness').dataset.state === 'consent' && document.getElementById('settings-status').textContent.startsWith('已保存'));
  check('撤回确实保存', settingsWrites.length === 1 && settingsWrites[0].consent === false);
  await page.reload();
  await page.waitForFunction(() => document.getElementById('management-readiness').dataset.state === 'consent');
  check('刷新后不自动勾选授权', !await page.locator('#live-consent').isChecked());
  await page.locator('#save-settings').click();
  check('未勾选就在原处解释', await page.locator('#consent-error').isVisible());
  check('未勾选不会写设置', settingsWrites.length === 1);
  check('解释后聚焦确认框', await page.locator('#live-consent').evaluate(element => element === document.activeElement));
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    check(`${width} 配置页不横向溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'artifacts/browser/single-practice-management-mobile.png', fullPage: true });
  await page.locator('#live-consent').check();
  await page.waitForFunction(() => document.getElementById('management-readiness').dataset.state === 'unsaved');
  check('勾选本身不当成保存', settingsWrites.length === 1);
  await page.locator('#save-settings').click();
  await page.waitForFunction(() => document.getElementById('management-readiness').dataset.state === 'ready');
  check('只提交当前真实动态设置', settingsWrites.length === 2 && settingsWrites[1].provider === 'live' && settingsWrites[1].mode === 'dynamic' && settingsWrites[1].partyCourseId === 'surprise-party-oral-v1' && settingsWrites[1].consent === true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'artifacts/browser/single-practice-management-desktop.png', fullPage: true });
  await page.locator('#save-settings').click();
  await page.waitForURL('http://127.0.0.1:4174/');
  check('就绪主动作进入练习，不重复保存', settingsWrites.length === 2);
  await page.locator('#choose-party-scene:enabled').waitFor();
  await page.locator('#choose-party-scene').click();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === 'Hello!');
  const session = await page.evaluate(async () => {
    const id = localStorage.getItem('fruit-practice-session');
    const value = await (await fetch(`/api/sessions/${id}`)).json();
    return { courseId: value.courseId, provider: value.provider, mode: value.mode };
  });
  check('选课直接进入当前真实动态', session.courseId === 'surprise-party-oral-v1' && session.provider === 'live' && session.mode === 'dynamic');
  check('固定音频仍可复用', await page.locator('#replay-button').isEnabled());
  check('无页面错误', errors.length === 0);
  return { assertions: checks.length, failed: checks.filter(item => !item.passed), errors, paidCalls: 0, verification: 'isolated-fake-provider-not-real-ASR-or-model' };
}
