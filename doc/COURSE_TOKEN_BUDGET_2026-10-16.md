# 课程制作 token 预算验收

课程默认预算为 500000 token。理解、生成、复核、修改、退回修改和发布后更新共用课程预算；重试不重置用量。不再用月度/批次/作业调用次数及 CNY 预留决定能否制作。批次并发数仅控制运行负载。

模型服务回传的输入与输出 token 合计为已用量，缺失用量标记待核实，暂停后续调用。阈值在请求前检查，最后一次响应可能超出预算。预算是停止后续调用的阈值，不能替代供应商账户的硬额度。

拆课方案独立累计，共享材料分析不强行分摊给课程；模型测试独立记录。教师可见有权访问课程的 token 预算，所属机构/平台管理员可调整总预算；仅平台可核实缺失用量。核实与预算调整保留审计。

## 验证结果

- `npm test`：663 项通过，0 失败，包括超过 8 次调用、按课耗尽/追加、跨修订累计、权限隔离、未知用量核实、取消中断及迟到响应。
- `npm run check`：210 个 JavaScript 文件解析通过，AC-01—AC-42 映射通过。
- 真实 PostgreSQL：十连接竞争同一预算仅一个请求获准；耗尽后拒绝、追加后继续；全部 71 张表恢复核对及恢复后登录通过。证据：`artifacts/private/i6-postgres-run-lUFRhV/evidence.json`。
- 浏览器：实际平台页显示每课默认 50 万 token；隔离合成课程制作后用量 900 token，单课预算从 50 万追加至 60 万，已用量仍为 900 token。截图：`output/playwright/course-token-settings.png`、`output/playwright/course-token-budget-verified.png`。

## 本机升级

升级前备份 `artifacts/private/course-token-before-015-20261016.dump`，SHA256 `1cd7b4589f308348a50a6f1d08974777ace56ef744a7e28b803051cc2b8b805b`。已执行 `015_authoring_tokens.sql` 并重启本机应用，`/health/ready` 返回 `ready:true`。账号及既有数据保留；未启用真实制作调用或改变发布开关。

所有模型行为测试均使用注入的合成模型；未验证真实供应商 usage 质量、真实课件生成效果或实际账单。本机业务备份已验证可读，恢复演练针对隔离合成数据库。
