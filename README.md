# GA OneBot

为 LLBot 9.0.13 构建带 B5.3 QSign 适配的 NTQQ 协议插件镜像。使用 Direct 模式、Linux 3.2.36-55173 协议和外部 QSign 服务。目标平台为 `linux/amd64`。

## 启动

准备独立的 QSign 服务，在 `compose.yaml` 同目录创建本机 `.env`。将示例地址替换为容器能访问的服务根地址。如果服务启用了 API Key，再填写对应值。

```dotenv
QSIGN_BASE_URL=http://qsign:18080
QSIGN_API_KEY=
```

示例中的 `qsign` 需要能在容器网络中解析。容器内的 `127.0.0.1` 指向容器自身。请限制签名服务的网络访问范围。勿提交 `.env`、账号数据或日志。

```sh
docker compose pull
docker compose up -d
docker compose logs -f ga-onebot
```

访问 [本机 WebUI](http://127.0.0.1:3080)，根据 LLBot 提示登录并扫码。初始配置未指定自动登录账号。需要 OneBot 接口时，在 LLBot 中安装并配置相应插件，再按需映射接口端口。当前镜像只预装了改造后的 NTQQ 协议插件，QSign 服务需单独运行。

## 数据与停机

- 使用独立数据卷，保留 `/app/llbot/data`。签名配置、WebUI 凭据和账号会话都属于敏感数据。不要让两个实例同时使用同一设备。
- 配置文件中的签名密钥以明文保存。也可自行挂载密钥文件并设置 `QSIGN_API_KEY_FILE`，同时删除 Compose 中的 `QSIGN_API_KEY` 环境项。文件需允许容器内的 `node` 用户读取。
- 使用 `docker compose stop` 正常停机。B5.3 对短暂的本地文件占用进行有限重试。若回执结果未知，仍会保留恢复标记。复用已有数据前请核实原进程及签名会话状态，不要手动移除保护文件来绕过检查。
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

`plugin/` 存放基于 [NTQQ 协议插件 1.1.9](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/tree/067d1655c642bddc8227212e516668dad2a16412) 修改或新增的源码和测试文件。Dockerfile 检查基线提交并覆盖对应文件，使用该版本的依赖锁文件。宿主取自 [LLBot v9.0.13](https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/tag/v9.0.13)，构建时校验发布包 SHA-256。此项目没有改动 LLBot 主程序和 DeepSuki-QSign 服务。插件改动沿用原项目的 [GPL-2.0 许可证](LICENSE)。
