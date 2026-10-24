# I1 租户与权限基础

日期：2026-10-12。本文记录 I1 后端基础。I2 已接入真实登录、邀请和管理 HTTP API，当前运行方式见 [登录与工作台](IDENTITY_WORKSPACES.md)。班级和学生练习尚未接入；旧浏览器 owner Cookie 不再作为实际启动入口的身份。

## 1. 实现对象

| 表 | 作用与约束 |
|---|---|
| `speaking.accounts` | 已验证的认证来源 issuer + subject 唯一映射；无密码、无手机号自动合并；停用不会因再次映射恢复 |
| `speaking.platform_roles` | 独立的平台管理员角色；机构角色无法授予平台权限 |
| `speaking.platform_initialization` | 单条首次初始化标记；删除平台角色后也不能再次使用首次初始化命令提权 |
| `speaking.tenants` | 机构标识、名称、试用/启用/暂停/关闭状态和服务期限 |
| `speaking.memberships` | 机构内成员及展示名称，机构 + 账户唯一；不将账户认证资料下发到机构列表 |
| `speaking.membership_roles` | 成员的机构角色；租户 + 成员复合外键；每个机构至多一位负责人 |
| `speaking.audit_events` | 管理变更与业务数据同事务保存；只记录动作、对象和允许的角色/状态元数据 |
| `speaking.schema_migrations` | 顺序编号、迁移名称、规范化换行后的 SHA-256，阻止已执行迁移被静默修改 |

数据库唯一索引保证“至多一位负责人”；服务事务保证创建与转交后“至少一位负责人”。禁止通过普通停用或改角色移除负责人。兼任教师可以添加角色；转交后原负责人保留已有兼任角色并成为教务。学生角色与成人管理/教师角色互斥。

## 2. 服务接口与信任边界

`server/tenant-service.mjs` 的 `createTenantService(database)` 接收内部数据库接口，暴露：

- `resolveVerifiedAccount({issuer, subject})`：只允许认证回调在完成验证后调用，不能接受浏览器自报的 subject。
- `bootstrapPlatformAdmin({issuer, subject})`：可信部署端一次性初始化身份映射，无默认管理员、无默认密码，不创建登录会话。
- `listTenants(actorId)`、`createTenant(actorId, input)`、`setTenantState(actorId, tenantId, input)`：需要数据库中当前有效的平台角色。
- `listMyMemberships(actorId)`、`getAccess(actorId, tenantId)`：获取本人机构身份和当前可用权限，不能将返回结果作为长期授权缓存。
- `listMembers`、`addMember`、`setMemberRoles`、`setMemberStatus`：每次重新加载机构、成员和角色；只能操作当前机构。
- `transferOwnership`：负责人本人将职责转交给同机构有效职员，在事务中替换负责人和写入审计。
- `listAudit`：机构负责人/教务读取本机构最近 100 条允许展示的变更记录。

`actorId` 必须来自服务端已验证登录，绝不能从请求 JSON、自定义身份头或旧 owner Cookie 取得。I1 没有为这些方法注册 HTTP 路由。I2 的邀请兑换必须从已保存的邀请读取机构/角色，并绑定接受邀请的已验证账户；不能将 `addMember` 直接包装成浏览器任意填 user ID 的接口。

平台管理员不自动拥有机构成员身份，不能使用平台角色读取机构人员列表。教师和学生在 I1 只有 `org.read`（机构标识/本人身份），没有泛化的学生数据权限；班级和本人范围在 I3 实现。机构负责人可以查看后续产品订阅信息，教务、教师和学生没有该权限；本迭代尚无账单或供应商信息 API。

机构暂停、到期或关闭后，`serviceAvailable=false`，移除新增成员、改角色、转交等服务权限。负责人/教务仍可读取现有机构管理记录并撤销成员，不能重新激活成员。状态关闭不能通过普通状态变更恢复。权限变更对后续服务请求生效；已在进行中的模型/录音请求取消与计费处理属于 I4/I5。

## 3. 事务、隔离与迁移

生产数据库适配器为 `server/database.mjs`，使用固定版本 `pg`。同一事务的 BEGIN、业务查询、COMMIT/ROLLBACK 使用同一个池连接；回滚失败丢弃该连接。事务失败不会留下业务变更或半条审计。

所有成员查询和更新带 `tenant_id`；角色外键包含同一租户。成员/负责人/机构状态变更先锁租户行再读当前权限，序列化同机构的管理修改。账户有效性和平台角色也从当前数据库读取。没有允许客户端指定身份的快捷通道。

当前仍需可信后端持有数据库连接；I1 未配置 PostgreSQL RLS、迁移/运行双数据库角色或全产品的数据访问层，不能宣称仅靠这些表就实现所有数据隔离。I2 接口接入和 I4 的学习记录、媒体、缓存、导出都须逐项应用相同边界。

迁移文件位于 `db/migrations/`。迁移使用事务级 advisory lock；首次执行建表，重复运行不重放，同版本内容变化或缺失、编号不连续均拒绝。失败整批回滚。迁移不在 `npm start` 中隐式执行，不连接默认数据库，不导入当前 JSON 会话，不改变已有语音数据。

## 4. 安装与本机验证

```powershell
npm ci
npm run test:tenant
npm test
npm run check
```

`pg` 是机构数据库运行依赖，`@electric-sql/pglite` 仅作为开发测试依赖。测试默认使用独立的内存/临时目录 PostgreSQL WASM 数据库，不读取数据库 DSN，不调用腾讯、百炼等服务。磁盘重开用例在本机受限沙箱中发生 WASM abort；使用正常文件系统进程权限在独立临时目录复测通过，保留该测试，不改成无持久化替身。

准备专用 PostgreSQL 后，在被忽略的 `.env.local` 填入 `SPEAKING_DATABASE_URL`，显式运行：

```powershell
npm run db:migrate
```

I2 起统一使用真实账号密码初始化，先按账号文档设置认证密钥和应用来源：

```powershell
npm run db:bootstrap -- platform_admin
```

命令交互输入密码，不输出连接凭据、密码或原始数据库错误。重复初始化失败；恢复已存在账号使用 `npm run account:reset -- 账号`。不能删除初始化标记绕过。原 `--issuer/--subject` CLI 已关闭；底层身份映射方法只供经过认证的内部调用。

## 5. 验收与证据

测试代码：`tests/tenant-service.test.mjs`、`tests/tenant-database.test.mjs`。

| 验收项 | 自动验证 |
|---|---|
| 身份与初始化 | issuer/subject 精确映射、禁用账户不复活、初始化不能重复、持久化重开 |
| 多机构关系 | 同人不同角色与名称、猜测其他机构/成员 ID 不可操作、名单与审计隔离 |
| 权限与生命周期 | 平台/机构职责分开、教务不能提权、学生角色互斥、成员撤销、暂停/到期/关闭 |
| 负责人 | 不能直接移除/停用，允许兼任，跨机构/无效目标拒绝，原子转交与回滚 |
| 数据库约束 | 复合外键、唯一负责人、唯一认证身份、非法角色拒绝 |
| 迁移与事务 | 重复运行、换行兼容、校验和改变/缺失拒绝、失败 DDL 回滚、审计失败回滚 |
| PostgreSQL 驱动 | 同连接事务、提交失败回滚、坏连接释放、无配置显式失败 |

2026-10-12 验证结果：新增 26 项租户/数据库测试；`npm test` 全量 **441/441 通过，0 跳过、0 失败**；`npm run check` 通过（98 个 JS 文件解析、既有 AC-01—AC-42 映射）。最终测试日志保存在 `artifacts/private/tenant-foundation-tests.log`。没有调用付费语音服务。

PGlite 的同连接请求序列化测试不代表外部 PostgreSQL 多连接并发验证；真实 PostgreSQL 连接、并发撤销/转交、部署数据库角色、备份恢复和 HTTPS 属于后续上线门槛，当前没有配置或迁移真实数据库。

## 6. I2 接续要求

1. 选择并接入成熟认证组件，核对 issuer、签名、受众、nonce/state/PKCE 等适用约束；认证成功后映射账户，不自己实现密码认证协议。
2. 邀请记录绑定租户、角色、期限和接收目标，令牌散列保存且一次兑换；邀请发放和成员变更均审计。
3. 服务端登录会话、退出撤销、机构切换与当前权限复核；Cookie/CSRF/HTTPS 配套。
4. 平台开通、机构成员管理和四工作台受保护入口；供应商、成本与成人评测实验迁入平台端。
5. 清理或封闭当前 `/api/sessions` 等开发入口，验证学生无法绕过新流程触发成人实验或查看内部成本。
6. 开通尚未接受邀请的负责人时使用“待激活机构/开通申请”流程，接受后在事务中建立有负责人的租户；不伪造受邀人的已验证账户。

技术依据：[node-postgres 事务](https://node-postgres.com/features/transactions)、[PostgreSQL 约束](https://www.postgresql.org/docs/current/ddl-constraints.html)、[PGlite API](https://pglite.dev/docs/api)。这些资料是实现依据，不作为实际部署验收证据。
