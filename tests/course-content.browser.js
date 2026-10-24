async (page) => {
  const checks = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const check = (name, passed) => { checks.push({ name, passed: Boolean(passed) }); if (!passed) throw new Error(name); };
  const activity = page.locator('.course-review-activity');
  await activity.waitFor();
  check('三个目标各自具有范本和三级提示', await activity.locator('.course-review-goal').count() === 3 && await activity.locator('.course-help-table').count() === 3);
  const location = activity.locator('.course-review-goal').filter({ has: page.getByRole('heading', { name: '问位置', exact: true }) });
  check('问位置的学生与伙伴范本分开', (await location.innerText()).includes('学生表达范本：Where are you?') && (await location.innerText()).includes("伙伴回应范本：I'm in the classroom."));
  const help = location.getByText('任务说明与三级帮助', { exact: true });
  if (!await location.locator('details').evaluate(element => element.open)) await help.click();
  const rows = await location.locator('tbody tr').allTextContents();
  check('关键词、句首、完整示范对应当前目标', rows[0].includes('where') && rows[1].includes('Where are...') && rows[2].includes('Where are you?'));
  check('通用服务异常文本未混入课程范本', !(await activity.innerText()).includes('刚才的服务没有完成'));
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    check(`${width} 宽度无横向溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (width !== 320) await activity.screenshot({ path: `output/playwright/course-content-review-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  check('页面执行无异常', errors.length === 0);
  return { assertions: checks.length, checks, errors, verification: 'disposable-synthetic-course-no-paid-model' };
}
