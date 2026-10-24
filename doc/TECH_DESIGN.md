# 第一阶段技术设计

> 2026-10-12：机构 SaaS 的后续路线见 [Roadmap](ROADMAP.md)，I1 关系数据库与授权基础见 [租户基础技术设计](TENANT_FOUNDATION.md)。本文描述的本机 owner Cookie 与 JSON 练习服务仍是原型现状，不代表已经实现机构认证或租户隔离。

日期：2026-10-02。基线：PRD v0.2 与 DYNAMIC_RESPONSE_DESIGN.md。范围：M0 设计及 M1 自拟选水果任务原型；M2—M4 是后续工作，不能把原型当作家庭试点服务。

## 1. 架构与交付边界

采用 Node.js 22.17+ 原生 HTTP、浏览器 HTML/CSS/JavaScript、Node 内建测试运行器。第一阶段不依赖前端构建工具或 npm 生产依赖。语音解码依赖本机 FFmpeg；本机为 8.1 GPL 构建，不在仓库分发二进制。Node 许可 MIT（含自带组件声明），发布前仍需核查实际分发依赖。Windows 固定音频准备另使用系统语音组件。

服务只监听 127.0.0.1。静态文件显式允许列表，服务端密钥不下发浏览器。用随机 HttpOnly、SameSite=Strict 本地浏览器身份隔离会话，每个写请求另验证 Origin 和页面取得的 CSRF 值。该身份是本地演示隔离，不是家长身份验证；外部试点前必须替换为真正家长登录、邀请、授权和角色权限。

本阶段使用单进程串行状态修改与原子替换的私有 JSON 文件持久化；音频仅驻留有界临时内存，不长期留存。会话 TTL、次数和文件总量上限独立配置。多进程或家庭试点升级为关系数据库事务与私有对象存储，不能横向部署此原型存储。

模块分工：`course.mjs` 管任务与固定话术；`policy.mjs` 管候选规则；`providers.mjs` 管真实／模拟模型和语音；`engine.mjs` 管状态、许可与证据；`store.mjs` 管持久化；`http.mjs` 管授权、请求校验及静态资源；`public/` 只消费许可后的结果。

## 2. 教学状态与证据

任务按 apples 偏好 → bananas 偏好 → 儿童询问角色偏好 → 选择共同水果 → 结束推进。角色喜欢 apples、不喜欢 bananas；若孩子明确不喜欢 apples，可合理选择没有共同喜好。否定、改口和未知分别记录。主动提问不是答题按钮，也不能靠系统示范计为完成。

每次尝试保存输入方式、原始转写、四字段理解、目标、已使用帮助、信息完成与句式证据、规则版本；回应文本、来源、文本与音频摘要按回合关联。候选与两层检查结果仅保存在服务端私有审核记录中，不进入公开会话或页面，删除及 TTL 同时覆盖这些记录。文字输入用于调试，永不计入口语成果；ASR 输出标为自动识别。关键词、句首、完整示范影响同目标后续无提示分类；重听及中文说明另记。已记录偏好的明确改口修改对应水果而不推进当前步骤，不将改口算作完成提问。

原型使用固定帮助和回退内容，未审核自拟课程始终显示“开发样例”。语音文件绑定文本摘要和课程版本，固定音频通过本地生成脚本准备并记录试听状态；没有试听证据不得称人工批准。

## 3. 在线链路及信任边界

无共同水果试录补充：最终阶段的 Qwen3-ASR-Flash 请求在 system 消息中发送服务端固定的中性场景词表，覆盖苹果、香蕉、无共同水果及 None，不包含当前偏好、正确答案或用户指令。根据[百炼 API 参考](https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference)提供上下文；真实兼容端点要求 `content: [{type:"text",text:词表}]`，字符串 content 实测返回 400，不能仅依赖替身测试。保持中英自动识别，不强制英文。原始转写不做近音替换；页面在录音区显示自动转写，用户可判断是否需要重新录音。解析器接受明确无共同水果表达的正常逗号、复数和 `We have no shared fruit` 等完整表达，仍拒绝模糊／否定／附带指令。

2026-10-03 语音选择修复：仅在 choose 阶段，对 ASR 转写或文字调试中的独立水果名、明确选择句及无共同水果执行整句匹配；拒绝否定、含糊、多选、问题、附带指令和偏好陈述。明确选择走本地 `choice` 意图，不交给偏好分类器反复判为不确定；与按钮共用 `actionFor` 的 `decision` 动作和固定回应。模型供应商的四字段理解契约不变，普通动态回应的审核不变。选择尝试记录 `policy-v2-voice-choice`、来源和原始转写；语音、文字、点击分别标记，独立水果名不构造句式证据。失败 ASR 不推断选择，不修改既有偏好或补出跳过的提问。

输入 → 理解意图和否定 → 服务端确定合法动作 → 固定回应，或真实模型生成完整候选 → 本地规则 → 独立语义检查调用 → 获准文本 → 服务端 TTS → 当前会话与回合复核 → 返回内容及受保护媒体地址。输入、模型 JSON 和材料都是不可信数据，不能配置工具、权限或媒体 URL。

动态候选最多两句、20 个单词、一个问题；词形与基础交互词表在课程版本中给出。程序校验结构、词表、问题要求及角色事实的已知违规；语义检查独立判断事实、能力要求、答案泄露及风险。该组合不是语义零误差证明。检查结果不确定即回退，每轮不自动重新生成。

模拟模式使用明确标记的确定性替身，用于无密钥体验、测试和故障注入。不得用它证明大模型能力、真实延迟、儿童识别或教学质量。真实模式缺少必要配置时明确拒绝，不能静默用替身替代。

播放许可绑定身份、会话、回合 revision、文本 SHA-256、任务版本和有限有效期。媒体请求再查会话状态；重听复用原媒体，不能重新生成。停止、删除、撤回、下一回合使旧媒体许可失效。异步响应提交前复核 revision，防止结束后复活。

## 4. HTTP 契约

所有响应为 JSON，错误 `{error:{code,message}}`；静态媒体单独返回内容类型。客户端不能传入自己的 owner、检查结果或合法动作。

| 接口 | 输入／输出 |
|---|---|
| GET /api/config | 返回 csrf、模式可用性、课程元数据、固定文案、设备说明；没有密钥 |
| POST /api/sessions | `{mode:"fixed"或"dynamic",provider:"demo"或"live"}` → 会话 |
| GET /api/sessions/:id | 本身份会话状态、许可后回应、证据、摘要 |
| POST /api/sessions/:id/turns | `{requestId,revision,text}` 或 `{requestId,revision,audio:{base64,mimeType}}` → 会话；重复键仅在同操作、同内容且结果仍为当前回合时复用，冲突或过期 409 |
| POST /api/sessions/:id/help | `{requestId,revision,kind:"instruction"或"keyword"或"starter"或"example"}` → 会话 |
| POST /api/sessions/:id/skip | `{requestId,revision}` → 跳过目标后的会话 |
| POST /api/sessions/:id/decision | `{requestId,revision,choice:"apples"或"bananas"或"none"}` → 完成或选择说明，不计口语成功 |
| POST /api/sessions/:id/stop | 取消当前回合、返回结束摘要；幂等 |
| DELETE /api/sessions/:id | 删除原始文本、尝试、回应、私有音频和会话 |
| GET /api/sessions/:id/media/:mediaId | 身份、revision、状态、摘要及有效期验证后返回音频 |
| POST /api/sessions/:id/events | `{revision,type,elapsedMs}` → 记录播放开始／结束／失败；客户端观测不等于可信服务指标 |

会话公开对象核心字段：`id,revision,status,step,mode,provider,progress:{current,total},response:{text,source,fallbackReason,audioUrl,audioSource,audioReviewStatus},attempts,helpHistory,summary,usage,playbackEvents`。状态为 active/completed/stopped；step 为 apples/bananas/ask/choose/done，技术故障记在尝试中而不改变教学进度。前端只呈现 response，不接收被拒候选；理解结果只允许约定四字段。

## 5. 语音和供应商

浏览器按实际支持选择 audio/webm;codecs=opus 或 audio/mp4 等，限制 60 秒与 8 MiB；服务端 FFmpeg 限定输入解码器、仅用管道、限制时间和输出体积，转为单声道 16k PCM WAV 后识别。录音期间停止播放，切后台、退出和卸载页面停止所有轨道。麦克风拒绝提供文字调试或退出，不记录语言错误。播放失败显示点击重试，不伪造已播放事件。

模型适配优先支持 OpenAI 兼容 HTTP 和 Anthropic Messages；配置独立指定理解、生成及检查模型。ASR 使用配置的 Qwen 兼容输入音频接口；TTS 使用百炼多模态合成接口。所有地址由服务器环境设置，不接受浏览器传入地址。录音与 TTS 内容发送至供应商前需明确本地调试数据说明。

2026-10-03 真实接入确认百炼 TTS 返回的 WAV 可使用长度占位。适配层仅接受已观察到的 `0x7fffffbf`／`0x7fffff9b` 组合与完整单声道 16 位 PCM 结构，校验采样率、字节率及采样对齐后补齐实际长度；其他坏文件拒绝。固定文件清单及哈希仍按完整文件校验。理解提示使用有效 JSON 示例，句式证据只接受布尔值；未完成句不从当前步骤补出喜好。

所有请求含 AbortSignal 和共享截止时间。响应体、音频和重试受限。生成／检查失败使用固定回退；退出直接取消请求。真实 ASR/TTS 没有配置即显式不可用。临时 TTS 下载仅允许配置的可信 HTTPS 主机，禁用任意重定向，防止模型 URL 触发内部网络请求。

已记录识别、理解、生成、检查、合成的服务请求耗时和整轮处理耗时（包含下载），下载未单独计时；浏览器播放事件单独记录，重听不伪造为首播延迟。超时和未播放单列。费用未知时记录供应商 usage 和调用次数，不记为零。单服务进程及单次评估分别共享调用预算，重启或另起进程会重置，不是账户级花费上限。

固定话术不在在线回合临时合成，只使用预制文件；缺文件时保留文字并显式标记。动态合成失败退回当前合法固定文本及已有固定音频。临时媒体总上限 32 MiB、有效期 15 分钟，按旧条目淘汰；停止后不再播放，包括安全分支仅显示固定支持文字。

## 6. M2—M4 最小扩展设计

关系对象：家庭、儿童昵称、授权、分配、来源材料及定位、边界版本、任务版本、固定媒体审核、动态策略版本、会话、尝试、帮助、回应许可、用量和删除任务。所有儿童数据经家庭归属校验。课程角色权限与儿童数据权限分开。

内容发布：文本／文本 PDF → 来源范围检查 → 标注显式／出现／推断／人工补充 → 理解与产出边界 → 人工修改 → 有限任务图及动态策略 → 固定试听与动态回归 → 不可变发布版本。缺页、无法读取及未审核分支阻断发布；撤回优先于普通版本更新。

第三单元锁定为未见材料，人工记录制作、审核、试听及返工主动时间，与同质量人工方式比较。解析 PDF、完整编辑器、邀请与真正授权界面归 M2/M3；测试映射中明确标记尚未实现。

## 7. 官方资料核对

核对日期：2026-10-02。资料证明接口设计依据，不证明本账户已开通、价格已确认或儿童效果达标。

- Node 测试：[Node 官方](https://nodejs.org/docs/latest-v22.x/api/test.html)。
- 语音识别：[百炼 Qwen-ASR](https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference)。
- 语音合成：[百炼 Qwen-TTS](https://help.aliyun.com/zh/model-studio/qwen-tts-api)。
- 浏览器格式：[MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static)。
