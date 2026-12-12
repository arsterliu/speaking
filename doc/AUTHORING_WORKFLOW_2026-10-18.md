# 课程制作统一流程验收（2026-10-18）

已实现同一任务中的材料理解、生成、独立复核及按意见自动修订，所有阶段使用共享业务规则。上下文通过结构化数据及数据库保存，不依赖供应商聊天会话。

- 后续修改保留原教学要求、教师补充、理解结果、机器复核、人工退回意见及课程预算。材料快照变化或历史理解缺失时先重新理解。候选仍需采用才更新工作稿。
- 负向复核以当前候选和机器问题进入修订、再复核；候选重复或复核问题完全重复时停止。预算不足、用量未知、模型/权限不可用时暂停；网络或结构异常不自动重试，不自动发布。
- 验证链路使用本次理解和生成的实际产物，不把预置课程作为本次生成结果。管理抽屉提供统一测试入口；测试记录固定配置、来源快照、校验后的逐步产物与独立 token 预算。重复请求只读结果；测试通过后仍需手动启用。页面不显示后台问题或技术诊断。
- 新增迁移 020，保留原模型测试、调用、课程及账号数据。旧单阶段验证接口已退役，模型认证统一使用完整流程验证。

验证证据：

- 全量 712 项通过，0 失败：`artifacts/workflow-final-acceptance.log`。
- 流程及页面专项 21 项通过：`artifacts/workflow-ui-final.log`。
- 真实 PostgreSQL：10 连接重放相同流程仅派发一条链路，3 阶段共享预算；包含其他既有并发检查共 14 项通过。备份恢复后 74 张表内容核对及登录通过：`artifacts/workflow-postgres-tests.log` 与 `artifacts/private/i6-postgres-run-Ha2yUI/acceptance.log`。
- 226 个 JavaScript 文件解析检查及 AC 映射通过：`artifacts/workflow-source-check.log`。
- 浏览器实际点击了隔离合成环境的完整流程，先返回负向复核，再修订并通过；刷新保留测试结果、没有自动启用、重复测试按钮隐藏。截图：`output/playwright/workflow-synthetic-passed.png`。这不是实际 DeepSeek 通过的证据。
- 本机真实页面入口：`output/playwright/workflow-production-entry.png`。没有点击真实服务的测试或启用按钮。

部署：确认本机没有执行中任务后，仅重启本项目应用；数据库从 19 增量升级到 20。账号数量、当前模型绑定、制作开关及预算逐项核对一致。当前服务 PID 38080，地址 `http://127.0.0.1:4173`，`/health/ready` 返回 ready=true，错误日志为空。学生语音配置未变。本轮没有发起任何真实模型请求；真实 DeepSeek 新链路尚待用户确认测试。
# 2026-10-20 补充：课程测试与图像诊断分离

完整课程测试现使用 `platform-course-workflow-v3` 自编文字材料，只提供原始事实、教学模拟和教学要求。三个环节共享本次实际理解、方案和复核意见，保留必要修订、独立预算和中止条件。课程流程不再附带独立色卡，也不要求在摘要或假设中填写颜色。

旧色卡样本仅保留在单阶段诊断兼容路径，由服务端 `visionProbe` 显式触发，普通验证或图文课程不会注入这项要求。当前课程样本通过不构成 PDF 图片识别验证。历史失败记录保持原样。

本次验证：`node --test tests/authoring-workflow.test.mjs tests/authoring-call-diagnostics.test.mjs tests/authoring-generation-output.test.mjs tests/workspace-action-ui.test.mjs`，38 项通过、0 失败；8 个修改文件语法检查通过。本地服务已加载修复，`/health/ready` 返回 `ready:true`，账号、模型绑定与预算核对一致。未发起新的真实模型调用，未把本地合成验证作为供应商通过证据。

