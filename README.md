# GA OneBot

[集成与交接文档](docs/qsign-integration/README.md) · [上游同步与冲突处理](docs/qsign-integration/UPSTREAM_SYNC.md) · [测试记录](docs/qsign-integration/TEST_REPORT.md)

为 LLBot 9.0.13 构建带 B5.3 QSign 适配的 NTQQ 协议插件镜像。使用 Direct 模式、Linux 3.2.36-55173 协议和外部 QSign 服务。目标平台为 `linux/amd64`。

插件源码保留了 Native 后端，未配置签名方式时默认选择 Native。**这个 Docker 镜像专用于 QSign**，首次启动会显式写入 QSign 配置，签名服务不可用时不会自动切换到 Native。

## 用 docker run 启动

先准备一个独立运行的 QSign 服务。**首次启动必须指定 `QSIGN_BASE_URL`。** 下面的 Linux 命令假设 QSign 在 Docker 宿主机的 `18080` 端口提供服务，允许 Docker 网桥访问，且未启用 API Key。若位置或认证方式不同，先按下文调整参数。

```sh
docker pull ghcr.io/gfriendyelin/ga-onebot:b5.3

docker run -d \
  --name ga-onebot \
  --restart unless-stopped \
  --stop-timeout 40 \
  --add-host host.docker.internal=host-gateway \
  -p 127.0.0.1:3080:3080 \
  -v ga-onebot-data:/app/llbot/data \
  -e QSIGN_BASE_URL=http://host.docker.internal:18080 \
  ghcr.io/gfriendyelin/ga-onebot:b5.3

docker logs --tail 100 -f ga-onebot
```

在宿主机打开 [WebUI](http://127.0.0.1:3080)，按页面提示设置或输入 WebUI 密码，再用手机 QQ 扫码。镜像没有固定的 WebUI 密码。按 `Ctrl+C` 结束日志跟踪，容器仍在后台运行。

示例只把 WebUI 发布到宿主机的回环地址。

- **本机端口冲突**时，把映射改成 `-p 127.0.0.1:13080:3080`，再访问 `http://127.0.0.1:13080`。
- **部署在远程服务器**时，保留示例中的端口映射，在自己的电脑上执行 `ssh -N -L 13080:127.0.0.1:3080 用户名@服务器地址`，保持连接并访问 `http://127.0.0.1:13080`。

### QSign 地址怎么填

| QSign 运行位置 | `QSIGN_BASE_URL` 示例 | `docker run` 参数调整 |
| --- | --- | --- |
| 同一台 Linux 宿主机 | `http://host.docker.internal:18080` | 保留上面的 `--add-host`。若 QSign 只监听宿主机的 `127.0.0.1`，网桥无法直连。 |
| 局域网另一台机器 | `http://192.0.2.10:18080` | 换成实际 IP 和端口，移除 `--add-host`。 |
| 同一自定义 Docker 网络中的容器 | `http://qsign:18080` | 用 `--network bot-net` 替换 `--add-host`。将 `bot-net`、`qsign` 和端口换成已有网络名、服务名和容器内端口。 |

地址只填 HTTP(S) 根地址，勿追加 `/sign` 或 `/healthz`。在上述网络模式下，容器里的 `127.0.0.1` 指向 GA OneBot 自身。请限制签名服务的可访问范围。网络参数可查阅 Docker 的 [主机别名](https://docs.docker.com/reference/cli/docker/container/run/#add-host)、[网桥网络](https://docs.docker.com/engine/network/drivers/bridge/)和[端口发布](https://docs.docker.com/engine/network/port-publishing/)说明。

### QSign 启用了 API Key

把密钥单独写入宿主机当前目录下的 `qsign.key`，确保容器内的 `node` 用户可读。在上面 `docker run` 命令的镜像名**之前**插入这两行。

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
| `LLBOT_WEBUI_HOST` | `0.0.0.0` | WebUI 在容器内的监听地址。宿主机的访问范围由 `-p` 控制。 |
| `LLBOT_WEBUI_PORT` | `3080` | WebUI 在容器内的端口。修改后需同步调整端口映射的最后一项。 |
| `LLBOT_DATA_DIR` | `/app/llbot/data` | 数据目录。修改时要同步调整卷的挂载目标，并确保 `node` 用户可写。 |
| `LLBOT_LOG_LEVEL` | `info` | 日志级别，可选 `debug`、`info`、`warn`、`error`。 |
| `LLBOT_CONTAINER` | `1` | 启用 LLBot 容器模式，建议保留。 |
| `TZ` | `Asia/Shanghai` | 容器时区。 |
| `NTQQ_MODE` / `NTQQ_PROTOCOL` | `direct` / `linux` | 当前 QSign 适配只支持这个组合，通常无需传入。 |
| `NTQQ_ACCOUNT` | 未指定 | 可指定尝试恢复登录的 QQ 号。需要同一设备的有效会话，首次登录仍需扫码。 |

下列设置由插件或启动命令控制。

| 项目 | 初始值或示例行为 |
| --- | --- |
| 实例和配置 | `default`，插件配置位于数据目录下的 `instances/default/plugins.json`。 |
| 签名后端和版本 | `qsign`，运行版本为 `linux-3.2.36-55173`。 |
| QSign 请求超时 | `10000` 毫秒，插件字段为 `sign.qsign.requestTimeoutMs`，范围为 1000 至 60000 毫秒。 |
| 意外断线重试 | 允许自动恢复时，依次等待 5、10、20、40 秒，以后每次最多等待 60 秒。 |
| 容器重启和停机 | 示例命令与 Compose 均设置 `unless-stopped` 和 40 秒停机等待时间。 |
| OneBot 接口 | 镜像预装 NTQQ 协议插件。需要 OneBot 接口时，在 LLBot 中安装并配置对应插件，再按需映射接口端口。`3080` 是管理页面端口。 |

## 用 Docker Compose 启动

与 `docker run` 二选一。在 [compose.yaml](compose.yaml) 同目录创建本机 `.env`，将示例地址替换为容器可访问的服务根地址。示例中的 `qsign` 需要能在 Compose 网络中解析。

```dotenv
QSIGN_BASE_URL=http://qsign:18080
QSIGN_API_KEY=
```

**复用数据卷时注意密钥。** 仓库的 Compose 文件在 `.env` 未设置 `QSIGN_API_KEY` 时也会传入空字符串，覆盖已有密钥。如需沿用旧密钥，请从 `compose.yaml` 的 `environment` 中移除该项。使用密钥文件时也要移除该项，再挂载文件并配置 `QSIGN_API_KEY_FILE`。勿提交 `.env`、密钥、账号数据或日志。

```sh
docker compose pull
docker compose up -d
docker compose logs -f ga-onebot
```

## 数据与停机

- 使用 `docker stop ga-onebot` 正常停机，使用 `docker start ga-onebot` 再次启动。Compose 用户使用 `docker compose stop` 和 `docker compose start`。
- 上面的 `docker run` 使用命名卷 `ga-onebot-data`，Compose 使用项目下的 `llbot-data` 卷。两种示例默认不会共用数据。不要让两个实例同时使用同一设备。
- B5.3 对短暂的本地文件占用进行有限重试。若回执结果未知，仍会保留恢复标记。复用已有数据前请核实原进程及签名会话状态，不要手动移除保护文件来绕过检查。
- 镜像只更新自身管理的插件目录。切换签名服务请先核实原设备状态，再使用独立数据卷。升级前备份原数据卷。

## 构建

[Docker 工作流](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml) 在推送到 main 或手动触发时运行。先检查类型、运行插件测试并构建，再用同一数据卷离线启动两次，检查 QSign 健康探测、WebUI 和正常退出。通过后将 `b5.3`、`latest` 和 `sha-<提交号>` 推送至 `ghcr.io/gfriendyelin/ga-onebot`。包的可见性由 GitHub Packages 管理。

每次通过容器检查后，工作流会先上传 `ga-onebot-linux-amd64` 离线包到本次运行的 Artifacts，保留 14 天。下载并解压后，可在文件所在目录校验和导入镜像。

```sh
sha256sum -c SHA256SUMS
docker load -i ga-onebot.tar.gz
```

导入后可在配置好 `.env` 的 Compose 目录执行 `docker compose up -d --pull never`。本地构建可使用以下命令。

```sh
docker build --build-arg REVISION="$(git rev-parse HEAD)" -t ga-onebot:b5.3 .
```

## 来源

`plugin/` 存放相对于 [NTQQ 协议插件](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol) 修改或新增的源码和测试文件。Dockerfile 按 [upstream.lock](upstream.lock) 拉取并核验完整提交，使用该版本的依赖锁文件，再覆盖对应文件。构建阶段离线加载官方 Native 模块并检查接口，最终镜像仍专用于 QSign。宿主取自 [LLBot v9.0.13](https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/tag/v9.0.13)，构建时校验发布包 SHA-256。此项目没有改动 LLBot 主程序和 DeepSuki-QSign 服务。插件改动沿用原项目的 [GPL-2.0 许可证](LICENSE)。

[上游检查](https://github.com/gfriendyelin/ga-onebot/actions/workflows/upstream-sync.yml) 每天北京时间 10:27 运行。签名、依赖及未知变更等待审核，冲突时仅生成报告，自动合并默认关闭。查看 [同步手册](docs/qsign-integration/UPSTREAM_SYNC.md) 了解权限、暂停开关和回滚步骤。
