# 单一练习体验 Implementation Plan

> 当前会话按用户已批准方案顺序执行，不提交、不创建分支。

**Goal:** 从产品界面撤掉旧版、模拟与固定模式选择，保留安全授权、历史读取和测试能力。

**Architecture:** 设置存储输出固定真实动态策略，旧设置只读迁移；课程注册器归档旧适配器供历史读取，引擎拒绝新建归档课程；前端去掉相应控件与依赖，沿用现有页面样式。

**Tech Stack:** Node.js ESM、node:test、既有静态前端、独立 Playwright 浏览器。

- [x] 新增 `tests/single-practice.test.mjs` 覆盖设置迁移、课程归档与界面移除；运行 `node --test tests/single-practice.test.mjs` 观察失败。
- [x] 修改 `server/practice-settings.mjs`，默认 `{provider:'live',mode:'dynamic',partyCourseId:'surprise-party-oral-v1',consent:false}`；仅读取有效旧文件时归一，写入拒绝旧选择；HTTP 撤回授权不要求服务配置。
- [x] 修改 `server/courses.mjs` 和 `server/engine.mjs`：默认旧适配器 `archived:true`，列表过滤，创建时拒绝；显式 fixture 与历史读取不受损。
- [x] 修改 `public/index.html`、`public/app.js`、视图工具：删除版本下拉与模式开关，移除对应依赖；准备状态只关注服务与确认，正常请求固定策略，热身仍独立。
- [x] 更新受到契约变更影响的现有测试，不删除安全、授权、隔离或故障断言；新增撤回测试。运行 `node --test tests/*.test.mjs` 与 `npm run check`。
- [x] 更新 README 当前操作说明。独立模拟服务验证零真实调用、确认/撤回、默认最新课程、桌面/手机无溢出与无页面错误；只有不存在有效练习时才更新 4173。

## 验收记录

- 2026-10-06：303 项单元测试通过；64 个 JavaScript 文件解析通过。
- 独立浏览器：19 项设置与入口断言、36 项固定角色通话回归通过，无页面错误；320、390、768、1280 宽度检查无横向溢出。
- 浏览器使用隔离内存设置与假供应商，供应商网络调用被明确拒绝；本轮验收无新增模型、识别或合成费用，不代表真实语音服务质量验证。
- 旧课程默认不再展示、不能新建或继续；已有记录只读返回，归档展示不改写原始存储的状态、版本或正文。
- 确认不存在有效进行中的练习后，更新本地 4173 服务；配置返回真实服务、动态对话和当前课程，练习页与管理页均返回 200，启动错误日志为空。
