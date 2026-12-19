# Speaking 广州轻量服务器部署手册

**首次安装 · 版本 035 · Windows → OpenCloudOS x86_64 → 广州 COS**

目标是让你在自己的手机上，用受信任的 HTTPS 地址登录、录音回放，并在云端看到导入的课程和图片。第 01–08 步完成基础验收，第 09 步开通真实语音，第 10 步配置备份。已有部署请先看第 11 步。

> **适用范围**　单机、空环境、固定公网 IPv4、限定来源的内部试用。下面按 root 登录和 SSH 22 编写。没有域名时使用自建测试证书，只给受控设备安装。面向公众开放前，另行核实接入及备案要求，准备正式证书和续期方案。

## 01　认准部署包和执行位置

| 在哪里操作 | 需要准备什么 |
| --- | --- |
| Windows 电脑 | PowerShell、OpenSSH、部署包、测试证书工具，以及从本机系统单独导出的课程 ZIP |
| 腾讯云控制台 | 轻量服务器公网 IPv4、SSH 登录方式、测试网络的公网出口 IP、广州 COS 桶与 CAM 子用户 |
| 广州服务器 | 已知 4 核、3.6 GiB 内存，上次约 18 GiB 可用磁盘。重新核对当前状态 |
| 测试手机 | 连接已放行的 Wi-Fi，使用系统浏览器，允许麦克风 |

这份手册对应 `speaking-guangzhou-operations-035.tar.gz`，大小 10,838,822 字节。包内旧示例写了 `node-035`，本次按这里的文件名和 SHA256 执行。换包后必须使用新包对应的摘要。

**Windows · PowerShell**　保留此窗口，后续上传证书还会用到变量。首次 SSH 连接先通过可信的控制台核对主机指纹。使用密钥登录时给 ssh 和 scp 分别加 `-i` 和本机密钥路径。

```powershell
Set-Location 'D:\workspace\personal\speaking'
$Package = '.\output\speaking-guangzhou-operations-035.tar.gz'
$Expected = 'a3073e956cf288745e4276840f9aa2d531bd6b6658a03beb042e4459491ce465'
if ((Get-FileHash -LiteralPath $Package -Algorithm SHA256 -ErrorAction Stop).Hash -ne $Expected) {
    throw '文件校验失败，请确认版本'
}
Get-Command ssh, scp
$ServerIp = (Read-Host '广州服务器公网 IPv4').Trim()
if ($ServerIp -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or !($ServerIp -as [ipaddress])) {
    throw '请输入有效的 IPv4 地址'
}
ssh "root@$ServerIp"
```

**分清执行位置**　登录后提示符变成 `[root@… ~]#`，这里执行 Bash。需要 PowerShell 时可先输入 `exit` 返回，上传完再用 `ssh "root@$ServerIp"` 登录。下面各组命令逐组执行，遇到报错先停下。包含 read、安装确认或密码提示的命令请逐行执行，等输入完成再继续。

## 02　先限制访问，再建课程桶

**轻量服务器控制台 · 账号 A**　打开广州实例的防火墙。保留可用的 SSH 规则，新增 TCP 443，仅放行测试电脑和手机所在网络的公网出口 IPv4，单个地址用 `/32`。检查已有规则有没有向所有来源开放 443。手机切换到蜂窝网络后出口可能变化。无需为此项目放行 80、4173、5432 或 Docker 管理端口。

**对象存储控制台 · 账号 B**　两个账号可以相同。若分属不同账号，桶、APPID、子用户和 API 密钥都取自 B。服务器通过应用凭据访问桶。

1. 新建标准 COS 存储桶，地域选广州 `ap-guangzhou`，私有读写，阻止公共访问。记录含 APPID 的完整桶名，如 `speaking-assets-1250000000`。
2. 保持版本控制从未开启。已开启又暂停的桶请另建新桶。课程文件需要[禁止覆盖同名对象](https://cloud.tencent.com/document/product/436/7749)，不要对 `courses/` 设置统一过期删除。
3. 在访问管理 CAM 新建仅供应用调用 API 的子用户，创建自定义用户策略并关联该用户。按[腾讯云 COS 资源和操作定义](https://cloud.tencent.com/document/product/598/69901)填写。下方两行资源都要将 `1250000000` 改为 B 的 APPID、`speaking-assets-1250000000` 改为实际完整桶名，保留末尾路径。
4. 为此子用户创建 API 密钥，安全保管 SecretId 和 SecretKey。检查子用户没有额外的全桶管理策略。不要把密钥粘到聊天、代码库或命令行中。

**CAM · 自定义策略 JSON**　第一条读取桶配置，第二条只对课程前缀提供读写与清理权限。可对照[腾讯云用户策略示例](https://cloud.tencent.com/document/product/436/31923)。

```json
{
  "version": "2.0",
  "statement": [
    {
      "effect": "allow",
      "action": ["name/cos:GetBucketACL", "name/cos:GetBucketVersioning"],
      "resource": ["qcs::cos:ap-guangzhou:uid/1250000000:speaking-assets-1250000000/*"]
    },
    {
      "effect": "allow",
      "action": ["name/cos:PutObject", "name/cos:GetObject", "name/cos:DeleteObject"],
      "resource": ["qcs::cos:ap-guangzhou:uid/1250000000:speaking-assets-1250000000/courses/*"]
    }
  ]
}
```

**暂时只建一个桶**　业务关系数据在本机 PostgreSQL 命名卷，课程原件、配图、预览和固定语音用课程桶。作业原音回听需要独立录音桶。日常备份可先写本机，独立备份桶另配。服务器磁盘仍会存数据库、镜像、缓存和备份。

## 03　核对主机与内网

**服务器 · Bash**

```bash
cat /etc/os-release
uname -m
nproc
free -h
df -h / /opt
ss -lntp
command -v node flock tar openssl curl vi getent
node --version
timedatectl status
read -rp '广州 COS 完整桶名（含 APPID）: ' ASSETS_BUCKET
getent ahostsv4 "$ASSETS_BUCKET.cos.ap-guangzhou.myqcloud.com"
```

**通过条件**　至少 2 核、3 GiB 总内存、部署目录和 Docker 存储所在分区各有至少 3 GiB 空闲。这是预检下限，首次构建及备份还需要额外空间。确认 443 没有被占用，时间准确。OpenClaw 可独立处理，部署不需要卸载它。

请按[腾讯云轻量内网说明](https://cloud.tencent.com/document/product/1207/44569)核对解析。项目接受 `10.0.0.0/8`、`169.254.0.0/16` 和 `100.64.0.0/10`。如返回公网地址或没有结果，先检查地域、桶名、云内 DNS。后续还要在应用容器里验证权限。

**仅在找不到 Node 或版本太低时执行**　此前这台机器用 NVM 安装过 22.22.0。管理脚本需要 Node.js 22.17 及以上。若已移除该版本且 NVM 还在，可先运行 `nvm install 22.22.0`。

```bash
export NVM_DIR=/root/.nvm
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
nvm use 22.22.0
node --version
command -v flock
```

## 04　安装 Docker 和 Compose

**服务器 · Bash**　已有可用 Docker 和 Compose 插件可直接做本节最后一组检查。宿主机不用另装 Python、PostgreSQL、Caddy，也不用在项目目录运行 npm install。

先查看版本和现有仓库。以下安装示例适用于使用 dnf、能匹配 Docker CE 软件源的 OpenCloudOS 环境。若实际系统不同，请按[腾讯云 Docker 安装指南](https://cloud.tencent.com/document/product/213/46000)选择匹配的系统版本。

```bash
cat /etc/os-release
dnf install dnf-plugins-core util-linux tar openssl vim-minimal
command -v curl || dnf install curl
dnf repolist
dnf list --showduplicates docker-ce docker-compose-plugin
```

**仅在没有 Docker CE 软件源时添加**　已存在同名文件时先检查已有配置。若仓库报 404 或版本不匹配，停止安装，核对当前系统版本及可用仓库，避免强改系统版本号。

```bash
if [ ! -e /etc/yum.repos.d/docker-ce.repo ]; then
  dnf config-manager --add-repo=https://mirrors.cloud.tencent.com/docker-ce/linux/centos/docker-ce.repo &&
  sed -i 's|download.docker.com|mirrors.tencentyun.com/docker-ce|g' /etc/yum.repos.d/docker-ce.repo
fi
dnf list docker-ce docker-compose-plugin docker-buildx-plugin
```

**确认包可用后安装**　按 [Docker 组件清单](https://docs.docker.com/engine/install/centos/)安装。遇到与现有容器或系统软件冲突时先取消，核对依赖。开启 Docker 会修改主机网络规则，保留 SSH 会话并复查防火墙。

```bash
dnf install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
```

**检查 Docker 并预拉镜像**　要求本机 Docker 可用，帮助中能看到 `--wait-timeout`。拉取报错请先处理网络或镜像源。首次构建还会访问 Debian 和 npm 仓库。

```bash
docker info --format '{{.ServerVersion}} {{.DockerRootDir}}'
docker compose version
docker compose up --help | grep -- --wait-timeout
docker pull node:22-trixie-slim
docker pull postgres:17-bookworm
docker pull caddy:2-alpine
docker system df
```

> **首次安装前**　不要手动执行 docker compose up 或 run。提前创建同名实例或数据卷会触发防覆盖检查。上面单独拉取镜像可以执行。

## 05　上传、验包和初始化

**Windows · PowerShell**　从 SSH 输入 `exit` 回到原窗口，确保 `$ServerIp` 和 `$Package` 仍有值。上传到 root 私有目录，若同名包已存在先核对，避免覆盖其他版本。

```powershell
scp $Package "root@${ServerIp}:/root/"
if ($LASTEXITCODE -ne 0) { throw '上传失败' }
ssh "root@$ServerIp"
```

**服务器 · Bash**　只在全新目录解包。下列命令包含摘要与目录保护。看到校验 OK 和解包完成再继续。

```bash
umask 077
PKG=/root/speaking-guangzhou-operations-035.tar.gz
EXPECTED=a3073e956cf288745e4276840f9aa2d531bd6b6658a03beb042e4459491ce465
if [ -e /opt/speaking ] || [ -L /opt/speaking ]; then
  echo '目录已存在，请先核对安装状态，不要覆盖'
elif printf '%s  %s\n' "$EXPECTED" "$PKG" | sha256sum -c -; then
  tar -xzf "$PKG" -C /opt && test -f /opt/speaking/deploy/manage.mjs && echo '解包完成'
fi
```

**仅首次初始化**　按提示只输入实际的公网 IPv4。脚本会补上 HTTPS。不能使用示例地址 `203.0.113.10`，不要加路径、端口或末尾斜杠。

```bash
cd /opt/speaking
read -rp '广州服务器公网 IPv4: ' SERVER_IP
node deploy/manage.mjs init "https://$SERVER_IP"
```

**服务器 · 编辑配置**　逐个打开 `vi deploy/.env` 和 `vi deploy/.env.app.local`。按 `i` 编辑、Esc 退出编辑，输入 `:wq` 回车保存。只修改已有字段，不要整段覆盖或重复追加。

| 文件 | 字段 | 首轮填写 |
| --- | --- | --- |
| `deploy/.env` | `SPEAKING_APP_URL` | 核对是 https:// 加实际公网 IP |
| `deploy/.env` | `SPEAKING_BIND_ADDRESS` | 完成来源白名单后，手机外测用 `0.0.0.0`。只做主机自测保留 `127.0.0.1` |
| `deploy/.env` | `SPEAKING_STORAGE_PROVIDER`、`SPEAKING_COS_REQUIRE_INTERNAL` | 分别保持 `cos`、`true` |
| `deploy/.env.app.local` | `SPEAKING_ASSETS_COS_BUCKET` | 完整桶名，含 APPID |
| 同上 | `SPEAKING_ASSETS_COS_REGION` | `ap-guangzhou` |
| 同上 | `SPEAKING_ASSETS_COS_SECRET_ID`、`SPEAKING_ASSETS_COS_SECRET_KEY` | 第 02 步创建的课程桶密钥，分别填入 |
| 同上 | `SPEAKING_CLASSROOM_ENABLED`、`SPEAKING_LEARNING_RETENTION_DAYS` | 首轮保持 `false`、`30`，启用前确认留存期限 |

Compose 会用 `deploy/.env` 中的地址覆盖应用模板里的本地地址。公网 IP 可能由云平台映射，绑定地址不要照抄公网 IP。备份、恢复和录音桶的凭据留空。

> **务必保存**　将两份配置加密备存到服务器之外。脚本已生成两个数据库密码及 `SPEAKING_AUTH_SECRET`。认证密钥还用于解密已保存的模型配置。保留原值，勿重跑 init 或把本地开发机的环境文件直接传上来。

## 06　给公网 IP 配置测试 HTTPS

Caddy 随容器部署，本版读取现有证书，不自动签发或续期。两种方式任选其一。浏览器必须信任签发者，且证书的 SAN 必须包含访问用的 IP 地址。

### 方式 A　受控设备使用独立测试 CA

**Windows · PowerShell**　退出 SSH 回到原窗口。从 [mkcert 官方发布页](https://github.com/FiloSottile/mkcert/releases)下载适合 Windows 电脑架构的程序，改名为 `mkcert.exe` 放在当前用户的 Downloads 目录。下列步骤使用全新的本地 CA 目录，`-install` 会将这套测试根证书加入本机信任。只在你管理的测试电脑上操作，保管好目录，勿同步到网盘。

```powershell
$Mkcert = Join-Path $HOME 'Downloads\mkcert.exe'
$Tls = Join-Path $env:LOCALAPPDATA "Speaking-Test-$ServerIp"
if (!(Test-Path -LiteralPath $Mkcert)) { throw '请先核对 mkcert.exe 路径' }
if (!$ServerIp -or (Test-Path -LiteralPath $Tls)) { throw '请检查公网 IP 或已有证书目录' }
New-Item -ItemType Directory -Path $Tls -ErrorAction Stop | Out-Null
$env:CAROOT = Join-Path $Tls 'private-ca'
New-Item -ItemType Directory -Path $env:CAROOT -ErrorAction Stop | Out-Null
& $Mkcert -install
if ($LASTEXITCODE -ne 0) { throw '安装测试 CA 失败' }
& $Mkcert -cert-file "$Tls\fullchain.pem" -key-file "$Tls\privkey.pem" $ServerIp
if ($LASTEXITCODE -ne 0) { throw '签发 IP 证书失败' }
Copy-Item -LiteralPath "$env:CAROOT\rootCA.pem" -Destination "$Tls\ca.pem" -ErrorAction Stop
Copy-Item -LiteralPath "$Tls\ca.pem" -Destination "$Tls\Speaking-Test-CA.crt"
scp "$Tls\fullchain.pem" "$Tls\privkey.pem" "$Tls\ca.pem" "root@${ServerIp}:/opt/speaking/deploy/tls/"
if ($LASTEXITCODE -ne 0) { throw '上传证书失败' }
ssh "root@$ServerIp"
```

- **仅留在电脑**　`private-ca\rootCA-key.pem` 是 CA 私钥，绝不能发给服务器、手机或其他人。不要上传整个文件夹。参见 [mkcert 安全说明](https://github.com/FiloSottile/mkcert)。
- **服务器**　只上传上面列出的三份 PEM。`privkey.pem` 是网站私钥，`ca.pem` 供管理脚本验证服务。
- **手机**　通过可信渠道单独传送 `Speaking-Test-CA.crt` 这份公开根证书。iPhone 安装描述文件后，在「设置 → 通用 → 关于本机 → 证书信任设置」按 [Apple 说明](https://support.apple.com/zh-cn/102390)开启对应根证书的完全信任。Android 在设置中搜索「安装 CA 证书」，选此文件，再用浏览器实测。设备禁止安装或浏览器仍不信任时，改用方式 B。切勿忽略证书警告。
- **测试结束**　从手机移除这张测试根证书。在原 PowerShell 窗口确认 `$env:CAROOT` 指向上述专用目录后再执行 `& $Mkcert -uninstall` 移除电脑信任。保管好仍存在的 CA 私钥。更换 IP 需要重新签发站点证书。

### 方式 B　已有受信任证书

使用包含该 IP 的有效公信证书和匹配的无口令 PEM 私钥，分别放在 `deploy/tls/fullchain.pem`、`deploy/tls/privkey.pem`。公信证书无需上传 `ca.pem`。若改用域名，应提前配置解析，统一修改 `deploy/.env` 的访问地址和证书，将下方 IP 验证换成域名验证。

### 两种方式都要核对

**服务器 · Bash**　查看有效期与 SAN，在到期前安排更新。证书更新后用管理脚本 start 重新加载，再做第 07 步的 HTTPS 检查。

```bash
cd /opt/speaking
chmod 700 deploy/tls
chmod 600 deploy/.env deploy/.env.app.local deploy/tls/privkey.pem
openssl x509 -in deploy/tls/fullchain.pem -noout -dates -ext subjectAltName
docker compose -f deploy/compose.yaml config --quiet
node deploy/manage.mjs check
```

**通过条件**　证书中的 IP 与实际访问 IP 一致，出现「主机预检通过」。不要把完整 Compose 配置输出到聊天或工单，其中会展开凭据。

## 07　安装并检查服务

**服务器 · 交互式 SSH**　到管理员密码提示时输入 12–128 位独立密码，输入不回显，妥善保管。安装会构建镜像、检查 COS、创建 PostgreSQL、迁移到 035、创建管理员、启动应用与 Caddy，并验证 HTTPS。

```bash
cd /opt/speaking
node deploy/manage.mjs install --admin platform_admin
```

**出现「安装完成」后执行**　下面从服务器回环地址发起请求，同时按实际公网 IP 验证证书，适用于前述两种绑定地址。最后一步检查课程桶配置。

```bash
cd /opt/speaking
node deploy/manage.mjs status
PUBLIC_HOST=$(sed -n 's|^SPEAKING_APP_URL=https://||p' deploy/.env)
CA_ARGS=()
if [ -f deploy/tls/ca.pem ]; then
  CA_ARGS=(--cacert deploy/tls/ca.pem)
fi
curl -fsS "${CA_ARGS[@]}" --connect-to "${PUBLIC_HOST}:443:127.0.0.1:443" "https://${PUBLIC_HOST}/health/ready"
docker compose -f deploy/compose.yaml exec -T app npm run cos:check
```

检查 current 的 schema 为 35，db、app、proxy 在运行，就绪接口返回 HTTP 200，COS 检查成功。仅有容器启动记录时，还不能判定手机可访问。

**主动验证 COS 写入**　这一步会在课程桶里新建一个随机 4 KiB 对象，读回核对、删除并确认消失。会产生实际 COS 请求。若提示残留，仅核对报告里的具体对象键。

```bash
docker compose -f deploy/compose.yaml exec -T app npm run cos:check -- --probe assets
```

## 08　用手机和真实课程验收

**电脑和手机 · 浏览器**　把下表的「公网IP」换成第 05 步的地址。在已放行的网络中打开页面，全程不应出现证书风险提示。

| 依次检查 | 操作及合格结果 |
| --- | --- |
| ① 登录 | `https://公网IP/login`，用 `platform_admin` 与安装时设置的密码登录 |
| ② 系统运维 | `https://公网IP/admin/operations`，进入「系统设置 → 系统运维」，确认数据库就绪，核对课程桶探测结果。备份尚未执行时可以没有记录 |
| ③ 手机录音 | `https://公网IP/device-check`，允许麦克风，录一句并回放。此页只验证本机录放音，不调用语音供应商 |
| ④ 迁移课时 | 本机「课程制作 → 打开整门课 → 导出课程包」。目标缺教材且有权携带时附带引用页。部署包不含你的业务库和已制作的课程 |
| ⑤ 云端导入 | 在目标有制作权限的空间中进入「课程制作 → 导入课程包 → 检查课程包」。核对课时数、教材、头像、背景与音色回退，确认导入。首次测试保留冲突稿 |
| ⑥ 持久化 | 重新登录目标系统，打开《家访》，核对台词、角色和配图。空闲时执行下方命令，随后在新浏览器会话重新打开同一课时，确认内容和图片仍可读取 |

**服务器 · 空闲测试窗口**　下面的 start 会重新创建应用和代理，现有练习连接会中断。课程包不携带原环境供应商密钥，需要重新配置模型。机器复核和实际预演可能计费，准备好预算再操作。

```bash
cd /opt/speaking
node deploy/manage.mjs start
node deploy/manage.mjs status
```

**基础验收终点**　手机无证书警告、可以录放音、管理员能登录、课程素材可持久读取、COS 探测通过。若只验证部署环境，可跳过第 09 步，直接做第 10 步备份。

## 09　按需启用真实课堂语音

**会发送测试内容并可能计费**　先用获授权的成人测试账号。配置前确认供应商地域、可用服务和预算。暂不启用作业录音留存，也能验证实时转写和测评。

1. 在平台配置测试机构、有效权益周期、平台及机构额度。准备教师、学生、班级和语音授权。确认学习数据保留期限与告知一致。
2. 在 `deploy/.env.app.local` 按当前示例补齐下表。保持 `SPEAKING_CLASSROOM_ENABLED=false`，先加载供应商配置。制作模型在「系统设置 → 模型与制作预算」中按需配置。
3. 用目标端进行课程复核、预演、发布，给测试班级布置作业。审核音色回退和示范语音。完成授权与预算检查后将 `SPEAKING_CLASSROOM_ENABLED` 改为 `true`，再执行一次下方加载命令。
4. 学生端完成一轮《家访》，检查转写、伙伴语音、目标推进和发音反馈。教师端查看对应报告，平台核对「额度与账单」和异常。`classroomApproved: false` 是预检工具保留的人工验收标志。

| 用途 | 在 `deploy/.env.app.local` 找到以下字段 |
| --- | --- |
| 默认百炼文本、识别、合成 | `DASHSCOPE_API_KEY`，核对当前账号已开通模板指定的模型及地域 |
| 默认腾讯云口语评测 | `SPEAKING_PRONUNCIATION_PROVIDER=tencent`，填写 `TENCENT_SOE_APP_ID`、`TENCENT_SOE_SECRET_ID`、`TENCENT_SOE_SECRET_KEY`。单独授权，勿复用课程桶凭据 |
| 课堂和保留期限 | `SPEAKING_CLASSROOM_ENABLED`、`SPEAKING_LEARNING_RETENTION_DAYS` |

**服务器 · 每次改完配置在空闲时执行**　手动改文件后，使用管理脚本重新加载。若要关闭真实课堂，改回 false 并执行同一组命令，再确认生效。

```bash
cd /opt/speaking
node deploy/manage.mjs check &&
node deploy/manage.mjs start &&
docker compose -f deploy/compose.yaml exec -T app npm run ops:check
```

要启用课后回听时，再按包内 `doc/COURSE_STORAGE_OPERATIONS.md` 的「广州 COS 配置」建立独立私有录音桶和生命周期，核对授权与删除期限。在完成前保持录音桶和密钥为空。

## 10　先试一次备份，再设定时任务

**服务器 · Bash**　先确认磁盘余量。默认写入本机 Docker 备份卷，保留最近 3 份校验通过的日常全量备份，包含数据库和课程文件。学生原音不复制，库中可能包含学习记录、录音索引与加密凭据。

```bash
cd /opt/speaking
umask 077
df -h /opt
docker system df
cp -n deploy/backup.env.example deploy/.env.backup.local
chmod 600 deploy/.env.backup.local
node deploy/manage.mjs backup
node deploy/manage.mjs status
```

**看到「日常备份完成」后再启用**　默认北京时间每天 03:30，错过会补跑。只在没有其他同名 systemd 单元时首次安装。若更换 NVM 版本或移动目录，重新生成并检查服务中的绝对路径。

```bash
cd /opt/speaking
node deploy/manage.mjs timer &&
install -m 0644 deploy/.state/speaking-backup.{service,timer} /etc/systemd/system/ &&
systemctl daemon-reload &&
systemctl enable --now speaking-backup.timer
systemctl list-timers speaking-backup.timer
```

次日检查 `journalctl -u speaking-backup.service -n 40` 和「系统运维」最近成功时间。计时器已启用只说明任务已安排。升级备份、保留镜像及远程副本需要另行管理空间。

**准备承载真实数据前**　同机备份无法应对整机丢失。另建独立私有备份桶，按第 02 步限制权限，把对象前缀换为 `bundles/*`，只允许 PutObject、GetObject，保留桶配置读取权限。在 `deploy/.env.backup.local` 设 `SPEAKING_DAILY_MODE=remote`，填写独立的 `SPEAKING_BACKUP_COS_` 四项参数，重跑 backup 核对远程结果。常驻应用不要持有备份密钥。另存可信摘要、配置与密钥，按包内 `doc/COURSE_STORAGE_OPERATIONS.md` 做新库和独立桶的恢复演练。

## 11　故障定位、停启与升级

**服务器 · 先采集状态**　以下命令在已初始化的部署目录运行。对外提供日志前先去除账号、凭据、学生内容和私有地址。

```bash
cd /opt/speaking
node deploy/manage.mjs status
docker compose -f deploy/compose.yaml logs --tail 80 app proxy db
ss -lntp
df -h /opt
docker system df
```

| 现象 | 先检查什么 |
| --- | --- |
| 预检缺少 flock 或 Docker | 检查当前 SSH 的 Node 路径、util-linux、本机 Docker 套接字、Compose 插件和 443 占用 |
| build 未完成 | 逐个检查第 04 步镜像拉取、磁盘、Debian 与 npm 仓库网络。不要反复重装数据库 |
| COS 检查失败 | 核对桶名、账号 B 的 APPID、地域、内网解析、系统时间、私有 ACL、版本状态和 CAM 路径。读配置成功后探测失败，再查 courses/* 的三项对象权限 |
| 安装中途失败 | 修复后先查 status。确认是本次未完成安装且没有 current，重试原 install。已有管理员会跳过创建。若报告已有实例或卷，先查明归属 |
| 主机通过，手机超时 | 查当前 Wi-Fi 出口 IP、云防火墙、主机防火墙、443 监听和绑定地址。改绑定后执行 start，复测手机 |
| 证书错误或无法录音 | 查 IP SAN、有效期、CA 信任、浏览器站点权限和系统麦克风权限。只在服务器放 ca.pem 无法让手机信任 |
| 本地录音成功，课堂失败 | 核对课程发布、作业分配、授权、有效权益、额度、模型和语音开关。看平台异常分类，避免连续触发计费重试 |
| 备份失败 | 查磁盘、计时器日志、Node 绝对路径和远程桶权限。部署与备份共用一把锁，错开执行时间 |

**日常命令按需单独运行，均从 `/opt/speaking` 执行。**

- `node deploy/manage.mjs stop` 停止应用与代理，保留数据库运行。
- `node deploy/manage.mjs start` 用当前镜像重新加载配置。已有安装不要重复 init 或 install。
- `node deploy/manage.mjs upgrade /root/新包.tar.gz --sha256 新包的64位摘要` 在维护窗口使用。先核对独立备份和新包摘要。部署工具、Compose 或代理等发生变化时需要单独升级部署层。
- `node deploy/manage.mjs rollback` 仅适用于数据库结构版本相同且兼容的上一版。升级中断先读 `doc/DEPLOYMENT.md`，旧结构匹配才考虑 recover，迁移已完成且备份有效时核对 resume 条件。

> **保留恢复依据**　不要用 docker compose down -v、清空数据卷、覆盖解压或重建密钥来处理安装失败。保存 `deploy/.state`、配置、证书、命名卷和上一版镜像。版本 035 完成上述自测后仍需单独验证并发容量、备份恢复和真实课堂质量。
