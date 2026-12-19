# 课程资源操作手册 · 迁移 035

广州新部署优先使用[单机部署与升级脚本](DEPLOYMENT.md)。下文的手动初始化步骤供独立排障和手工管理的环境使用，首次安装只选一种方式。

## 先区分两种场景

- 广州新环境直接初始化空库和独立课程资源桶，用课程包传入允许交付的课时与素材。无需上传本机业务库，也无需先把本机全部教材迁走。
- 原环境原地升级时，先成套备份。数据库迁移只增加表和引用，不上传任何文件。存量文件迁移是另一个显式命令，完成后教材原件和预览图的旧二进制字段会置空。停写期间使用完整备份回退。

当前验证覆盖真实临时 PostgreSQL、模拟对象存储、回放缓存和离线故障测试。广州 Docker、COS 内网和实际权限、证书续期、手机录音与真实语音服务需要现场验收。

## 广州 COS 配置

服务器可在腾讯云账号 A，存储桶和访问密钥由账号 B 管理。在 B 的广州地域新建私有读写桶，开启阻止公共访问，保持版本控制从未开启。桶名包含 B 的 APPID，例如 `speaking-assets-1250000000`。用 B 下独立的 CAM 子用户给应用授权，无需把 A 的主账号密钥交给应用。桶策略也要检查有无公开授权。程序检查 ACL 和版本状态，无法代替桶策略审计。[版本状态说明](https://cloud.tencent.com/document/product/436/43804)和[禁止覆盖的适用条件](https://cloud.tencent.com/document/product/436/7749)。

首轮只需要课程桶。每组变量在下表前缀后拼接 `BUCKET`、`REGION`、`SECRET_ID`、`SECRET_KEY`。地域默认 `ap-guangzhou`。所有身份只对对应桶授予 `cos:GetBucketACL`、`cos:GetBucketVersioning` 及下表权限。

| 用途 | 参数前缀 | 额外授权 |
| --- | --- | --- |
| 课程原件、预览、配图及固定语音 | `SPEAKING_ASSETS_COS_` | `courses/*` 的 `cos:PutObject`、`cos:GetObject`、`cos:DeleteObject`。不要配置统一过期删除 |
| 可选学生原音 | `SPEAKING_RECORDINGS_COS_` | 桶级 `cos:GetBucketLifecycle` 和 `student-recordings/*` 的 `cos:PutObject`、`cos:GetObject`、`cos:DeleteObject` |
| 单次备份工具 | `SPEAKING_BACKUP_COS_` | `bundles/*` 的 `cos:PutObject` 和 `cos:GetObject`，仅下载时只需读取 |
| 恢复演练 | `SPEAKING_RESTORE_COS_` | 全新 `speaking-restore-*` 桶的 `courses/*` 前缀，仅 `cos:PutObject` 和 `cos:GetObject` |

启用回听时，先在单次部署进程用额外具备 `cos:PutBucketLifecycle` 的专用身份运行 `npm run recordings:configure-cos`。首次写入 30 条按前缀到期的规则，期限为留存天数加两天。重复执行只校验，已有不同规则时拒绝写入。常驻应用只使用上表权限。未启用时留空录音桶名和凭据，不影响实时识别和测评。

直接运行 Node 时显式设置 `SPEAKING_STORAGE_PROVIDER=cos`，Compose 从 `deploy/.env` 读取此项。内网限制默认开启，连接时检查每次新解析的 IPv4 地址，仅允许 10.0.0.0/8、169.254.0.0/16 和 100.64.0.0/10，禁用代理与切换备用域名。按[腾讯云轻量服务器内网说明](https://cloud.tencent.com/document/product/1207/44569)在实际应用容器中确认解析。只测 DNS 可用 `npm run cos:check -- --dns speaking-assets-1250000000 ap-guangzhou`，替换成真实桶名，无需凭据。仅在明确允许公网的独立环境设置 `SPEAKING_COS_REQUIRE_INTERNAL=false`，内网检查命令仍按内网标准执行。学生设备访问应用、应用访问外部语音服务仍可能使用公网。

**已有 OSS 环境请保留 `SPEAKING_STORAGE_PROVIDER=oss`。** 不同时填写两套桶名和凭据。更改环境变量不会复制远端对象。应用启动时会抽查 COS 中一份已登记课程资源，完整性以备份恢复逐项校验为准。原地迁移命令仅处理库中及磁盘上的旧资源。跨服务迁移课程可从原环境成套备份，在隔离库和新桶恢复核对。学生原音不随备份迁移，须在旧环境完成授权撤回、到期和清理安排后再退役。

## 广州测试环境

以下命令从解压后的项目根目录执行。需要 Docker Compose、独立的应用密钥、私有课程资源桶和浏览器信任且匹配访问地址的证书。模板默认只绑定主机回环地址。保持访问范围限制在测试设备，确认云防火墙策略后再调整绑定。不要把测试机器的环境文件、证书私钥、备份或数据库目录复制进代码仓库。

1. 首次准备配置。在空白部署目录使用以下命令，不覆盖已有配置。

```bash
umask 077
cp -n deploy/compose.env.example deploy/.env
cp -n .env.example deploy/.env.app.local
chmod 644 deploy/init-app.sql
mkdir -p deploy/tls
```

2. 在 `deploy/.env` 分别填写随机的数据库管理密码、应用数据库密码和 `SPEAKING_APP_URL`。两个密码可分别运行 `openssl rand -hex 32` 生成。应用地址示例为 `https://203.0.113.10`，替换为实际地址，不含尾斜杠。放入 `deploy/tls/fullchain.pem` 与 `deploy/tls/privkey.pem`。本模板直接加载证书，未自动签发或续期。证书替换后重启代理并验证新有效期。
3. 在 `deploy/.env.app.local` 填写独立的 `SPEAKING_AUTH_SECRET`、学习内容保留天数和课程桶参数。Compose 覆盖数据库地址、端口、代理信任和应用地址。独立保管认证密钥，已有模型凭据的解密依赖它。语音开关初始关闭，真实服务验收再配置。不要在常驻应用环境保存备份桶或恢复桶凭据。
4. 初始化和启动。数据库初始化脚本只在首次创建空卷时创建应用角色和数据库。已有库按升级流程操作。平台账号只在空库首次引导一次，密码在终端交互输入。

```bash
cd deploy
docker compose config --quiet
docker compose build app
docker compose run --rm --no-deps app npm run cos:check
docker compose up -d db
docker compose run --rm app npm run db:migrate
docker compose run --rm app npm run db:bootstrap -- platform_admin
docker compose run --rm app npm run ops:check
docker compose up -d app proxy
docker compose ps
```

5. 代理与应用共用网络命名空间，应用继续监听 `127.0.0.1:4173`。宿主机只映射 443。测试设备需要在防火墙允许的范围内访问宿主机，必要时将 `SPEAKING_BIND_ADDRESS` 改成主机实际可绑定的网卡地址，再重建应用与代理。验证 `/health/ready`、`/device-check` 和 `/login`。设备检查只验证麦克风和回放。随后导入样例课程，核对图片、发布、布置任务、练习和教师报告。
6. 初次验收用测试账号。验证语音前单独设置模型、机构服务周期与额度、录音授权和 `SPEAKING_CLASSROOM_ENABLED`。重建应用和代理后核实课程、配图、固定语音与练习进度。不要删除命名卷。

## 已有阿里云 OSS 环境

沿用原来的 OSS 环境变量，跳过上面的 `cos:check` 步骤。

| 用途 | 参数前缀 | 建议范围 |
| --- | --- | --- |
| 独立课程桶 | `SPEAKING_ASSETS_OSS_` | 读取桶 ACL，对 `courses/*` 上传、读取和清理。禁止公共访问，避免设定统一到期删除 |
| 可选录音桶 | `SPEAKING_RECORDINGS_OSS_` | 沿用现有专用桶及生命周期规则，不与课程或备份混用 |
| 独立备份桶 | `SPEAKING_BACKUP_OSS_` | 仅备份工具，读取桶 ACL，对 `bundles/*` 写入与回读。下载可单独使用只读凭据 |
| 隔离恢复桶 | `SPEAKING_RESTORE_OSS_` | 指向全新私有测试桶，名称以 `speaking-restore-` 开头，使用独立凭据 |

每个前缀分别拼接 `BUCKET`、`REGION`、`ACCESS_KEY_ID`、`ACCESS_KEY_SECRET`。地域默认 `oss-cn-guangzhou`。用不同的测试与生产桶。首轮无需启用录音留存。课程桶未配置时，本机延用原存储，已有外部资源或配置 `SPEAKING_ASSETS_REQUIRED=true` 时应用拒绝无桶启动。启动只检查配置与私有 ACL，实际读写、删除和网络时延须另测。

## 备份、迁移与恢复

日常任务可使用[在线备份与轮换](DEPLOYMENT.md#每日在线备份)。以下是单独的停写操作，在项目根目录运行，使用本机环境变量或已忽略的 `.env.local`。容器内使用 `docker compose -f deploy/compose.yaml run --rm app npm run resources -- ...`，备份位于命名卷 `/app/backups`。备份与迁移先停应用和后台写入，保留数据库运行。参数 `--confirm-stopped` 为人工确认，脚本不会自动停写。示例目录每次改用新名称，确保父目录存在。

```bash
npm run resources -- plan
npm run resources -- backup backups/before-035 --confirm-stopped
```

将命令输出的清单摘要独立保存。后续针对该份备份的验证、上传、下载、迁移或恢复命令需设置环境变量 `SPEAKING_BUNDLE_SHA256`。备份包含数据库中的敏感信息，目录及副本按私有数据保护。课程包不能替代备份。学生原音不纳入归档，数据库中可能仍有临时音频、录音索引、学习内容与加密的服务凭据。

```bash
npm run resources -- verify backups/before-035
npm run db:migrate
npm run resources -- plan
```

**仅做结构升级可以到此结束。** 如需将旧资产迁到当前对象存储，在 035 上再创建一份与迁移目标匹配的新备份。确认有足够的备份空间、对象权限与回退副本。旧配图继续保留，本工具不主动删除本地文件。

```bash
npm run resources -- backup backups/before-copy --confirm-stopped
# 将 SPEAKING_BUNDLE_SHA256 换为本次新摘要
npm run resources -- verify backups/before-copy
npm run resources -- migrate backups/before-copy --confirm-stopped
npm run resources -- plan
```

迁移逐个上传并回读校验，最后在同一事务切换引用。未提交对象保留为 pending，应用恢复运行后清理超过 24 小时的遗留对象。旧固定台词由发布补齐流程按版本与音色复用，存量迁移命令不会重发语音请求。迁移后检查课时编辑、批量编课、教材下载与预览、发布历史、导入导出和权限。再生成新的成套备份，并将摘要切换至该份备份。

### 独立副本和演练

以下操作仅在明确指定的备份桶执行。上传按清单摘要分目录，每份自包含，清单最后写入。每次全量上传并回读会产生流量，未配置自动轮换。下载必须使用不存在的新目录。

```bash
npm run resources -- push backups/after-copy --confirm-backup-bucket
npm run resources -- pull backups/drill-copy --confirm-backup-bucket
npm run resources -- verify backups/drill-copy
npm run resources -- restore-drill backups/drill-copy --confirm-test-restore
```

恢复前填写独立空库 `SPEAKING_RESTORE_DATABASE_URL`，数据库名以 `speaking_restore_` 开头。同时指定不存在的 `SPEAKING_RESTORE_ART_DIR`。若清单有外部对象，指定独立恢复桶及凭据，保留原课程桶名称供防误用检查。恢复在空库中进行，核对数据库资源引用与归档、回读目标对象校验摘要。任何失败都保留故障现场，改用全新的空库、目录及空桶重试。

演练程序不会切换线上连接。恢复后的应用必须使用恢复桶和恢复配图目录，隔离真实录音桶及付费服务。核对账号、课程、发布活动、图片和学习记录，重放备份之后的删除与撤权记录并清理到期内容。若演练中止或需回退，保留旧库与原桶。在无新增业务写入时可切换到核验后的旧版恢复副本，034 副本需使用对应旧代码或先升级。已有新写入时先对账并同步增量，不可直接覆盖。
