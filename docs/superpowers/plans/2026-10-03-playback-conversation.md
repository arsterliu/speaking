# 语速与对话历史 Implementation Plan

**Goal:** 默认稍慢播放，练习期间可查看实际双方对话。

**Architecture:** 现有引擎事务提交时追加简化历史；旧记录按已保存内容有限恢复。独立前端视图工具负责播放速率、文本安全渲染与滚动，现有页面继续负责请求和停止。

**Tech Stack:** Node.js 原生测试、浏览器 ES module、HTML Audio、Playwright CLI。

用户已批准设计，当前任务内执行；不创建分支或提交，不扩大教材范围。

## Task 1: 服务端历史

Files: `tests/conversation.test.mjs`, `server/conversation.mjs`, `server/engine.mjs`。

- [x] 添加引擎回归测试并运行 `node --test tests/conversation.test.mjs`，历史不存在导致断言失败。
- [x] 实现白名单消息与有限旧记录恢复：`conversationOf(session)` 返回 `{messages,incomplete}`，`appendConversation(session,kind,input,timestamp)` 仅在操作最终确认后调用。
- [x] 创建、事务提交、停止时记录；公开会话返回消息，现有鉴权与删除不变。
- [x] 再运行上述测试，通过。

## Task 2: 语速与历史视图

Files: `tests/practice-view.test.mjs`, `public/practice-view.js`, `public/app.js`, `public/index.html`, `public/styles.css`, `server/http.mjs`。

- [x] 添加默认 0.85、速率白名单、保持音高、滚动保留测试，先运行观察失败。
- [x] 实现 `applyPlaybackRate(player,value)`，非法值回到 0.85；自动播放前及选择改变时应用，不影响录音。
- [x] 实现 `conversationScrollTop(previous,dimensions,sameSession)`：新会话/底部跟随，其他位置保留。
- [x] 用 `textContent` 渲染消息，以会话标识及消息签名避免重复重建；添加默认展开历史、回到最新和语速选择。
- [x] 仅开放新增视图脚本的明确静态路径，不开放任意文件。
- [x] 运行定向测试及 `npm test`、`npm run check`。

## Task 3: 浏览器与交付

Files: `artifacts/private/playback-conversation/`, `README.md`。

- [x] 经进程核验后重启本机服务；独立浏览器会话模拟练习，测试实际语速属性、历史、滚动、恢复、窄屏、安全文本与错误日志。
- [x] 检查已有本机预制语音的播放/重听，不调用在线合成。只删除本次自建测试会话。
- [x] 保存截图并实际查看，更新使用说明和验证结果；说明自动测试不代替人工试听。

## 执行记录

首轮 12 个新增测试全部失败，完成后定向测试通过。浏览器首次验证因测试脚本重复点击已展开的调试区域而折叠，修正脚本后完成水果和派对流程、默认/实时切换/重听语速、帮助跳过、旧消息保留、前文滚动保持、底部跟随、刷新恢复、删除清空、390px 窄屏与 HTML 安全文本。过程中新增旧记录缺失回应文本的回归，先观察失败再修正。截图已查看。本次没有新增付费调用，未进行人工试听或儿童效果验证。
