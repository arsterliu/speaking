# 通用对话恢复 Implementation Plan

> 本会话顺序执行用户批准方案；不提交、不建分支、不读取密钥或真实录音正文。

**Goal:** 替换笼统拒绝提示，在所有课程中区分识别、含义、缺失信息、非目标对话与服务故障。

**Architecture:** 新增共享恢复模块，engine 在原证据判定后选择恢复；providers 独立输出含义标志并检查自然承接；public 分离伙伴对话与系统提示。目标证据、教材版本、音频绑定规则不变。

**Tech Stack:** Node.js ESM、node:test、现有静态前端、隔离 Playwright 浏览器。

- [x] 新增 tests/conversation-recovery.test.mjs；断言 recognition_failed 只来自 ASR_UNCERTAIN，其他故障 service_error；缺失信息 missing_information；明确非目标 conversation；不明确 meaning_unclear。先观察失败。
- [x] 新增 server/conversation-recovery.mjs 的 recoveryFor、recoveryContext、checkRecoveryCandidate、recoveryTexts。修改 engine.submit，使恢复只改变回应；系统回应不合成语音，原用户输入和 system 提示分别保存。produceResponse 优先处理 decision.recovery。
- [x] providers 新增 generateRecovery/checkRecovery；理解和复核接受独立 meaningUnderstood boolean；oral-model-contract 拒绝目标证据时保留含义标记。禁止仅靠含义标记完成目标。新增模拟请求测试，检查输出格式、受限上下文、拒绝候选与安全回退。
- [x] public/practice-view.js 提供 recoveryPresentation；public/index.html/app.js 分离 recovery-notice 和角色回应，系统提示在历史中仍为 system；中文参考不为系统消息生成。更新前端回归。
- [x] 更新既有技术故障测试为无合成系统提示；运行 node --test tests/*.test.mjs 与 npm run check。隔离浏览器验证恢复后仍能录音/求助及手机不溢出，不调用付费供应商。
- [x] README 记录通用机制与真实服务未新增验收的边界；确认无有效正在练习的会话后更新本地服务，结束隔离测试服务。

## 2026-10-07 验收记录

- 先运行新增测试观察到 7 项失败；实现后新增恢复、实际录音处理与前端回归通过。全量 315 项测试通过，67 个 JavaScript 文件解析通过。
- 隔离浏览器恢复流程 22 项断言通过；原固定角色通话回归 36 项断言通过，无页面错误。人工振荡器产生测试录音，不使用真实麦克风；ASR 和模型均为假供应商，供应商网络请求被明确拒绝。
- 系统故障提示、再次录音、转写恢复、缺失地点补全及目标证据验收通过；320/390/768/1280 宽度无横向溢出。两张手机截图已实际检查：`artifacts/browser/conversation-recovery-system-mobile.png`、`artifacts/browser/conversation-recovery-dialog-mobile.png`。
- 所有恢复均保留原完成证据规则；系统提示不合成、不进入伙伴台词；无转写和恢复说明的历史编号互不重复。教材 JSON、课程版本及固定媒体清单未修改。
- 确认有效进行中的真实练习为 0 后更新 4173；练习页和管理页均返回 200，启动错误日志为空。隔离验收无新增付费调用；尚未新增真实百炼回复自然度与真实录音识别质量验收。
