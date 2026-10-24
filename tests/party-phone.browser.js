async (page) => {
  const checks = [];
  const errors = [];
  const check = (name, passed) => { checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(name); };
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4174/');
  await page.locator('#choose-party-scene:enabled').waitFor();
  await page.locator('#choose-party-scene').click();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === 'Hello!');
  check('电话开场', await page.locator('#response-text').textContent() === 'Hello!');
  check('稳定角色提示', /Max.*妈妈.*通电话/u.test(await page.locator('#picturebook-caption').textContent()));
  check('不误用爸爸图', !(await page.locator('#picturebook-art').getAttribute('src')).includes('party-call'));
  check('妈妈标签可见', await page.locator('#response-speaker').isVisible() && await page.locator('#response-speaker').textContent() === '妈妈');
  check('女孩头像不冒充妈妈', !await page.locator('#picturebook-companion').isVisible());
  check('学生页面不出现热身入口', !await page.locator('#choose-party-warmup').isVisible());
  await page.locator('#response-chinese button').click();
  await page.waitForFunction(() => document.getElementById('response-chinese').textContent.includes('你好'));
  check('中文可用', /你好/u.test(await page.locator('#response-chinese').textContent()));
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => {
      const response = document.getElementById('response-text').getBoundingClientRect();
      const row = document.querySelector('.audio-row').getBoundingClientRect();
      const chinese = document.querySelector('#response-chinese .chinese-reference-text').getBoundingClientRect();
      return { overflow: document.documentElement.scrollWidth > innerWidth + 1, aligned: Math.abs(response.left - row.left) < 1,
        chineseContained: chinese.left >= row.left - 1 && chinese.right <= row.right + 1 };
    });
    check(`${width} 无横向溢出`, !layout.overflow);
    check(`${width} 移除头像空位后对齐`, layout.aligned);
    check(`${width} 中文在卡片内`, layout.chineseContained);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'artifacts/browser/party-phone-mobile.png', fullPage: true });
  await page.waitForFunction(() => !document.getElementById('child-help').disabled);
  await page.locator('#child-help').click();
  await page.waitForFunction(() => document.getElementById('response-speaker').textContent === '小提示');
  check('帮助不冒充妈妈台词', await page.locator('#response-speaker').textContent() === '小提示');
  check('帮助不改变通话身份', /Max.*妈妈/u.test(await page.locator('#picturebook-caption').textContent()));
  async function submit(text) {
    const result = await page.evaluate(async text => {
      const config = await (await fetch('/api/config')).json();
      const id = localStorage.getItem('fruit-practice-session');
      const session = await (await fetch(`/api/sessions/${id}`)).json();
      const response = await fetch(`/api/sessions/${id}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': config.csrf },
        body: JSON.stringify({ text, revision: session.revision, requestId: crypto.randomUUID() }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.code ?? 'QA turn failed');
      return { text: body.response.text, status: body.status, goals: body.completedGoals.length };
    }, text);
    await page.waitForFunction(() => !document.getElementById('sync-button').disabled);
    await page.evaluate(() => document.getElementById('sync-button').click());
    await page.waitForFunction(expected => document.getElementById('response-text').textContent === expected, result.text);
    return result;
  }
  const turns = [
    ['Where are you?', "I'm at work.", 1],
    ['What are your friends doing?', 'My friends are having a party for me.', 2],
    ['Mum, invite your friends home.', 'Okay!', 3],
    ['Where are you?', "I'm at work.", 3],
    ['We can all have one big party.', 'Great! One big party!', 4]
  ];
  for (const [text, expected, goals] of turns) {
    const result = await submit(text);
    check(`承接 ${text}`, result.text === expected && result.goals === goals);
    check(`角色不变 ${goals}`, await page.locator('#response-speaker').textContent() === '妈妈');
  }
  check('最后完成', /结束/u.test(await page.locator('#picturebook-caption').textContent()));
  await page.locator('#conversation-title').click();
  const labels = await page.locator('.conversation-speaker').allTextContents();
  check('历史区分妈妈和 Max', labels.includes('妈妈') && labels.some(label => label.startsWith('Max ·')));
  check('历史帮助独立标注', labels.includes('小提示'));
  await page.goto('http://127.0.0.1:4174/manage');
  if (!await page.locator('#choose-party-warmup').isVisible()) await page.locator('#management-preview > summary').click();
  await page.locator('#choose-party-warmup:enabled').waitFor();
  await page.locator('#choose-party-warmup').click();
  await page.locator('#start-button:enabled').waitFor();
  await page.locator('#start-button').click();
  await page.waitForFunction(() => document.getElementById('response-text').textContent === 'What is Dad doing?');
  check('管理页可独立进入热身', await page.locator('#response-text').textContent() === 'What is Dad doing?');
  check('无页面错误', errors.length === 0);
  return { assertions: checks.length, failed: checks.filter(item => !item.passed), errors, paidCalls: 0, verification: 'isolated-fake-provider-not-real-ASR-or-model' };
}
