// Run from the repository root with playwright-cli run-code --filename=tests/rehearsal-menu.browser.js
async page => {
  const labels=['验证总览','表达建议','目标证据','语音反馈','完整对话'];
  await page.setContent(`<!doctype html><html lang="zh-CN"><body>
    <dialog class="authoring-simulation">
      <header class="simulation-header">
        <div><div class="simulation-title-line"><h2>家访小主人与小客人</h2></div>
          <div class="simulation-coverage" data-state="passed">
            <strong>本次验证已通过</strong><p class="simulation-progress">13 / 13 已达成</p>
            <details class="simulation-check-details" open><summary>检查详情</summary>
              <div class="simulation-checks">
                ${['对话目标 · 13 / 13 已达成','语音识别 · 已验证','伙伴语音 · 已生成','发音反馈 · 已验证']
                  .map(t=>'<span class="simulation-check is-done">'+t+'</span>').join('')}
              </div><p class="simulation-verification-note">本次记录可用于当前修订的整课情境验证。</p>
            </details>
          </div>
        </div>
        <div class="actions"><button class="secondary">课程内容</button>
          <details class="simulation-more disclosure"><summary>更多</summary>
            <div class="disclosure-body"><button class="secondary">提出修改意见</button>
              <button class="secondary">重新开始本课情境</button></div>
          </details><button class="secondary">返回课程确认</button></div>
      </header>
      <div class="simulation-body"><main class="learning-main is-practicing">
        <section class="practice-panel default-scene simulation-review-panel" data-state="ended">
          <div class="practice-stage"><section class="preview-report">
            <nav class="report-nav">${labels.map(t=>'<button class="report-nav-button">'+t+'</button>').join('')}</nav>
            <div class="report-content" style="height:2500px"></div>
          </section></div>
        </section>
      </main></div>
    </dialog></body></html>`);
  for (const css of ['workspace','theme','learning-ui'])await page.addStyleTag({path:'public/'+css+'.css'});
  await page.locator('dialog').evaluate(el=>el.showModal());
  const sizes=[[320,568],[390,844],[600,360],[600,844],[601,844],[640,320],[640,844],[680,844],
    [700,844],[701,844],[720,844],[768,480],[800,844],[844,390],[1024,768],[1600,865]];
  const menu=page.locator('.simulation-more');
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    await menu.evaluate(el=>el.open=false);
    await page.locator('.simulation-body>main').evaluate(el=>el.scrollTop=450);
    await page.getByText('更多',{exact:true}).click({timeout:2500});
    const visible=await menu.evaluate(el=>{
      const rect=el.querySelector('.disclosure-body').getBoundingClientRect();
      const anchor=el.querySelector('summary').getBoundingClientRect();
      return document.querySelector('.simulation-body>main').scrollTop>0 &&
        rect.left>=0 && rect.right<=innerWidth && rect.bottom<=innerHeight &&
        rect.left<anchor.right && rect.right>anchor.left &&
        [...el.querySelectorAll('button')].every(b=>{
          const r=b.getBoundingClientRect();
          return [r.left+5,r.right-5].every(x=>[r.top+4,r.bottom-4].every(y=>b.contains(document.elementFromPoint(x,y))));
        });
    });
    if(!visible)throw Error(`预演菜单被裁切、偏离按钮或被遮挡 · ${width} × ${height}`);
  }
  return {passed:sizes.length};
}
