# 管理端路径路由

2026-11-12 实施。使用同一份 `public/workspace-routes.js` 规则生成浏览器链接、解析页面身份和处理服务端文档入口。

## 地址约定

以下以平台为例；机构与教师对应使用 `/org`、`/teach`，权限仍由各自原有入口和 API 校验。

| 页面 | 路径 |
| --- | --- |
| 课程制作列表 | /admin/authoring |
| 课程课时目录 | /admin/authoring/curricula/:curriculumId |
| 课程制作信息 | /admin/authoring/curricula/:curriculumId/production |
| 课时工作区 | /admin/authoring/lessons/:courseId |
| 直接打开工作稿 | /admin/authoring/drafts/:draftId |
| 制作任务 | /admin/authoring/jobs/:jobId |
| 材料分析规划 | /admin/authoring/plans/:planId |
| 制作批次 | /admin/authoring/batches/:batchId |
| 从材料创建课程 | /admin/authoring/new/:materialId |
| 课时/工作稿检查 | 对应资源路径后加 /checks |
| 课时/工作稿制作明细 | 对应资源路径后加 /production |
| 制作帮助 | 对应资源路径后加 /help |

审核发布、课程库、材料、问题及设置等管理菜单入口也使用独立路径，如 `/admin/review`、`/admin/published`、`/admin/materials`、`/admin/speech`。这些页内的选中记录仍保留原参数，不在这一批迁移各领域内部的全部详情地址。

步骤、活动和筛选继续放在查询中，例如：

`/admin/authoring/lessons/:courseId?step=content&scene=:sceneId&activity=:activityId`

## 入口与安全

- 按用户要求移除旧入口兼容：原 `/admin?view=authoring&course=…` 等已迁移参数链接不再跳转，登录和工作台权限校验完成后返回 404。访问时请使用新的路径地址。
- 站内链接和按钮跳转均直接生成新路径，不依赖旧入口的服务端重定向。内部视图构造器仍共用集中式地址生成/解析规则，这不是对外提供旧链接访问能力。
- 深层路径直接访问或刷新会返回相同应用文档，静态资源使用绝对入口，不依赖页面深度。
- 前端视图显式调用 workspacePage 读取区域及查询，使用 navigateWorkspace / replaceWorkspace 导航；不再使用 location Proxy；业务 API、数据标识、幂等请求和授权规则保持原实现。链接创建统一生成新路径，步骤状态更新也保持路径格式。
- 路径中的资源标识优先于冲突参数。未知路径不作为通配管理页处理；实验室、API、登录与学生端不进入本路由映射。
- 页面文档继续检查平台/机构/教师身份，资源是否存在和是否允许读取仍由 API 检查。深层文档返回 200 不表示该资源已被授权或确实存在。
- 预演文档保留同源麦克风策略，其他管理文档不因此开放录音。返回与帮助地址的站内校验同时支持新旧路由。
- 未引入新框架、未迁移数据库、未改写课程内容、未提交或部署。

## 验证

- 完整隔离回归 1121 项通过；收尾后路由、位置恢复和制作界面定向回归 49 项通过。357 个 JavaScript 文件解析通过。
- 初次迁移的额外 HTTP 与模块依赖验证 6 项通过；移除兼容后新增断言要求旧入口返回 404 且不含 Location，保留深层文档、匿名重定向、权限和录音策略验证。
- 本机只读检查以 `routing-local-smoke.json` 最新结果为准。首次迁移曾验证旧址跳转；移除兼容后应为旧址 404，新路径和新模块仍正常。验证会话退出，不修改实际课程。
- 本机应用已重启加载路由。实际浏览器验收未完成：内置浏览器附加超时，备用 Chrome 不可用，不能把 HTTP 与自动 DOM 结果表述为实际浏览器全流程通过。

脱敏本机检查结果位于 `artifacts/private/routing-local-smoke.json`，回归日志为 `routing-full.log`、`routing-focused-final.log`、`routing-http.log`。

## 移除旧入口后的复验

- 本机已重启生效：旧 `/admin?view=authoring` 返回 404，Location 为空；新列表、真实课时、检查页与导航模块均返回 200，验证会话已退出。
- 站内命令式跳转也统一生成路径地址，覆盖上传后设置课程、创建规划、继续修改和返回原稿，避免原先依赖服务端跳转的动作失效。
- 制作与导航定向回归 106 项通过；后续 HTTP、路由及学习权限复验 20 项通过；357 个 JavaScript 文件解析、差异格式检查通过。
- 本次全量首轮为 1120/1121，唯一失败是学习 HTTP 测试仍访问旧参数地址并期望 200；将该测试迁到新路径后，所在模块及路由 HTTP 一起复跑通过（上述 20 项），未再次重复整套全量测试。不将首轮表述为全量无失败。
- 当前日志：`routing-no-compat-full.log`、`routing-no-compat-focused.log`、`routing-no-compat-final.log`。未修改实际课程，未调用供应商。
