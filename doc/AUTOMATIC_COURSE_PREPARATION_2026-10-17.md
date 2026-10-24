# 材料上传与课程建议自动衔接

已将材料详情中独立的“准备多课”入口改为顺序流程：上传后自动整理整份材料，随后由模型提出课程与页码建议，用户确认生成哪些课。已有 106 页教材可接入流程，不必重传或选择前 20 页；手动选页只作为折叠操作。

实现入口：`server/content-materials.mjs` 保存意图与权限校验，`server/authoring-batches.mjs` 在现有后台执行器中推进编排，`public/workspace-materials.js` 展示状态及继续入口，`017_material_course_preparation.sql` 持久保存准备记录。方案与准备记录关联在一个事务内提交，避免重启、并发或刷新造成重复预算/调用。

验证：

- 全量 670 项测试通过，213 个 JavaScript 文件解析通过。
- 新测试覆盖完整上传、26 页全量扫描、重建执行器、同一请求重复提交、停止与显式恢复、失权、模型未配置与未知请求不重试、独立 token 预算、分析完成不自动生成草稿。
- 新增入口的 CSRF、机构隔离及流程定向测试 14 项通过；真实 PostgreSQL 多连接自动准备、重复请求、唯一方案/预算、72 张表备份恢复核对及恢复后登录通过。日志：`artifacts/preparation-final-targeted.log`、`artifacts/preparation-postgres-final.log`；证据：`artifacts/private/i6-postgres-run-0U5OZq/evidence.json`。
- 本机业务库升级前备份：`artifacts/private/material-preparation-before-017-20261017.dump`，SHA256 `1afe335bd547b720f67b246bf3000b4b0eb681cf1bc788294f86d6f167fc5256`。显式迁移至 017 并重启服务；原教材保留 106/106 页。
- 真实浏览器已验证旧教材接入后显示 0/18 段分析进度及模型配置入口。当前课程制作关闭、材料理解模型尚未配置，因此未调用真实供应商、未生成真实拆课结果。配置模型后可在原方案中继续。
- 隔离浏览器从上传合成 7 页 PDF 开始，不选择任何“单课/多课”模式，自动到达“模型已提出 4 节课程建议”，点击即可审阅各课页码及目标；没有确认生成任何课程。供应商及 PDF 提取内容均为测试桩，验证链路而非模型质量。截图：`output/playwright/material-auto-preparation-synthetic.png`；实际教材暂停状态截图：`output/playwright/material-auto-preparation.png`。

测试只证明工作流及数据边界，不证明模型的实际拆课质量或教学效果。
