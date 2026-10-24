# 按句查看中文 Implementation Plan

**Goal:** 实现默认收起、按需且可复用的中文参考，不改变练习推进。
**Architecture:** 本机固定中文表和纯翻译契约独立于任务理解；会话私有缓存与独立在途锁保护记录。前端独立模块由现有对话渲染和当前回应挂接。
**Tech Stack:** Node test、原生 JS/HTML/CSS、独立 Playwright。

- [x] 固定表与供应商契约：新增 `server/chinese-translations.mjs` 和 `tests/chinese-translations.test.mjs`；先验证固定英文都覆盖和模型只收到文本，再在 `server/providers.mjs` 添加 translate，扩展费用分项。
- [x] 私有缓存与接口：在 `server/engine.mjs` 添加 translate(owner,id,{messageId})，在 HTTP 路由添加 translations。先写 `tests/chinese-engine.test.mjs` 与 HTTP 回归，确认无推进、缓存/并发/预算/失败费用与删除安全。
- [x] 视图：新增 `public/chinese-view.js`，由 `practice-view.js` 导出；先写 `tests/chinese-view.test.mjs` 验证默认收起、成功复用和取消旧响应。当前回应和历史分别挂接按钮，保留语速和主操作。
- [x] 验收：完整自动测试与语法检查；独立假供应商浏览器，不使用现有会话或真人录音；有限真实自拟翻译验证。记录费用，确认无活跃练习后更新 4173 服务，关闭独立 QA。

不提交 Git，不修改课程包哈希，不默认自动翻译，不自动重试收费请求。

## 验收记录（2026-10-05）

- 完整自动测试 276/276 通过，55 个 JavaScript 文件语法通过。私有日志：`artifacts/private/chinese-final-tests.txt`、`chinese-final-check.txt`。
- 独立浏览器通过原界面 51 项、教材交互 23 项及新增中文参考 23 项检查，新增检查无脚本异常；320/390/768/1200 宽度无水平溢出。使用假供应商及合成录音，不代表真人语音或教学效果。对应记录：`chinese-regression-ui.txt`、`chinese-materials-ui.txt`、`chinese-reference-ui.txt`。
- 新增检查覆盖默认不请求、固定句零模型、动态按需、当前/历史复用、刷新恢复服务端缓存、失败手动重试、录音互斥及英文播放不中断。截图 `chinese-practice-mobile.png` 已查看。
- 三次真实自拟翻译验证保留否定、问句及片语，不补全后续任务；用量估算 0.00038 元，实际账户扣费未知。本轮未新增语音合成。原始结果在 `artifacts/private/chinese-reference-live.json`。
- 更新前两次只检查会话计数，均无 15 分钟内活跃练习；4173 服务重新启动，配置及中文模块可访问。没有修改课程包、密钥或数据发送授权。
