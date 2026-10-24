# End Language Review Implementation Plan

> 当前会话顺序执行已批准设计，不提交、不建分支。所有文件编辑使用 apply_patch。

**Goal:** 把结束后集中表达反馈变成课程无关能力，不影响对话流畅性或任务完成。

**Architecture:** server/language-review.mjs 管理原话引用与最多三条反馈，providers 生成和逐项复核。engine.languageReview / languageReviewAudio 使用结束会话独立操作与缓存；public/language-review-view.js 只负责结束页卡片与自愿播放。

**Tech Stack:** Node.js ESM、node:test、静态前端、隔离 Playwright 浏览器。

- [x] 添加 tests/language-review.test.mjs：绑定有效输入、自纠后的证据、非法结构和含义改动、最多三项；先运行观察失败。
- [x] 创建 server/language-review.mjs，提供 reviewInput / validateReview / validateCheckedReview；输入忽略技术失败，字段限定，原话只来自实际有效片段，结构化输出不得提供分数；新增 providers.reviewLanguage / checkLanguageReview，生成与独立复核均为 untrusted-data 输入。
- [x] engine 增加 languageReview(owner,id,{revision}) 与 languageReviewAudio(owner,id,{revision,itemId})，只允许结束且非归档/安全中止会话；生成结果和并发按会话缓存，失败不改任务进度，删除取消。新媒体 kind=language-review，getMedia 校验当前建议原文。HTTP 路由继续所有者/CSRF，并检查真实调用授权。
- [x] 移除 oral-course.expressionFeedback 与逐回合单短语检测；旧 languageFeedback 历史保持可读，但不再作为新反馈来源。更新旧针对 do a party 的测试为集中通用能力验证。
- [x] 创建 public/language-review-view.js：非结束时隐藏，准备中/空结果/失败各有非评分文案，最多三条卡片用 textContent；原话标明自动转写，类别分开展示，自愿播放按 0.5/0.75/1 语速。app 仅新结束时自动准备，读取旧会话不主动生成；新建、删除和离页取消播放与过期请求。
- [x] 新增 HTTP、缓存、取消、费用记录与音频回归；全量单测和解析检查。独立浏览器验证完成先展示、结束反馈、播放复用、手机无溢出、旧记录不自动调用。
- [x] 同步 README 与方法论；确认无有效进行中的练习后安全更新本地服务，关闭隔离浏览器与假供应商服务。保留原教材和历史记录。

## 验证记录

- 初始新增七项测试均失败；通用模块接入后通过。HTTP 回归发现并修正真实授权函数参数不匹配；真实超时、生成中撤回授权、并发、删除晚到、音频原文/有效期绑定和用量追加均有回归测试。
- 全量 331 项单元测试通过、74 个 JavaScript 文件解析通过。隔离浏览器新增 40 项断言通过：新任务结束自动整理、先显示成果、单数正确说法及自行改口不批评、两个场景共用反馈、按需语音及重听复用、0.5 倍速、旧记录只读恢复无调用、主动生成与提前结束不伪称完成。播放状态更新保持同一按钮，不重建键盘操作位置。
- 原通话 36 项及对话恢复/再次录音 22 项浏览器回归通过，共 98 项，无页面脚本异常。
- 320/390/768/1280 宽度无横向溢出，手机派对和水果结束卡片已实际检查：output/playwright/end-review-party-mobile.png、output/playwright/end-review-fruit-mobile.png。
- 隔离服务使用确定性假模型和静音 WAV，供应商请求被拒绝，付费调用为零。该验收验证流程和结构，不证明真实模型建议准确率、真人识别或推荐句的声音质量；后续真实练习仍应人工复盘。
- 更新前再次确认没有时限内有效进行中的真实练习；4173 服务已更新，首页、管理页、主脚本和反馈视图均 HTTP 200，真实文字/语音配置可用。本次只读检查未调用模型，未修改密钥、数据发送确认、教材内容或已有会话证据。隔离浏览器及 4174 假供应商服务已关闭。
