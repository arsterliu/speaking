# 广州单机部署与升级

适用于第一次部署到广州轻量服务器。入口为部署包根目录下的 `deploy/manage.mjs`，需要 Linux、Node.js 22.17 及以上、`flock`、本机 Docker Engine 和支持 [Compose up 等待健康检查](https://docs.docker.com/reference/cli/docker/compose/up/) 与 [JSON 配置输出](https://docs.docker.com/reference/cli/docker/compose/config/) 的 Compose 插件。管理脚本使用本机 Docker 套接字，不安装系统软件、不变更防火墙、不操作 OpenClaw。

宿主机管理命令只使用 Node.js 内置模块，无需在服务器项目目录运行 npm install。移除 OpenClaw 后再次确认 `node --version`，使用 NVM 时保留对应 Node 版本。原部署工具的 `release.json` 结构沿用，已有部署需先单独更新部署层。新机器直接使用新版整包。

## 首次准备

把包传到服务器的空目录，核对发布时给出的 SHA256 后再解压。保留这里的目录，后续升级不在原目录解压覆盖。下例中将文件名和访问地址换成实际值。

```bash
node --version
command -v flock
umask 077
read -rp '本次部署包路径: ' PKG
sha256sum "$PKG"
# 与本次发布的 SHA256 核对一致后再继续
tar -xzf "$PKG"
cd speaking
node deploy/manage.mjs init https://你的实际访问地址
```

1. 保存好 `deploy/.env` 和 `deploy/.env.app.local` 的独立安全副本。脚本生成两个数据库密码和认证密钥，不会输出密钥。应用认证密钥也用于解密已保存的模型配置。重复运行 init 不会覆盖文件。
2. 在 `deploy/.env.app.local` 中填写 [COS 课程桶及专用子用户配置](COURSE_STORAGE_OPERATIONS.md#广州-cos-配置)。录音留存可暂不开启。备份桶、演练桶凭据仅在独立操作时提供。语音开关初始关闭。
3. 将匹配访问地址的证书链和私钥放入 `deploy/tls/fullchain.pem` 和 `deploy/tls/privkey.pem`。使用 IP 时证书必须包含该 IP。私有测试 CA 可另放 `deploy/tls/ca.pem` 供主机探测，测试手机也须信任该 CA。模板不自动签发和续期证书。私钥不使用交互口令。
4. 默认仅监听主机回环地址。需要手机访问时，先在云防火墙限制测试来源，再把 `deploy/.env` 的 `SPEAKING_BIND_ADDRESS` 设为实际网卡地址或 `0.0.0.0`。公网地址可能由云平台映射，主机不能直接绑定时不要将其填写为网卡地址。访问来源 `SPEAKING_APP_URL` 仍填实际 HTTPS 地址。

```bash
chmod 600 deploy/.env deploy/.env.app.local deploy/tls/privkey.pem
node deploy/manage.mjs check
node deploy/manage.mjs install --admin platform_admin
node deploy/manage.mjs status
```

check 检查主机、端口、配置完整性、证书与私钥是否配对。install 构建镜像、检查 COS、初始化数据库、执行迁移、交互创建管理员、启动应用和代理，并使用真实域名或 IP 校验证书及 HTTPS 就绪接口。首次失败可修复后重试 install。检测到未由本工具管理的既有实例或数据卷时，先核实归属，沿用[已有环境操作手册](COURSE_STORAGE_OPERATIONS.md)，不要删除卷。

从测试手机访问 `/login` 和 `/device-check`，再用测试账号导入课程包、核对课稿和图片，验证发布、练习、报告及重建后的资源读取。主机检查成功不代表外部设备可达、COS 对象权限完整或真实语音服务可用。

## 平台运维页面

使用平台管理员账号，在「系统设置 → 系统运维」打开 `/admin/operations`。可手动刷新，服务端在 5 秒内复用同一份采样。读取页面不会写入 COS、调用语音供应商、拉取原始日志或启动备份。

- 系统 CPU 为运行环境短时间采样，内存按系统总量与空闲量计算，可能包含文件缓存。应用进程单独显示常驻内存。数据盘按应用数据目录所在文件系统统计，可能和 Docker 镜像盘不同。容器限额及独立用量仍以 `node deploy/manage.mjs status` 为准。
- PostgreSQL 就绪检查校验迁移版本。登录授权依赖数据库，完全断库时需从主机排障。页面上某项读取失败时，其他可用数据继续显示。
- 语音数据只汇总最近 24 小时全平台的课堂调用记录。评测收到响应后仍可能无法评分。已有异常记录或超过两分钟结果未知的调用列入待确认。仅记录了响应耗时的调用进入平均值。异常列表仅显示固定分类、汇总次数和时间，服务请求及后台清理异常从本进程启动开始统计。
- 课程资源数量仅计已登记的就绪对象，不表示完整桶容量。仅在主动执行下方探测后才有对应 COS 读写结果。切换桶或地域后需重新探测。
- 日常备份状态从 `deploy/.state/monitor/` 单独只读挂载。目录内仅有运行状态、时间及远程上传标识。页面不会访问备份目录或部署凭据。超过 36 小时没有新结果或任务运行超过两小时需检查计时器和日志。首次没有记录时，不据此判断任务是否启用。

本版变更了 Compose 和主机备份脚本。若已用旧版部署，需单独更新部署层并重建应用和代理，先保留原配置、证书、部署状态和命名卷。全新安装直接使用本版部署包。

## COS 实际读写验收

在项目根目录执行，启动检查默认只读。以下命令会显式创建一个随机的 4 KiB 探测对象，核对完整内容、删除并确认对象已不存在，输出各步骤耗时。只接受已通过内网解析的课程桶和录音桶，不向备份或恢复桶申请删除权限。

```bash
docker compose -f deploy/compose.yaml exec -T app npm run cos:check -- --probe assets
# 启用了录音留存和生命周期后再执行
docker compose -f deploy/compose.yaml exec -T app npm run cos:check -- --probe recordings
```

上传结果不确定时不会尝试删除，删除失败或无法确认时输出待检查的探测对象键。请只核对对应键，禁止按整个目录清理。此测试不使用任何学生数据，也不能替代真实课程导入与手机回听验收。

## 每日在线备份

安装完成后可单次试跑。默认只写入本机 Docker 备份卷的 `backups/scheduled/`，保留最近 3 份已校验日常备份，可设 1 到 30 份。升级备份、手动备份、异常目录和 COS 副本都不在本地自动删除范围内。

```bash
umask 077
cp -n deploy/backup.env.example deploy/.env.backup.local
chmod 600 deploy/.env.backup.local
node deploy/manage.mjs backup
node deploy/manage.mjs status
```

需要独立远程副本时，在 `deploy/.env.backup.local` 设置 `SPEAKING_DAILY_MODE=remote`，填写专用备份桶四项配置。保持常驻应用的备份凭据为空。只有本次备份容器收到这些环境变量。远程上传按摘要分目录，清单最后上传，每个文件回读校验。缺少权限、内容不符或传输失败会报错并保留旧副本。COS 备份桶的保存期限需另外规划，避免无限增长。

日常任务用 [PostgreSQL 导出快照](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-SNAPSHOT-SYNCHRONIZATION) 和 [pg_dump 的 snapshot 参数](https://www.postgresql.org/docs/17/app-pgdump.html) 保持数据库归档和课程清单一致。任务不停止课堂应用。若复制期间有对象已被清理，任务会失败，不能视为可恢复的备份。备份不复制学生原音，但数据库可能含录音索引、学习记录与加密凭据。按敏感数据保管。每次备份均为全量，先核对空间和低峰时段的实际负载。

单次验证通过后再按需启用 systemd。默认每天北京时间 03:30 运行，关机错过的任务在计时器恢复后补跑。以下命令在广州服务器上由具备系统管理权限的用户执行。

```bash
node deploy/manage.mjs timer
install -m 0644 deploy/.state/speaking-backup.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now speaking-backup.timer
systemctl list-timers speaking-backup.timer
journalctl -u speaking-backup.service -n 40
```

服务使用生成时的 Node 绝对路径。更换 Node 版本或移动目录后重新生成、安装并重启计时器。备份和部署共用互斥锁，冲突时退出，不会并发执行。失败可从 systemd 服务状态、日志和 `node deploy/manage.mjs status` 查看。未配置外部消息推送。摘要记录在 `deploy/.state/backups.log` 和备份目录的 `scheduled.json`，应另外保存可信副本。失败遗留的 `.partial-*` 目录需核对后处理。停止定时任务可执行 `systemctl disable --now speaking-backup.timer`。

## Caddy 静态资源压缩

Compose 使用 `deploy/Caddyfile.test`。Caddy 根据浏览器声明的能力对 JS、CSS、SVG 使用 Zstd 或 Gzip。Node.js 直连返回原文，负责生成带版本的资源地址和缓存头。登录页、会话接口和录音不在这条压缩规则内。首次安装直接使用随包提供的配置。

**已有服务器首次切换到代理压缩时**，先在维护窗口更新主机代理文件，再按下节升级应用。普通升级会逐字节检查部署文件。请从已独立核对 SHA256 的同一发布包提取配置，保留原始换行，不要直接覆盖现有目录。

1. 在安装根目录执行以下检查。将包路径换成实际值。`diff` 有差异时会返回 1，核对差异应只有新增的 `encode` 块。若还有域名、证书路径、代理目标或其他定制差异，先核对部署方案，勿覆盖。

   ```bash
   candidate=$(mktemp deploy/Caddyfile.candidate.XXXXXX)
   tar -xOzf /path/to/new.tar.gz speaking/deploy/Caddyfile.test > "$candidate"
   diff -u deploy/Caddyfile.test "$candidate"
   ```

2. 确认变更后，在同一终端用运行中的代理容器校验候选配置。以下命令仅在校验和备份都成功后替换主机文件。记录备份路径。

   ```bash
   docker compose --env-file deploy/.env -f deploy/compose.yaml exec -T proxy \
     caddy validate --adapter caddyfile --config - < "$candidate" &&
     backup=$(mktemp deploy/Caddyfile.previous.XXXXXX) &&
     cp -p deploy/Caddyfile.test "$backup" &&
     echo "$backup" &&
     mv "$candidate" deploy/Caddyfile.test
   ```

3. 执行正常应用升级。升级会重建代理容器，单独替换主机文件不会让已挂载的旧文件自动切换。用浏览器开发者工具禁用缓存后刷新登录页，检查 `/_ui/<版本>/workspace.js` 返回 `Content-Encoding: zstd` 或 `gzip`、`Vary: Accept-Encoding` 和 `immutable`，登录页仍为 `no-store`。
4. 如需撤销代理改动，应用镜像回滚不会恢复主机配置。用备份还原 `deploy/Caddyfile.test`，若代理已重建且应用运行正常，执行 `docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --no-deps --force-recreate proxy` 并复查 HTTPS。下次升级前仍需核对部署文件一致性。

## 升级和回滚

在原安装目录运行。使用可信来源的应用部署包和独立核对的摘要。先选无学生练习的维护窗口。不要同时手工操作 Compose 或启动其他写入进程。

```bash
node deploy/manage.mjs upgrade /path/to/new.tar.gz --sha256 实际的64位摘要
node deploy/manage.mjs status
```

- 构建前检查包摘要和路径，隔离解包。主机的 Compose、数据库初始化文件、代理配置和管理脚本如有变化，普通应用升级会拒绝，需单独评估部署层改动。脚本仅更新应用镜像，不会覆盖主机密钥或配置。
- 在旧服务在线时构建新镜像，检查存储、镜像和磁盘。随后停代理和应用，用原镜像生成成套备份并重新校验，成功后才执行迁移。备份在 Docker 的 `backups` 命名卷中，目录和摘要记录在 `deploy/.state/backups.log`。另存摘要和备份到独立介质，避免单机丢失。备份不含学生原音。
- 新版本必须通过运行预检、应用健康检查和代理 HTTPS 探测。失败时，数据库版本未变化才尝试恢复旧应用。若存储、网络或证书仍有故障，旧版也可能无法恢复。数据库版本已变化或不可核实时，保留现场，禁止将旧数据直接覆盖回线上。
- `rollback` 仅适用于数据库结构版本相同的上一个镜像，执行前仍会停写并备份。只切换应用代码，保留现有数据和配置。若应用数据语义有变化，先核对兼容性。
- `recover` 用于升级意外中断且旧结构仍匹配的情况。已完成迁移时修复故障后可执行 `resume`，它要求已有校验备份且数据库与目标版本匹配。两者都失败时，按[隔离恢复说明](COURSE_STORAGE_OPERATIONS.md#独立副本和演练)恢复到新库与独立桶，对账后再切换。

```bash
node deploy/manage.mjs rollback
# 以下命令按需单独运行
node deploy/manage.mjs stop
node deploy/manage.mjs start
docker compose -f deploy/compose.yaml logs --tail 80 app proxy db
```

stop 停止应用与代理，保留数据库运行。start 重新加载当前镜像和配置。日常发布请使用管理脚本，避免直接在初次解压目录重建旧代码。保留 `deploy/.state`、当前及上一个镜像、命名卷和备份。不要执行带删除卷的清理命令。

## 4 核、3.6 GiB 主机初始配置

| 服务 | CPU 上限 | 内存上限 | 其他限制 |
| --- | ---: | ---: | --- |
| 应用 | 2.25 核 | 1408 MiB | Node 老生代 768 MiB，临时目录使用 192 MiB 内存文件系统，计入容器内存 |
| PostgreSQL | 1.25 核 | 896 MiB | 共享缓冲 192 MiB，最多 30 个连接，单次排序等操作的 work_mem 为 4 MiB |
| Caddy | 0.5 核 | 160 MiB | 只通过应用容器映射 443 |

三个服务分别设置 [Docker 日志轮换](https://docs.docker.com/engine/logging/drivers/json-file/)，每份 10 MiB，每个容器保留 3 份。status 仅查询本项目容器。现有固定语音热缓存沿用 7 天、128 MiB 上限。容量参数是小范围测试起点，尚未做真实并发压测。构建镜像和一次性运维容器有额外开销。

预检要求至少 2 核、3 GiB 总内存和 3 GiB 可用磁盘。升级额外估算数据库、旧配图与已登记课程对象所需的备份空间，估算无法覆盖所有构建缓存和并发写入。每次升级会保留本机备份和镜像，当前未自动轮换，定期检查 `df -h` 和 `docker system df`。服务器上的其他进程仍需单独核对。

## 在开发机生成下一份部署包

```bash
node --test tests/deployment.test.mjs tests/scheduled-backup.test.mjs
npm run deploy:package -- output/speaking-release-新的版本号.tar.gz
```

开发机需要支持 USTAR 的系统 `tar`。打包脚本按允许清单收集文件，检查相对模块引用，逐项回读归档后打印 SHA256。输出路径必须是新文件。将部署包和课程包分开管理。
