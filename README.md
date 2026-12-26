# GA OneBot

[集成与交接文档](docs/qsign-integration/README.md) · [上游同步与冲突处理](docs/qsign-integration/UPSTREAM_SYNC.md) · [测试记录](docs/qsign-integration/TEST_REPORT.md)

为 LLBot 稳定版构建带 B5.6 版本配置化的 NTQQ 协议插件镜像。当前采用的 LLBot 版本和 ZIP 校验值锁定在 [llbot.lock](llbot.lock) 中。使用 Direct 模式、可配置的 Linux QSign 版本参数和外部 QSign 服务。目标平台为 `linux/amd64`。默认仍为 Linux 3.2.36-55173。

插件源码保留了 Native 后端，未配置签名方式时默认选择 Native。**这个 Docker 镜像专用于 QSign**，首次启动会显式写入 QSign 配置，签名服务不可用时不会自动切换到 Native。

## 用 docker run 启动

下面的 Linux 命令同时启用 **WebUI、OneBot 11 HTTP 和正向 WebSocket**。首次启动需要能访问 QSign 服务和 LLBot 插件市场。把挂载位置换成宿主机上 GA OneBot **专用的可读写目录**，把 `QSIGN_BASE_URL` 换成实际地址。示例假设 QSign 未启用 API Key。

容器默认以 root 准备数据目录，随后切换到普通用户 `1000:1000`。NAS 用户可将下面的 `PUID` 和 `PGID` 换成管理该目录的用户和组编号，不需要 `--privileged`。**不要挂载整个共享盘或其他应用的目录**，启动时会调整目录所有权。详见[权限与升级](#nas-权限与升级)。

**运行前，把 `替换为你的HTTP令牌` 和 `替换为你的WS令牌` 换成自己的长随机字符串。** 推荐两者分别设置，已有客户端可沿用原令牌。令牌直接写在命令里，可能保留在终端历史中，分享命令或截图前请先打码。

```sh
docker pull ghcr.io/gfriendyelin/ga-onebot:b5.6

docker run -d \
  --name ga-onebot \
  --restart unless-stopped \
  --stop-timeout 40 \
  -p 3080:3080 \
  -p 3000:3000 \
  -p 3001:3001 \
  -v "/修改为宿主机挂载的位置:/app/llbot/data" \
  -e PUID=1000 \
  -e PGID=1000 \
  -e ONEBOT_HTTP_HOST=0.0.0.0 \
  -e ONEBOT_HTTP_PORT=3000 \
  -e ONEBOT_HTTP_TOKEN='替换为你的HTTP令牌' \
  -e ONEBOT_WS_HOST=0.0.0.0 \
  -e ONEBOT_WS_PORT=3001 \
  -e ONEBOT_WS_TOKEN='替换为你的WS令牌' \
  -e QSIGN_BASE_URL=http://你的qsign地址:端口 \
  ghcr.io/gfriendyelin/ga-onebot:b5.6 \
  --plugin @luckylillia-dev/plugin-onebot11

docker logs --tail 100 -f ga-onebot
```

在宿主机打开 [WebUI](http://127.0.0.1:3080)，按页面提示设置或输入 WebUI 密码，再用手机 QQ 扫码。镜像没有固定的 WebUI 密码。按 `Ctrl+C` 结束日志跟踪，容器仍在后台运行。OneBot 适配器依赖 QQ 协议服务，扫码前可能还在等待服务就绪。

### HTTP 和 WebSocket 怎么连接

| 用途 | 宿主机访问地址 | 认证 |
| --- | --- | --- |
| WebUI 管理和扫码 | `http://127.0.0.1:3080` | WebUI 密码 |
| OneBot 11 HTTP API | `http://127.0.0.1:3000` | 启动时设置的 `ONEBOT_HTTP_TOKEN` |
| OneBot 11 正向 WS | `ws://127.0.0.1:3001/` | 启动时设置的 `ONEBOT_WS_TOKEN` |

登录成功后，客户端在 HTTP 请求或 WS 握手中携带 `Authorization: Bearer <对应令牌>`。若客户端有单独的 Access Token 输入框，只填令牌值。正向 WS 的根路径可收发消息。**反向 WS** 由 LLBot 主动连接对方，使用 `ONEBOT_WS_REVERSE_URL` 和 `ONEBOT_WS_REVERSE_TOKEN`，只用反向 WS 时可去掉正向 WS 的映射及配置。详见 LLBot 的[启动参数](https://luckylillia.com/guide/config)与[协议对接](https://luckylillia.com/guide/develop)。

上面的 `-p` 写法会在宿主机的所有网卡上发布端口。请限制访问来源，不要直接向公网开放。只在本机使用时，改为 `-p 127.0.0.1:3080:3080`、`-p 127.0.0.1:3000:3000` 和 `-p 127.0.0.1:3001:3001`。仅添加 `-p` 不会安装插件或启动监听。

- **本机端口冲突**时，把映射改成 `-p 127.0.0.1:13080:3080`，再访问 `http://127.0.0.1:13080`。
- **自定义 HTTP 和 WS 端口**时，例如改成 `-p 127.0.0.1:13000:3000` 和 `-p 127.0.0.1:13001:3001`，客户端使用 `13000` 和 `13001`。若改了 `ONEBOT_*_PORT`，也要改映射最右边的容器端口。
- **客户端也在同一自定义 Docker 网络**时，可使用 `http://ga-onebot:3000` 和 `ws://ga-onebot:3001/`。客户端容器里的 `127.0.0.1` 指向它自己。
- **旧容器只有 3080** 时，先备份数据并确认原卷名，正常停机后复用原卷重建容器。单纯重启不会新增映射。不要让两个实例共用同一数据卷。
- **部署在远程服务器**时，可用上面的回环地址映射，在自己的电脑上执行 `ssh -N -L 13080:127.0.0.1:3080 用户名@服务器地址`，保持连接并访问 `http://127.0.0.1:13080`。

只需要扫码登录或暂时无法访问插件市场时，可以去掉 `--plugin` 及包名、所有 `-e ONEBOT_*` 参数和 `3000/3001` 的映射，以镜像名结束命令。已写入卷内的适配器设置会保留，需要停用时在 WebUI 中关闭对应连接。

### NAS 权限与升级

- 在宿主机上使用目标普通账号执行 `id -u` 和 `id -g`，或执行 `id 用户名` 查看编号。例如 UID 为 1026、GID 为 100，就填 `-e PUID=1026 -e PGID=100`。NAS 面板可直接添加这两个环境变量。省略时各自默认 1000，不能填 0。
- 首次使用空目录或切换编号时，入口程序会调整挂载目录本身以及实例、插件、日志、状态等受管文件的属主、属组和必要的所有者权限。这些修改会保留在宿主机。权限准备会跳过符号链接、多重硬链接文件和嵌套挂载。LLBot、插件和配置初始化均以普通用户运行。日志中的 `GA OneBot: starting as uid=… gid=…` 显示实际运行身份。
- **升级旧容器**前先记下原挂载路径、端口、令牌及 QSign 地址，正常停机并备份原目录。拉取新镜像，用相同挂载和配置重建容器，保留数据卷。不要再指定 `--user 0:0`。仅重启旧容器不会更新镜像。Compose 用户可在原项目目录执行下文的拉取和启动命令。
- 若仍报 `EACCES`、`EPERM` 或 `read-only`，检查挂载是否可写以及 NAS 的 ACL 或 NFS 权限。权限准备失败时容器会退出，不会让 LLBot 以 root 运行。若存储禁止改属主，可先在 NAS 授予目标账号读写权限，再用匹配的 `--user 1026:100` 跳过自动调整，`PUID` 和 `PGID` 也要与该身份一致。无需开放 `777` 权限。

### QSign 地址怎么填

| QSign 运行位置 | `QSIGN_BASE_URL` 示例 | `docker run` 参数调整 |
| --- | --- | --- |
| 同一台 Linux 宿主机 | `http://host.docker.internal:18080` | 在镜像名前添加 `--add-host host.docker.internal=host-gateway`。若 QSign 只监听宿主机的 `127.0.0.1`，网桥无法直连。 |
| 局域网另一台机器 | `http://192.0.2.10:18080` | 换成实际 IP 和端口。 |
| 同一自定义 Docker 网络中的容器 | `http://qsign:18080` | 添加 `--network bot-net`。将 `bot-net`、`qsign` 和端口换成已有网络名、服务名和容器内端口。 |

地址只填 HTTP(S) 根地址，勿追加 `/sign` 或 `/healthz`。在上述网络模式下，容器里的 `127.0.0.1` 指向 GA OneBot 自身。请限制签名服务的可访问范围。网络参数可查阅 Docker 的 [主机别名](https://docs.docker.com/reference/cli/docker/container/run/#add-host)、[网桥网络](https://docs.docker.com/engine/network/drivers/bridge/)和[端口发布](https://docs.docker.com/engine/network/port-publishing/)说明。

### QSign 启用了 API Key

在前面的 `docker run` 镜像名前加入以下参数，值与签名服务的 `DEEPSUKI_QSIGN_API_TOKEN` 完全一致，不加 `Bearer ` 前缀。

```sh
  -e QSIGN_API_KEY='替换为签名服务的API令牌' \
```

此令牌与 OneBot 的 HTTP/WS Token、WebUI 密码及签名服务的管理令牌相互独立。修改容器环境变量后用原数据挂载重建容器。只重启不会更新环境变量。

把密钥单独写入宿主机当前目录下的 `qsign.key`，确保降权后的用户可读。入口不会修改外部密钥文件的权限。在上面 `docker run` 命令的镜像名**之前**插入这两行。

```sh
  --mount "type=bind,src=$PWD/qsign.key,dst=/run/secrets/qsign_key,readonly" \
  -e QSIGN_API_KEY_FILE=/run/secrets/qsign_key \
```

也可以在宿主机预先设置环境变量 `QSIGN_API_KEY`，然后在镜像名前加 `-e QSIGN_API_KEY`。两种方式只能选一种。即使使用密钥文件，初始化脚本仍会将密钥以明文写入数据卷中的插件配置。请保护好密钥文件、数据卷和备份。

## 环境变量与默认设置

下表以新数据卷为准。镜像的初始配置见 [Dockerfile](Dockerfile) 和 [初始化脚本](docker/init.mjs)。

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `QSIGN_BASE_URL` | 无，首次必填 | QSign 根地址。直接使用 `docker run` 时，已有配置可省略。已有数据卷拒绝切换到不同的签名服务地址。 |
| `QSIGN_API_KEY` | 空字符串 | QSign 密钥。未传入时沿用已有密钥，显式传入空字符串会清空已有密钥。 |
| `QSIGN_API_KEY_FILE` | 未设置 | 容器内的密钥文件路径。设置后必须省略 `QSIGN_API_KEY`，即使其值为空也会冲突。 |
| `QSIGN_AUTO_RECOVER` | 新安装 `true` | 自动恢复本实例已接管的设备。只接受 `true`、`false`。直接 `docker run` 未传入时沿用已保存的设置。需要有效的数据卷进程锁。 |
| `QSIGN_PROFILE` | 未设置 | 选择镜像内置版本预设，目前只有 `linux-3.2.36-55173`。空字符串视为未设置。与 `QSIGN_PROFILE_FILE` 互斥。由环境变量管理时，WebUI 的版本字段只读，连接设置与恢复开关仍按各自来源规则保存。 |
| `QSIGN_PROFILE_FILE` | 未设置 | 读取只读挂载的版本 JSON 的容器内绝对路径。空字符串视为未设置。文件必须在降权后的 `PUID:PGID` 下可读。 |
| `LLBOT_WEBUI_HOST` | `0.0.0.0` | WebUI 在容器内的监听地址。宿主机的访问范围由 `-p` 控制。 |
| `LLBOT_WEBUI_PORT` | `3080` | WebUI 在容器内的端口。修改后需同步调整端口映射的最后一项。 |
| `ONEBOT_HTTP_HOST` / `ONEBOT_HTTP_PORT` | 适配器默认 `127.0.0.1:3000` | 示例改为 `0.0.0.0:3000`，启用 HTTP API。 |
| `ONEBOT_WS_HOST` / `ONEBOT_WS_PORT` | 适配器默认 `127.0.0.1:3001` | 示例改为 `0.0.0.0:3001`，启用正向 WebSocket。 |
| `ONEBOT_HTTP_TOKEN` / `ONEBOT_WS_TOKEN` | 无预设值 | 监听所有网卡时必须分别设置。与 WebUI 密码、QSign API Key 相互独立。 |
| `ONEBOT_WS_REVERSE_URL` / `ONEBOT_WS_REVERSE_TOKEN` | 未设置 | 可选，反向 WS 客户端使用的目标地址及令牌，无需为该连接发布入站端口。 |
| `PUID` | `1000` | LLBot 运行用户的数字 UID，允许 1 到 2147483647 的十进制整数，不加前导零。 |
| `PGID` | `1000` | LLBot 运行组的数字 GID，范围同上。 |
| `LLBOT_DATA_DIR` | `/app/llbot/data` | 容器内的数据目录，自动调整权限时必须是独立的可写挂载点。通常只需修改 `-v` 左侧宿主机路径。 |
| `LLBOT_LOG_LEVEL` | `info` | 日志级别，可选 `debug`、`info`、`warn`、`error`。 |
| `LLBOT_CONTAINER` | `1` | 启用 LLBot 容器模式，建议保留。 |
| `TZ` | `Asia/Shanghai` | 容器时区。 |
| `NTQQ_MODE` / `NTQQ_PROTOCOL` | `direct` / `linux` | 当前 QSign 适配只支持这个组合，通常无需传入。 |
| `NTQQ_ACCOUNT` | 未指定 | 可指定尝试恢复登录的 QQ 号。需要同一设备的有效会话，首次登录仍需扫码。 |

下列设置由插件或启动命令控制。

| 项目 | 初始值或示例行为 |
| --- | --- |
| 实例和配置 | `default`，插件配置位于数据目录下的 `instances/default/plugins.json`。 |
| 签名后端和版本 | `qsign`，默认 runtime 为 `linux-3.2.36-55173`，由 `sign.qsign.profile` 派生。 |
| QSign 请求超时 | `10000` 毫秒，插件字段为 `sign.qsign.requestTimeoutMs`，范围为 1000 至 60000 毫秒。 |
| QSign 在线轮询 | 每轮结束后等 15 秒。健康探测暂时不可用或确认轮询未发出时，保留连接等待下一轮。连续 5 轮失败且没有正在处理的请求或回调时，进入重连流程。 |
| 意外断线重试 | 允许自动恢复时，依次等待 5、10、20、40 秒，以后每次最多等待 60 秒。 |
| 容器重启和停机 | 示例命令与 Compose 均设置 `unless-stopped` 和 40 秒停机等待时间。 |
| OneBot 接口 | 镜像预装 NTQQ 协议插件。上面的命令通过 `--plugin` 另行安装并启用 OneBot 11。适配器配置写入数据卷，请保护好卷和备份。 |

## 选择 QQ 版本配置（B5.6）

B5.6 允许通过严格校验的 JSON 提供 QQ 三段版本号、构建号、应用标识、客户端版本字段和 QUA。封包布局、握手顺序、协议能力、QSign 接口和认证检查仍由适配器提供。**导入新版本 JSON 不会让固定 55173 的 DeepSuki-QSign 发行版自动支持新的 QQ 运行时**，只有上游确实支持时才可使用。

三种入口按以下优先级生效：明确的环境变量、已保存的有效 profile、B5.5 旧配置映射出的默认预设、新建实例的默认预设。删除环境变量后沿用最近一次保存的 profile，不会强制回到默认版本。

内置预设片段，插在镜像名之前：

```sh
-e QSIGN_PROFILE=linux-3.2.36-55173 \
```

文件导入片段，与本预设片段互斥：

```sh
--mount "type=bind,src=$PWD/qsign-profile.json,dst=/run/ga-onebot/profile.json,readonly" \
-e QSIGN_PROFILE_FILE=/run/ga-onebot/profile.json \
```

完整的默认 JSON，可另存为 `qsign-profile.json`。目前没有其他已实测版本，示例只提供这一份：

```json
{
  "schemaVersion": 1,
  "id": "linux-3.2.36-55173",
  "adapter": "qsign-linux",
  "adapterVersion": 1,
  "qq": {
    "version": "3.2.36",
    "build": 55173,
    "appId": 1600001615,
    "subAppId": 537404842,
    "appClientVersion": 13172,
    "qua": "V1_LNX_NQ_3.2.36_55173_GW_B"
  }
}
```

### 使用自定义 QQ 版本

1. 先确认你使用的 QSign 版本明确支持目标 QQ 运行时，再从对应的发布说明取得准确参数。不要猜版本号、构建号或应用编号。
2. 复制上面的 JSON 示例为 `qsign-profile.json`，按目标版本修改 `id` 和 `qq` 中的版本、构建号、应用编号、客户端版本及 QUA。数字字段保持数字格式，`adapter` 和 `adapterVersion` 沿用当前支持值。
3. 在 `docker run` 的镜像名之前加入下面两行。它会把文件只读挂载进容器。确保宿主机文件对容器的 `PUID:PGID` 可读。

```sh
  --mount "type=bind,src=$PWD/qsign-profile.json,dst=/run/ga-onebot/profile.json,readonly" \
  -e QSIGN_PROFILE_FILE=/run/ga-onebot/profile.json \
```

使用 JSON 时不要再设置 `QSIGN_PROFILE`。两种入口同时设置会拒绝启动。替换 JSON 后要重建容器才会重新读取。新版本使用独立登录会话，可能需要重新扫码。配置通过校验只说明格式和参数有效，不能证明 QQ 登录或 QSign 兼容。

- 文件必须是 UTF-8、标准 JSON、最多 65536 字节，按值加载；修改或替换文件后需要重建容器才会生效。单纯 `docker restart` 不会改变容器环境变量。
- 普通应用用户必须能读取该文件。不要修改外部文件的属主或权限，也不要把它当成密钥文件。版本 JSON 不能携带 API Key、Token、凭据或设备 GUID。
- `QSIGN_PROFILE` 与 `QSIGN_PROFILE_FILE` 同时设置会启动失败并保留原配置；未知预设、文件不可读或格式错误同样失败，不会退回默认版本或 Native。
- 由环境变量管理版本时，WebUI 显示来源并禁止保存目标版本；仍可选择候选 JSON 做只读预览，连接设置与恢复开关仍可保存。删除环境变量并重建后恢复 WebUI 管理。
- WebUI 支持选择内置预设、导入 JSON、预览并保存。保存后显示“需要重启进程”，当前连接继续使用旧快照。预览和检查不会登录、关闭通道或清除恢复记录。
- 当前 QSign 没有可证明远端 QQ 版本的接口，界面显示“远端版本未报告”。服务健康 200 不代表版本匹配、API Key 正确或登录成功。
- 自定义配置在用户明确选用后允许联调，但显示为未实测。不能仅凭配置加载成功宣称新增运行时已支持。

不同协议内容默认使用彼此隔离的登录会话，切换后可能需要重新扫码。只有协议内容与内置默认完全一致时（同一组版本参数），才复用 B5.5 的默认会话文件和认证关联数据。切换版本前必须先正常停机；旧版本仍有未结束的恢复事务或设备标记时，新版本会拒绝登录和自动恢复，并提示回到旧配置完成收尾。不要删除 `qsign-state`。

**回退与降级**：在 B5.6 内切回旧 profile，应正常停机后切回匹配的 QSign 运行时和配置，再读取其独立凭据，票据是否仍有效由实际登录验证。把镜像降回 B5.5 是另一件事：恢复元数据已升级为 schema 2，B5.5 未必能理解。升级前必须正常停机并备份数据卷，降级时使用与停机时刻匹配的备份恢复，不要期待直接换旧镜像即可读取新元数据。详细格式、指纹与迁移规则见[版本配置格式](docs/qsign-integration/PROFILE_FORMAT.md)。

## 用 Docker Compose 启动

与 `docker run` 二选一。仓库的 [compose.yaml](compose.yaml) 默认只发布 WebUI。先在同目录创建本机 `.env`，将示例地址替换为容器可访问的服务根地址。示例中的 `qsign` 需要能在 Compose 网络中解析。

```dotenv
PUID=1000
PGID=1000
QSIGN_BASE_URL=http://qsign:18080
QSIGN_API_KEY=
# 版本配置入口二选一，留空表示由 WebUI 管理
# QSIGN_PROFILE=linux-3.2.36-55173
# QSIGN_PROFILE_FILE=/run/ga-onebot/profile.json
```

仓库的 `compose.yaml` 只提供数据卷，不会把宿主机的版本 JSON 自动挂到 `/run/ga-onebot/profile.json`。如需使用 `.env` 中的 `QSIGN_PROFILE_FILE` 示例，请在同目录新建 `compose.profile-file.yaml`，并保留原有数据卷：

```yaml
services:
  ga-onebot:
    environment:
      QSIGN_PROFILE: ""
      QSIGN_PROFILE_FILE: /run/ga-onebot/profile.json
    volumes:
      - ./qsign-profile.json:/run/ga-onebot/profile.json:ro
```

然后以 `docker compose -f compose.yaml -f compose.profile-file.yaml up -d` 启动。源文件 `./qsign-profile.json` 必须提前存在，并能被容器的 `PUID:PGID` 读取。不要同时设置非空的 `QSIGN_PROFILE` 与 `QSIGN_PROFILE_FILE`。

如需同时启用 HTTP 和正向 WS，在同目录新建 `compose.override.yaml`，替换下面的两个令牌占位符。下方不带 `-f` 的 Compose 命令会合并这两个 YAML 文件，保留原有的 WebUI 映射和数据卷。不要提交含真实令牌的配置文件。

```yaml
services:
  ga-onebot:
    command: ["--plugin", "@luckylillia-dev/plugin-onebot11"]
    environment:
      ONEBOT_HTTP_HOST: "0.0.0.0"
      ONEBOT_HTTP_PORT: "3000"
      ONEBOT_HTTP_TOKEN: '替换为你的HTTP令牌'
      ONEBOT_WS_HOST: "0.0.0.0"
      ONEBOT_WS_PORT: "3001"
      ONEBOT_WS_TOKEN: '替换为你的WS令牌'
    ports:
      - "127.0.0.1:3000:3000"
      - "127.0.0.1:3001:3001"
```

**复用数据卷时注意密钥。** 仓库的 Compose 文件在 `.env` 未设置 `QSIGN_API_KEY` 时也会传入空字符串，覆盖已有密钥。如需沿用旧密钥，请从 `compose.yaml` 的 `environment` 中移除该项。使用密钥文件时也要移除该项，再挂载文件并配置 `QSIGN_API_KEY_FILE`。勿提交 `.env`、密钥、账号数据或日志。

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose logs -f ga-onebot
```

## 数据与停机

- 使用 `docker stop ga-onebot` 正常停机，使用 `docker start ga-onebot` 再次启动。Compose 用户使用 `docker compose stop` 和 `docker compose start`。
- 上面的 `docker run` 挂载宿主机目录。如需使用 Docker 命名卷，改成 `-v ga-onebot-data:/app/llbot/data`。Compose 默认使用项目下的 `llbot-data` 卷。升级时保持原挂载方式和位置，不要让两个实例同时使用同一设备。
- B5.3 对短暂的本地文件占用进行有限重试。若回执结果未知，仍会保留恢复标记。复用已有数据前请核实原进程及签名会话状态，不要手动移除保护文件来绕过检查。
- 镜像只更新自身管理的插件目录。切换签名服务请先核实原设备状态，再使用独立数据卷。升级前备份原数据卷。

## 自动恢复（B5.5 起，B5.6 继续沿用）

B5.5 起默认开启自动恢复。新安装会登记本实例创建的设备。**从 B5.4 或更早版本升级时，先停止旧容器并复用原数据目录重建，再在 WebUI 点击一次“接管并恢复当前设备”，确认旧副本已停止。** 之后，归属明确的旧锁和异常退出记录由系统自动处理，无需手动寻找或删除文件。已在线的设备点击接管只登记归属，不中断当前登录。

从 B5.5 升级到 B5.6 时，受管启动会在持有真实实例锁后自动迁移归属记录与恢复事务，保留 `resumeAllowed=false`（主动退出）、上次账号、事务阶段、次数和时间，不需要再次接管，也不修改 QQ 登录文件、设备 GUID 或安装 UUID。迁移使用可恢复的迁移记录和原文件备份，未完成时禁止发出会改变远端状态的请求；发现未知文件变化时暂停并保留现场。

容器在调整权限和写入配置之前取得 `.ga-instance.lock` 的系统排他锁，正常退出或进程被终止后由内核释放。文件本身保留，不能手动删除或替换。同一数据卷的第二个 B5.5 实例会退出，并且不会修改权限。协议工作进程会核对自身或祖先管理器仍持有的真实系统锁，校验祖先关系、文件身份及锁状态，单独设置环境变量无法启用接管。NAS 文件系统需支持有效的文件锁，同一设备被复制到其他数据卷或其他主机使用时，本地锁无法排除冲突，请停止旧副本后再接管。

自动恢复会等待旧客户端关闭，备份当前设备的记录，调用签名服务已有的 `/channel/close`，再进行正常初始化与 QQ 登录。它只处理当前设备，保留 QQ 登录文件、设备标识和配置，不重启整台签名服务，不需要挂载 Docker socket，也不会默认清空签名工作目录。持久化事务记录中途退出的阶段，备份位于协议插件的 `qsign-state/archive/`。

已管理设备会记住上次成功登录的账号，重启时优先使用显式配置的账号，其次恢复该设备的上次账号。迁移数据没有历史选择时，只在当前设备存在唯一有效的 QSign 登录记录时自动选择。多个账号无法确定归属时由 WebUI 选择，主动退出会取消该设备的自动账号恢复。账号选择不改变手机 QQ 的“允许一直登录”选项，凭据过期仍需重新扫码。

接口返回 200 后仍需等待真实的 QQ 注册和心跳检查。WebUI 会显示等待网络、重建会话、等待扫码、验证上线或已恢复。登录凭据过期时需要正常扫码。连续三次恢复失败后暂停，等待用户修正问题后重试。关闭请求超时或中途退出导致结果不明时，保留记录并显示“重试当前设备恢复”，确认旧请求已经结束后再操作。普通断网仍使用已有自动重连，不会因此清空会话。

B5.4 的认证错误分类与本机只读检查继续保留。首次创建会话明确收到 401/403 且没有成功会话或未完成请求时，释放本进程持有的记录。错误中显示接口、状态码或文件操作阶段，不记录密钥及登录票据。

| 错误码 | 处理方式 |
| --- | --- |
| `AUTH_REJECTED` | 核对 `QSIGN_API_KEY`、服务端 API Token 和代理认证。`GET /healthz` 成功不能证明业务接口认证通过。 |
| `DEVICE_IN_USE` | 正常停止使用同一设备的旧容器、重复任务及其他主机副本，再核对记录。不能凭 PID 猜测归属。 |
| `RECOVERY_RECORD_PRESENT` | 已接管的设备自动恢复。旧版本首次升级在 WebUI 确认接管。 |
| `LOCAL_STATE_ERROR` | 根据 `operation`、`systemCode` 检查可写挂载、`PUID/PGID`、NAS ACL、空间和配额。 |
| `REMOTE_STATE_UNCERTAIN` | 已管理设备可通过重建会话恢复。若关闭请求本身结果不明，暂停并等待确认后重试。 |
| `RECOVERY_PAUSED` | 连续失败已达上限，查看恢复阶段和错误，修正后在 WebUI 重试。 |

当前容器仍在运行时，可在 NAS 终端执行只读检查。`1000:1000` 改成自己的 `PUID:PGID`。检查不会发起登录或远端请求，也不会显示令牌、QQ 会话或完整设备标识。

```sh
docker exec --user 1000:1000 ga-onebot node /opt/ga-onebot/qsign-check.mjs
```

检查以数据卷中上次保存的配置为准。它不能验证密钥是否匹配、真实写权限或远端会话。运行中的实例通常同时存在 `.lock` 和 `.recovery.json`。**请在所有旧实例停止后再判断是否残留。**

若旧容器无法启动，可以用已拉取的 B5.6 镜像和旧容器的数据做离线只读检查。

```sh
docker run --rm --network none --read-only --user 1000:1000 \
  --volumes-from ga-onebot:ro --entrypoint node \
  ghcr.io/gfriendyelin/ga-onebot:b5.6 /opt/ga-onebot/qsign-check.mjs
```

自动恢复无法进行时，按具体错误处理认证、存储或设备占用问题。保留 `machine_guid.bin`、`qq-session-*.json`、`plugins.json` 及恢复事务，不要清空整个 `qsign-state`。详细步骤和异常情况见[恢复手册](docs/qsign-integration/RECOVERY.md)。

## 构建

[Docker 工作流](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml) 在推送到 main 或手动触发时运行。先检查类型、运行插件测试并构建，再用命名卷和宿主机目录做离线启动检查，验证实际运行身份、权限迁移、QSign 健康探测、WebUI 和正常退出。通过后将 `b5.6`、`latest`、`sha-<提交号>` 和 `llbot-v<版本号>` 推送至 `ghcr.io/gfriendyelin/ga-onebot`，`b5.5` 保留为上一版本，不会被新代码覆盖。包的可见性由 GitHub Packages 管理。

每次通过容器检查后，工作流会先上传 `ga-onebot-linux-amd64` 离线包到本次运行的 Artifacts，保留 14 天。下载并解压后，可在文件所在目录校验和导入镜像。

```sh
sha256sum -c SHA256SUMS
docker load -i ga-onebot.tar.gz
```

导入后可在配置好 `.env` 的 Compose 目录执行 `docker compose up -d --pull never`。本地构建可使用以下命令。

```sh
docker build --build-arg REVISION="$(git rev-parse HEAD)" -t ga-onebot:b5.6 .
```

## 来源

`plugin/` 存放相对于 [NTQQ 协议插件](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol) 修改或新增的源码和测试文件。Dockerfile 按 [upstream.lock](upstream.lock) 拉取并核验完整提交，使用该版本的依赖锁文件，再覆盖对应文件。构建阶段离线加载官方 Native 模块并检查接口，最终镜像仍专用于 QSign。宿主取自 [LuckyLilliaBot 的正式 Release](https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases)，具体版本和 SHA-256 由 [llbot.lock](llbot.lock) 固定，构建时会重新校验发布包。此项目没有改动 LLBot 主程序和 DeepSuki-QSign 服务。插件改动沿用原项目的 [GPL-2.0 许可证](LICENSE)。

[上游检查](https://github.com/gfriendyelin/ga-onebot/actions/workflows/upstream-sync.yml) 每天北京时间 10:27 运行。签名、依赖及未知变更等待审核，冲突时仅生成报告，自动合并默认关闭。查看 [同步手册](docs/qsign-integration/UPSTREAM_SYNC.md) 了解权限、暂停开关和回滚步骤。

## LLBot 稳定版和异常邮件

- [LLBot 稳定版检查](.github/workflows/llbot-release.yml) 每天检查上游最新正式 Release，排除草稿和预发布版本，并下载 `LuckyLillia.zip` 校验 SHA-256。
- 发现新版本时，工作流用新锁文件运行仓库测试、Compose 校验、Docker 构建和容器烟测。全部通过后，默认创建并自动合并本次仅更新 `llbot.lock` 的 PR，再启动主分支 Docker 发布，生成 `llbot-v<版本号>` 标签。将仓库变量 `LLBOT_AUTO_MERGE` 设为 `false` 可改回草稿 PR。NTQQ 插件仍按原有规则单独审核。
- NTQQ 同步遇到冲突、需要人工审核、兼容性失败或候选 PR 创建失败时会进入通知作业。Docker 发布和 LLBot 候选工作流失败也会尝试通知。需要在仓库 Secrets 配置 `ALERT_SMTP_HOST`、`ALERT_SMTP_USERNAME`、`ALERT_SMTP_PASSWORD`、`ALERT_MAIL_FROM` 和 `ALERT_MAIL_TO`。发件人和收件人只填邮箱地址，多个收件人用逗号或分号分隔。SMTP 用户名和密码不能含空白、引号、井号、反斜杠或控制字符，以保证 curl 的临时 netrc 安全解析。
- `ALERT_SMTP_PORT` 可选，默认隐式 TLS 端口 465。`ALERT_SMTP_SECURE` 可选，默认 `true`。设为 `false` 时使用 587 并强制 STARTTLS，仍要求 TLS。Secrets 未配置完整时会在运行摘要记录跳过，不影响构建或同步。邮件发送失败会在摘要显示警告。
- 邮件不包含 Token、QQ 登录凭据或会话文件。重复通知通过 Actions 缓存尽量抑制，缓存可能被 GitHub 清理，所以偶尔重复发送是可能的。
