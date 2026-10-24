# 配置化教材口语任务 Implementation Plan（工程实施完成）

> 按 subagent-driven-development 分工执行，先失败测试，再实现和复核。用户已确认本课书面方案并要求接入，不另创建聊天、分支或提交。

**Goal:** 把描述、学生主动询问和邀请共同安排接入可复用任务配置，保留原水果与六回合派对。

**Architecture:** 新课包使用独立 id `surprise-party-oral-v1` 和内容哈希版本，公共适配器按任务及目标集合执行动作。旧两个适配器及媒体不变；新旧派对在同一个场景入口可选择。新引擎类型使用独立理解/生成/检查契约，服务端负责目标更新、信息揭示和帮助污染。

**Tech Stack:** Node 原生模块和测试、现有 HTTP/语音服务、浏览器原生控件与 Playwright CLI。

## 任务一 课程配置与适配器

Files: `server/oral-course.mjs`, `tests/oral-course.test.mjs`, `fixtures/oral-config-example.json`, 私有 `data/imports/surprise-2026-10-03/oral-v1.json`。

- [x] 写测试：另一课程 id 与不同目标数，验证同一适配器支持目标换序、重复提问、合并完成、澄清、跳过与隐藏信息。初次定向运行 16 项全部失败，日志私有保留。
- [x] 实现 `createOralCourse(package)`，状态增加 `pendingGoalId`；按当前任务剩余目标选代表 step，不能强制问题顺序。
- [x] 实现 `context(state)`、`actionFor(understanding,state)`、`fixedResponse(action)`、`helpText(kind,state,target)`、`progress(state)`、`view(state)` 和动态候选检查；已完成询问可重问，不新增成果；询问阶段转移不丢回答。
- [x] 配置定义目标含义和角色回复，无课程名或词义索引；另一自编课包验证工程复用。
- [x] 本课三任务五目标、文字情境卡；先备/内容/语音未审核，原稿和旧音频保留。

## 任务二 引擎与供应商契约

Files: `server/engine.mjs`, `server/providers.mjs`, `server/courses.mjs`, `tests/oral-engine.test.mjs`, `tests/oral-provider.test.mjs`。

- [x] 引擎及供应商模拟契约先失败后实现。
- [x] 独立口语理解契约支持 question、合并目标和 clarifyGoalId；真实理解后加 `verifyOralUnderstanding`，在状态提交前独立复核；两次含义不一致不新增成果。模拟仅有限演示。
- [x] 动态生成→配置规则→独立回应检查，失败按实际动作回退，保留角色事实。
- [x] 按完成/跳过数计进度；学生视图不显示未问事实或英语示范。
- [x] 帮助绑定目标，自动地点提示记帮助；句式证据也按每目标记录。
- [x] 全套测试包含原有幂等、停止、鉴权、删除、媒体和旧课程回归。另补中间否定、技术失败不能复活邀请的时序测试。

## 任务三 页面

Files: `public/index.html`, `public/app.js`, `public/styles.css`, `public/practice-view.js`, `tests/practice-view.test.mjs`。

- [x] 安全渲染 taskView、文字情境、角色、待办和帮助目标。
- [x] 新旧派对各有入口、缺版说明、场景去重。
- [x] 历史、0.85 倍播放及原操作保留；新课不靠页面索引推进。

## 任务四 音频、真实验证与交付

Files: `server/index.mjs`, `scripts/prepare-audio.mjs`, `README.md`, `doc/SURPRISE_ORAL_REDESIGN.md`, `doc/TEXTBOOK_TO_ORAL_METHOD.md`, `artifacts/private/oral-v1/`。

- [x] 新版 36 条媒体独立生产，预览预留 1704 字符，供应商实际 863 字符，估算 0.06904 元；旧媒体不替换。
- [x] 全测试最终 213/213；39 脚本语法检查；浏览器 22 项验证及两尺寸截图已查看，无脚本错误。
- [x] 有限真实文本开发验证和正常三次联合表达链路；所有失败保留，不冒充真人 ASR/教学验证。一次较早浏览器验证未保存用量，费用未知，不计零。
- [x] 运行契约、原设计状态和费用缺口已更新至 `doc/ORAL_TASK_RUNTIME.md`。

## 复核后补充决策与未完成项

模型对否定/缺地点/孤立短地点曾误判，不能只凭修改提示宣称可靠。新增含义复核、每目标句式证据、分歧保守处理；必要精确澄清/短答是配置控制分支，不把全部输入改为答案查表。待澄清记忆只用于紧接补全；中间其他含义或技术失败清除，不允许旧邀请复活。上述均先补失败测试。

教师审核、语言先备确认、人工试听、真人录音、新教材教学迁移和儿童适用性尚未完成；开发实施完成不代表这些门槛通过。未建分支、提交或发布。
