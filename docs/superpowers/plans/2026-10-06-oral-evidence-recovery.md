# 口语证据与异常恢复 Implementation Plan

> **For agentic workers:** 在当前会话按任务顺序执行，先失败测试再实现；不提交、不创建分支。

**Goal:** 不再把未表达的共同活动判完成，并让判定异常可以安全重试。

**Architecture:** `oral-model-contract` 核对原话证据、交流行为、概念和可用澄清；课程提供可选 completionCheck；provider 保留语义复核；engine 记录证据并使用对应课程技术回退。

**Tech Stack:** Node.js ESM、node:test、现有 JSON 课程与固定媒体。

## Task 1: 复现

- [x] 在 `tests/oral-provider.test.mjs` 注入双模型误判 `Mom invites friends home.`，断言邀请及共同活动均不完成。
- [x] 注入 `Invite your friends home.` 同时误判两个目标，只允许邀请；伪造 `We can have one big party.` 引用不能完成。
- [x] 注入描述阶段返回没有配置的澄清，断言不确定结果而非技术故障；未知目标仍拒绝。
- [x] 在 `tests/oral-engine.test.mjs` 断言技术故障回退当前课程音频且重试可继续。
- [x] 执行 `node --test tests/oral-provider.test.mjs tests/oral-engine.test.mjs`，确认新测试因上述行为失败。

## Task 2: 最小实现

- [x] `server/oral-model-contract.mjs` 新增证据过滤及不可用澄清归一化；逐目标核对原话，不从材料补目标。
- [x] `server/providers.mjs` 复核输出 `evidenceText` 与 `speechAct`，携带最小 completionCheck，不携带帮助答案或模拟规则。
- [x] `server/oral-course.mjs` 校验可选 completionCheck；私有派对包和自编邀请 fixture 配置请求及共同活动检查。
- [x] `server/engine.mjs` 记录逐目标原话证据，技术失败采用本课程固定 technical；错误不推进或污染完成证据。
- [x] 更新已有真实 provider fixture 以遵守证据契约，补正常礼貌/同义/短句/分轮/合并/改口回归。

## Task 3: 验证与交付

- [x] 同步 `doc/ORAL_TASK_RUNTIME.md`，注明保守概念门槛与验证边界。
- [x] 执行 `npm test` 与 `npm run check`，确认完整回归。
- [x] 本机逐项验证旧媒体与新固定文本相同后，使用 apply_patch 明确重新绑定 manifest 的课程版本，零模型调用；再次验证 loadFixedMedia。
- [x] 仅在没有有效进行中的练习时重新启动当前服务；不重放真实录音，不新建付费会话；确认新课包和固定媒体可用。

## 执行结果

- 先复现 5 个失败测试，再实现；最终 293 项自动化测试通过，60 个 JavaScript 文件解析通过。
- 36 条原固定音频通过旧版本的文本、朗读、来源、字节哈希校验，再明确绑定到新版本 oral-dev-e1a21871246e8d1d；未合成新音频。
- 重启前确认没有有效进行中的练习；新版 4173 服务启动无错误，练习页及管理页返回 200，课包与语音配置可用。
- 全部验证为本机假供应商/模拟回归与只读服务检查；新增付费调用为 0。未改真实历史、界面或评分，未提交代码。
- 新规则仅用于新开始的练习；旧会话不静默升级。真实 ASR、真实模型表现与任意同义表达覆盖仍须后续验证。
