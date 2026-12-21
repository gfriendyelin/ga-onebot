# 验证记录

## B5.4 认证失败清理与恢复诊断

Windows x64 本地类型检查通过，72 个插件测试文件共 651 项通过，21 项仓库维护测试通过。插件、WebUI 和公共 API 打包通过，打包阶段验证 Native 构建产物。未登录真实账号或连接用户 NAS。

新增回归覆盖首次建会话收到 401/403 后释放本进程记录、旧客户端关闭不影响新持有者、已有会话认证失败继续保护、断线恢复时认证失败继续保护、并发登录等待关闭、文件权限与只读存储故障、空间与配额不足、清理失败保留现场、WebUI 对应建议及只读脚本不修改数据或泄露凭据。已有断网重连、登录凭据隔离和正常停机测试继续执行。

Linux Docker 发布阶段会重新执行类型检查、全部插件测试与打包，并在离线临时数据卷及绑定目录中验证实际运行身份、NAS 权限迁移、正常退出、重启和以普通用户运行只读诊断脚本。结果见对应提交的 [Docker 工作流](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml)。真实 NAS 的历史残留及远端会话需按[恢复手册](RECOVERY.md)核实，升级不会自动清除旧记录。

## NAS 目录权限 · 2026-12-20

本地 20 项维护测试通过（含 4 项新增测试）。Docker Compose 5.8.1 配置解析验证默认 1000:1000 和自定义 1026:100，README 的 Shell 示例、入口及测试脚本语法、工作流静态检查通过。

Linux 发布与兼容性工作流执行 `sh docker/smoke.sh <本地镜像名>`，使用临时命名卷及 root 所有的绑定目录。检查 /proc 中的真实 UID、GID、附加组、有效权限和禁止提权标记，换用户重启后核对插件配置摘要和保留文件。检查软链接、多重硬链接、嵌套挂载及只读挂载，拒绝无效 ID 和系统路径。结果以[对应提交的构建](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml)为准。未在用户 NAS 或真实账号上运行。

## 第一轮本地验证 · 2026-12-20

Windows x64，Node.js 24.24.0，Vitest 4.1.12。独立解出上游 `067d1655`，叠加本仓库 plugin/src、plugin/test，使用与该版本锁文件匹配的本地依赖。未登录账号。

| 验证 | 结果和边界 |
| --- | --- |
| node <仓库>/scripts/native-check.mjs | 实际加载 win-x64 官方生产模块 0.1.0，校验、ping、必要接口通过。未调用账号初始化和真实签名。 |
| npm run check、npm test -- --silent、npm run build 对应的 tsc、Vitest 和构建脚本 | 类型检查通过，70 个文件共 634 项通过。新增 10 项覆盖八种协议、存档和授权拒绝。构建包含 WebUI 与 Native 资源校验。 |
| node --test test/*.test.mjs | 16 项通过，覆盖版本锁、普通与混合提交、撤销、敏感调用、三方合并、删除改名、保留目录、分支变化及冲突发布保护。 |
| actionlint 1.7.12 | 检查三份工作流通过。 |
| 真实上游范围 067d1655 → 549cf8df | 最终差异 30 个文件，计入过程路径共 31 个。src/index.ts 同位置导入冲突。临时分支仅暂存报告，补丁可应用，锁不变。单独运行发布检查按设计返回失败，阻止误发。 |

本地 esbuild 首次受 Windows 沙箱父目录读取限制，提示 `Access is denied`。在同一独立验证目录允许正常读取后重新构建通过。当前电脑没有 Docker CLI。Linux Native 加载、镜像与离线启动的结果以 [Docker 工作流](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml) 中对应提交为准。兼容性检查不会使用生产密钥或真实 QQ。

## 真实账号与历史故障

| 范围 | 证据 |
| --- | --- |
| B5 / B5.1，Windows | 测试账号扫码、接收和自发消息。一次临时授权的进程重启约 1.13 秒后恢复。第一次长测在 3 小时 5 分 28 秒结束，定时网络重启后没有自动恢复。 |
| B5.2，Windows | 只切断实例到 QSign 的访问 42.017 秒，恢复网络后 33.369 秒重连，同一账号无需再扫，两个主动心跳正常。 |
| B5.2，8 小时 | 在线采样 2878/2878，主动心跳 96/96。退出后仍有设备锁及恢复标记各一个。具体文件系统错误码未记录。 |
| B5.3，Windows 故障注入 | 在 B5.2 复现文件短时占用。修复后同设备 6 轮正常停机无残留。丢失回执保留标记，超长占用按预期报 remove-marker/EBUSY。 |
| B5.3，原镜像 | [此前构建](https://github.com/gfriendyelin/ga-onebot/actions/runs/50605956802) 已通过同卷两次模拟启动。没有验证 Docker 中真实账号长期在线。 |

## 复现入口

在装好依赖的独立插件副本执行以下命令。不要直接覆盖原上游工作区。Docker 构建自动按版本锁准备副本并执行同一组检查。

```sh
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run --silent
node scripts/build.mjs
```

第二轮需记录镜像完整提交号、卷来源、观察时长、连接恢复耗时、主动心跳、停机后锁与标记数量。真实账号的登录、外发和凭据保留范围以该轮授权为准。
