# 教材文本卡片 Implementation Plan

**Goal:** 把练习页教材照片替换为当前片段的易读文本卡片。
**Architecture:** 独立纯视图工具负责校验并安全渲染现有材料；原加载器继续管理异步请求与过期响应。服务端将片段帮助限制在当前任务待办目标。
**Tech Stack:** 原生 JS/HTML/CSS、Node test、独立 Playwright。

## 任务 1：先写失败测试
- [x] 新建 `tests/textbook-view.test.mjs`，从 `practice-view.js` 获取 `renderTextbookCards`；断言每个 excerpt 为 article、无图片/链接、原文顺序不变、换行分段、裁切提示、HTML 仅作为文字、材料无效不覆盖已有卡片。
- [x] 调整 `tests/oral-engine.test.mjs` 的材料帮助断言为当前任务待办目标；完成描述后未看电话片段时，不标记电话任务为有帮助。
- [x] 执行 `node --test tests/textbook-view.test.mjs tests/oral-engine.test.mjs`，确认只因新渲染器不存在和旧帮助范围失败。

## 任务 2：最小实现
- [x] 新建 `public/textbook-view.js`，提供 `renderTextbookCards(container, material)`；先校验最多 10 页、50 个非空片段、每片段最多 4000 字符，再构建 article/h4/p，缺字明确提示，最终一次性 `replaceChildren`。
- [x] `public/practice-view.js` 导出工具，`server/http.mjs` 静态白名单加入模块；`public/app.js` 移除图片、大图和图片事件，改用工具，保留原控制器与重试。
- [x] `public/styles.css` 用 `.textbook-text-card` 等专用样式替换原图样式，长文本换行、英文易读、标题层级克制；`server/engine.mjs` 材料帮助目标取 `curriculum.view(session).pendingGoals`。
- [x] 重跑专项测试，预期全部通过；更新 README 描述，不调整课程包。

## 任务 3：验收与更新
- [x] 将私有 `party-materials-ui-qa.js` 中图片验收改为卡片验收，新增无图像请求/链接和仅当前目标帮助检查，保留完整录音、加载失败、延迟切换、结束回归；独立 QA 不使用真人会话或计费供应商。
- [x] 执行 `npm test` 和 `npm run check`，查看手机和桌面截图，记录准确通过数量。
- [x] 无真实活跃练习才更新 4173，核实配置和新模块可访问；关闭独立浏览器与 QA 服务。

不提交 Git、不新建分支、不安装框架或视觉库，不调用计费服务。

## 验收记录（2026-10-05）

- 失败测试：视图缺少新函数、旧帮助范围及新模块静态入口按预期失败；记录在私有 `textbook-cards-red.txt`、`textbook-cards-http-red.txt`。
- 专项 23/23、完整 281/281 自动测试通过；57 个 JavaScript 文件语法通过。完整输出在 `artifacts/private/textbook-cards-all-tests.txt`。
- 独立浏览器教材卡片 27/27、既有界面 51/51、中文参考 23/23 检查通过，均无脚本异常。浏览器出现的 503 为主动注入的材料失败，用于验证手动重试；不是遗留资源加载错误。
- 已查看手机及桌面卡片截图；320/390/768/1200 宽度无水平溢出。使用现有绿系与简洁层级，只改目标组件，没有引入框架或外部字体。
- 浏览器使用假供应商和合成录音，没有访问实际用户会话，没有新增计费调用；验证不能证明真实识别、试听或教学效果。
- 更新前仅检查活跃会话计数，结果为 0；4173 已重启，配置与新文本卡片模块可访问，独立浏览器和 4174 测试服务已关闭。
