# 材料范围与课程制作模型

已实现：上传后自动本地整理，整理完成后由用户填写不参与分析的页码，确认范围后再调用模型。排除只影响本次分析，原件和页面预览保留。示例 `1-3, 106` 会在 106 页材料中显示排除 4 页、保留 102 页；留空保留全部页。无需选择单课或多课模式。

语音保留百炼；课程制作按用户意向提供 DeepSeek 多模态参数预填。平台进入“模型服务 → 课程制作设置”开启制作；再添加模型服务，点击“填入 DeepSeek 多模态参数”，填入 `https://api.deepseek.com`、`deepseek-flash` 和图像支持标记，仍需用户提供独立 API Key。保存后分别测试并启用材料理解、生成、复核，可复用同一服务。

截至 2026-10-17，[DeepSeek 官方说明](https://api-docs.deepseek.com/quick_start/pricing/)列出 `deepseek-flash` 支持文本和图片，`deepseek-v4-pro` 不支持视觉。百炼的文本模型也受支持；含预览的 PDF 文字页不再强制使用视觉模型，文本调用明确标识未读取图像，扫描页没有可用文字时在调用前暂停，不能把声明图像能力当成实际支持。

本机数据库已先备份，随后增量升级至 018，服务就绪。备份 `artifacts/private/material-scope-before-018-20261017.dump`，SHA256 `86cb0fcdeccf7e601384690178b2bedf78ced4e7834dac75981d64e635adb989`。真实教材完整保留 106 页，旧的未调用方案已停止并留存，复制材料修订 3 承接范围确认；当前排除框为空，未确认分析范围，未启用制作或保存任何新模型凭证。

验证：

- 673 项全量回归通过：`artifacts/scope-model-full-tests.log`；215 个 JavaScript 文件解析通过：`artifacts/scope-model-check.log`。
- 范围确认前不创建分析方案、不调用模型；非法/重复/全排除页码、跨机构、CSRF、版本冲突和已发出调用后禁止追溯排除均有覆盖。
- 文字 PDF 经纯文本模型的拆课、生成及复核链路通过；扫描页在纯文本配置下暂停，同一图像材料切至视觉模型后携带图像。模型响应均为合成测试桩。
- 独立真实 PostgreSQL 验证十路范围确认、多执行器只建一份方案及预算，72 张表恢复摘要及恢复后登录一致。日志 `artifacts/scope-model-postgres.log`，证据 `artifacts/private/i6-postgres-run-dWxwS1/evidence.json`。
- 浏览器验证了真实 106 页教材的实时范围计数，验证后清空示例，没有提交排除范围或发起真实供应商请求。截图：`output/playwright/material-excluded-pages.png`、`output/playwright/deepseek-authoring-preset.png`。

尚未验证真实 DeepSeek 密钥、供应商返回及教材拆分质量；用户填写密钥并通过图像与课程样本测试后才能启用。
