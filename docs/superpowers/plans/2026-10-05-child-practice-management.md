# 儿童练习与管理设置分离实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking. 本次不提交、不新建分支，复用当前工作区。

**Goal:** 将练习简化为选课、对话与结束，将工程设置放在独立本机管理入口，保留练习页三挡语速。

**Architecture:** 保留同一受保护的会话引擎与录音清理机制，按入口分离页面呈现和启动行为。服务端保存当前所有者管理设置，并专门校验练习入口的新会话；管理入口复用已有成人调试工具。到期状态由服务端真实结束，页面读取状态后恢复可理解的操作。

**Tech Stack:** Node.js 原生 HTTP、文件存储、浏览器 ES 模块、现有原生测试与独立浏览器验证。

---

## 任务 1：管理设置和会话到期（服务端独立任务）

文件：`server/practice-settings.mjs`、`server/http.mjs`、`server/engine.mjs`、`tests/practice-settings.test.mjs`、`tests/engine.test.mjs`。

- [ ] 添加失败测试：默认 `{provider:'demo',mode:'fixed',partyCourseId:'surprise-party-oral-v1',consent:false}`；非法字段拒绝；所有者隔离与重启持久化；练习入口拒绝模拟／缺少授权／能力缺失；会话以服务端设置创建；15 分钟或次数上限结束且无新增调用。
- [ ] 执行 `node --test tests/practice-settings.test.mjs tests/engine.test.mjs`，观察新增用例因能力缺失失败。
- [ ] 实现 `GET /api/config` 的 `practiceSettings` 与 `POST /api/practice-settings`，设置文件只含白名单字段；使用独立可注入存储，不把密钥写入其中。
- [ ] 实现 `POST /api/practice/sessions`：仅接收 `{courseId}`，拒绝客户端服务／模式覆盖，以服务端已授权真实设置创建。保留原成人调试会话 API 兼容旧测试。
- [ ] 实现到期 `status:'stopped',endReason:'session_limit'`，读取与提交均先检查，保留对话／记录，清理进行中请求与媒体；不把上限当成教学完成。
- [ ] 补 `/manage` 页面映射（复用页面壳和公共安全头），运行定向测试直到通过。

## 任务 2：练习入口与渐进帮助（本地执行）

文件：`public/index.html`、`public/app.js`、`public/practice-view.js`、`public/child-view.js`、`public/styles.css`、`tests/practice-view.test.mjs`、`tests/child-view.test.mjs`。

- [ ] 修改语速用例，添加渐进帮助、场景版本选择和练习入口结构失败用例；运行 `node --test tests/practice-view.test.mjs tests/child-view.test.mjs` 观察失败。
- [ ] 改语速白名单为 `[0.5,0.75,1]`，默认 0.75；现有自动播放、重听和保音高统一使用原播放器。
- [ ] 增加 `child-view.js` 负责入口识别、设置同步、渐进帮助状态和精简显示；继续复用原 `app.js` 的会话与录音状态机。
- [ ] 练习入口跳过技术设置页，读取管理设置，以 `/api/practice/sessions` 创建；未准备好时只提示请大人配置。管理页显式保存设置，不自动发起调用，不影响已有会话。
- [ ] 单列气泡替代重复当前回应与历史；语速、重听、麦克风、帮助和结束靠近聊天区；移出旧版入口、目标选择、调试、费用、JSON 和同步控件。
- [ ] 渐进帮助只针对当前尚未完成目标，成功帮助后才推进提示层级；失败不晋级，任务／目标变化重置。
- [ ] 错误恢复先只读同步，不重复发出付费请求；保持离线、后台、停止清理；灰色按钮显示原因；到期给结束及重开入口。
- [ ] 运行定向测试通过，再检查静态语法。

## 任务 3：集成审核与验证

文件：`README.md`、本设计及计划、私有浏览器验收材料。

- [ ] 分别进行设计符合性和代码质量复核，处理可证实问题。
- [ ] 执行 `npm test` 与 `npm run check`，确认旧课程和安全测试仍通过。
- [ ] 在独立临时服务和浏览器上下文验证 `/` 与 `/manage`；请求由模拟／假供应商驱动，不改用户已有会话、不触发真实付费调用。
- [ ] 验证窄屏、桌面、三个语速、重听、聊天历史、渐进帮助、停止、到期、管理持久化和新旧会话设置隔离；保存截图并实际查看。
- [ ] 更新说明：独立管理入口、成人开发边界、默认低风险配置、练习三挡语速和到期处理。仅报告实测通过的范围。

## 执行记录

三组任务已经实施，服务端独立任务与前端任务分别验证后集成；上述步骤作为原计划保留。新增设置、到期及界面测试经历失败后实现，独立复核的三个恢复漏洞也有红绿回归证据。当前全量 241／241、43 个脚本语法检查、独立浏览器 29／29 通过。

浏览器使用隔离的 4174 服务、内存会话与设置、假供应商和合成麦克风；报告及截图位于忽略的 `artifacts/private/child-interface-qa-*` 与 `artifacts/private/child-*.png`，未读取用户语音，不发起真实供应商请求。真实服务部署更新不自动写入真实／动态配置或授权。未提交、未创建分支；人工试听和儿童验证另行进行。

最终复核：仅针对三个发现并修复的恢复漏洞，独立规范及代码质量复核通过；全部 241 个测试及 43 个脚本检查通过。确认没有资源时限内活跃会话后，已更新 4173 本机服务，首页、管理页和儿童视图模块均 HTTP 200。更新不写入真实配置或授权；用户需要在管理页显式保存后使用。独立验收浏览器与 4174 助手已关闭，保留脱敏验证报告与截图。
