# 验证记录

## 上游同步误报与孤立候选恢复 · 2026-12-23

针对 [Actions 51292208290](https://github.com/gfriendyelin/ga-onebot/actions/runs/51292208290) 修复同步工具，未更改插件覆盖、`upstream.lock` 或 `llbot.lock`。两处冲突文件与上游目标逐字节相同，误报来自旧基线不存在时的无条件阻断。相同新增普通文本现需人工审核；真实冲突、模式异常、符号链接、大小写及保留路径继续阻断。候选发布增加本地基线分支名，分页保留同目标所有 PR 的拒绝/去重记录，恢复推送后建 PR 失败且 main 推进的场景，不强推旧分支。

| 验证 | 结果 |
| --- | --- |
| `node --test test/*.test.mjs` | 81 项，80 通过、0 失败、1 跳过；跳过项为 Windows 无权限创建工作树符号链接，索引符号链接检查通过 |
| 实际上游 `a6dba059…` 至 `5a8d59f…` 的 20 路径只读预览 | `review`，两处相同新增覆盖不再误报，`eligible=false`，没有写候选文件或推进版本锁 |
| 候选发布故障模拟 | 覆盖创建 PR 失败、main 推进后恢复、旧孤立分支保留、分页已关闭 PR 去重、树/父提交不匹配阻断和复用分支禁止自动合并 |
| 独立代码复核及 `git diff --check` | 通过，补齐重复大小写覆盖路径回归 |

本机没有 Docker CLI；本次没有重跑插件构建，也没有执行真实账号操作。SDK 1.3 和 `std:timer` 迁移不在本修复内，升级候选仍需独立兼容性验证。推送后的 Linux 兼容性结果以修复 PR 的 Actions 为准。

## B5.6 候选修复与兼容上游合并 · 2026-12-22

本候选以正式仓库 B5.5 基线为起点，只修改 GA OneBot 的插件覆盖、Docker 工具、测试和文档。NTQQ 上游锁定为兼容 LLBot 9.0.13 SDK 1.2 的提交 [`a6dba059c5ccadd49d435ff68a02ada3c63c135e`](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/commit/a6dba059c5ccadd49d435ff68a02ada3c63c135e)。合入的上游内容包括消息事件转换、Store、Harness 工具和登录生命周期注册。需要 SDK 1.3、Cordis 新计时器接口或宿主迁移的提交没有合入。

| 命令 | 结果 |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit` | 通过 |
| `node node_modules/vitest/vitest.mjs run --silent` | 87 个测试文件、826 项通过 |
| `node --test test/*.test.mjs` | 55 项通过，包含 2 项 Docker 构建上下文回归 |
| `node scripts/build.mjs` | 通过，插件、公共 API、WebUI 与 Native 资源校验完成 |
| `node scripts/copy-profile-declarations.mjs .` 与严格消费检查 | 通过，5 个共享声明已复制，`b56-consumer` 与迁移消费用例通过 |
| `node scripts/native-check.mjs` | 通过，Windows x64 官方模块加载、ping 与接口检查完成，未调用账号初始化或真实签名 |
| `actionlint` | 3 份 GitHub Actions 工作流检查通过 |

本轮完整补测发现 `.dockerignore` 漏放行 `docker/qsign-check.mjs`、`docker/locked-run.mjs` 和 `docker/check-lock.mjs`，导致 Dockerfile 的本地 `COPY` 缺少源文件。已补齐三个例外，并新增读取实际 Dockerfile 与 `.dockerignore` 的回归检查，验证全部本地复制源及三个关键工具。维护测试由 53 项增至 55 项。插件覆盖层的 100 个源码与测试文件已逐一比对，独立构建目录与候选保持一致。

插件构建首次受 Windows 沙箱父目录读取权限限制，放开该构建进程的读取限制后，同一源码构建与严格声明消费检查通过。没有为此修改构建脚本。

启动与迁移回归覆盖暂存配置完整比对、安装登记中断、损坏 GUID、旧 schema 迁移、迁移日志摘要、协议指纹与 runtime 交叉校验。恢复回归覆盖外部归属、终态历史、显式退出、快照冲突、关闭确认后的断网、第三次尝试本地收尾和二次设备选择。WebUI 回归覆盖文件选择乱序、预设切换、状态失败锁定和保存时保留其他面板更新。

Windows 本机没有 Docker CLI。用户授权后，已在独立 Linux Docker 主机完成镜像构建与离线 smoke，详细结果见下节。真实 QSign 服务、测试号扫码和 NAS 历史卷迁移未测。未访问生产数据，也未修改 LLBot、DeepSuki-QSign 或 NTQQ 上游仓库。

## B5.6 Linux Docker 构建与离线 smoke · 2026-12-22

在用户授权的隔离 Linux amd64 Docker 主机上构建代码提交 `daa04c66ce38a0d3dc025475d3d7a4d2f126bfad`，镜像仅使用本机测试标签 `ga-onebot-b5.6-test:daa04c6`，没有发布到 GHCR 或替换正式容器。上游 NTQQ 插件按仓库锁定提交下载。

| 验证 | 结果 |
| --- | --- |
| `npm run check` | 通过 |
| Vitest `--maxWorkers=2 --exclude test/nativeTypes.test.ts` | 86 个文件、825 项通过 |
| `node scripts/native-types-check.mjs` | 通过；按上游 `nativeTypes.test.ts` 相同的 TypeScript 编译选项检查 `test/types/nativeInternal.ts` |
| `npm run build`、共享声明复制及严格消费检查 | 通过；生成 5 份共享声明，两个 TypeScript 消费用例通过 |
| `sh docker/smoke.sh ga-onebot-b5.6-test:daa04c6` | 全部通过；锁互斥与 SIGKILL 释放、命名卷复用、绑定目录和嵌套挂载权限、UID/GID 切换、状态文件保留以及拒绝无效身份/只读挂载/系统目录/不匹配用户均通过 |

上游 `test/nativeTypes.test.ts` 将单项测试时限固定为 15 秒。在该主机上，Vitest 于 15 秒报超时，同步类型编译约 33 秒后才结束。没有改动上游测试源码。Docker 构建跳过该 Vitest 文件，并用独立 Node 脚本运行同一 TypeScript 程序和零诊断断言。

Smoke 使用离线本地 QSign 模拟端点，端点返回 503，确认服务能记录签名不可用状态并继续验证 WebUI、进程身份、数据目录及关闭行为。此项不代表连接真实 QSign 或 QQ 登录成功。检查前后正式 `ga-onebot` 容器状态和镜像未变，临时容器与命名卷已清理。

## B5.6 版本配置化 · 2026-12-21

Windows x64，Node.js 24.24.0。按 Dockerfile 的方式在独立目录解出上游 `067d1655c642bddc8227212e516668dad2a16412`，执行 `npm ci --ignore-scripts`，再覆盖本仓库的 `plugin/src` 与 `plugin/test`。未登录真实账号，未操作 NAS，未发送聊天消息。

| 命令 | 结果 |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit` | 通过 |
| `node node_modules/vitest/vitest.mjs run --silent` | 77 个测试文件、713 项通过；基线 687 项全部保留，新增 26 项 |
| `node --test test/*.test.mjs` | 28 项通过；基线 22 项全部保留，新增 6 项 |
| `node scripts/build.mjs` | 通过：插件、公共 API、WebUI 与 Native 资源校验 |

覆盖范围：

- 严格文档：默认预设逐字段解析、固定指纹向量 `8ca3068…ec421`、字段顺序与 id 不影响指纹、任一协议字段或适配器版本变化改变身份、缺失/未知字段、数组、`null`、字符串数字、浮点、溢出、QUA 冲突、内置 id 冒用与危险键。
- 配置与快照：旧 `runtime` 兼容、`runtime`/`profile` 冲突拒绝、未知 runtime 拒绝、未挂载选择时默认预设、按指纹重建协议 profile、`appClientVersion` 与 `wtLoginFrameVer` 不联动。
- 会话：默认文件路径、字段与 v1 关联数据保持；自定义指纹独立文件、命名空间、指纹、runtime 与 v2 关联数据；元数据、账号、设备和跨命名空间篡改均拒绝；相同协议内容不同 id 仍映射旧命名空间。
- 迁移与互斥：B5.5 归属与事务迁移到 schema 2 并保留主动退出、阶段、次数和时间；`closing` 迁移后仍为 `uncertain` 且不重放；未知文件变化暂停；干净切换提交新绑定并保留各版本账号记忆；旧版本残留状态阻止切换；物理设备键不含版本指纹。
- Docker 与工具：两个环境变量互斥、未知预设、非绝对路径、文件不存在或超大、空字符串语义、已保存 profile 优先、同路径内容变化被识别、profile/runtime 不一致拒绝、旧状态阻止切换且不修改配置、只读检查输出 profile 与“远端版本未报告”且不泄露密钥、地址、GUID 或路径。
- 路由与页面数据：`/sign/profile` 暴露生效/已保存摘要、内置预设、受管来源和未报告版本；预览接受有限大小 JSON、拒绝跨站与非法内容、不保存、不登录、不调用恢复；内置 id 冲突返回字段错误。

未执行项（环境阻塞）：

- `docker compose config --quiet`、`docker build`、`sh docker/smoke.sh`：本机没有 Docker CLI。
- 真实账号扫码、在线验证、受控异常退出、主动退出重启：本轮未获得账号与 QSign 运行时授权。
- B5.5 数据卷升级实测、`QSIGN_PROFILE_FILE` 在真实容器内的降权读取：需要 Docker 环境。
- 跨版本真实登录：当前 DeepSuki-QSign 仍固定 Linux 55173，没有可用的新运行时与可信参数。

因此本轮结论是“配置机制与隔离已由自动化测试验证，默认 55173 保持兼容，新增运行时兼容性未验证”。合成配置不能写成线上兼容或登录成功。

## B5.6 审查问题修正 · 2026-12-21

独立审查发现 9 项问题（3 项 P1、6 项 P2），均已在自有覆盖层修正，未修改 LLBot、DeepSuki-QSign 或上游构建脚本。

- R01 保存前完整校验：导出的 Config 在 `~standard.validate` 中先执行 schemastery 字段解析，再执行与运行时一致的 `normalizeSigningSelection` 跨字段校验；无效 QUA、runtime/profile 冲突、内置 id 冒用等在写盘前被拒绝，返回字段路径。`runtime` 取消默认值并隐藏，避免与自定义 profile 自动冲突。
- R02 无有效实例锁不改状态：`select` 仅在启用恢复、实例锁有效且实例归属匹配时才把 `closing` 转为 `uncertain` 或迁移；无 guard、禁用恢复时保持只读。
- R03 迁移日志优先：启动时若存在 `.profile-migration.json`，即使数据文件已是 schema 2，也先完成迁移日志核对再进入原有 `uncertain` 转换。
- R04 先确认归属再迁移：只有当前安装标识与 owner 一致时才迁移旧记录；他属记录保持原样，按原有显式接管流程处理。
- R05 等价快照不冲突：历史快照按重新解析的协议指纹比较，仅展示 id 不同的等价配置复用同一快照。
- R06 已保存状态正确解析：`/sign/profile` 识别规范化后的 `ResolvedQSignProfile` 并校验其指纹，不再把快照当原始文档解析。
- R07 保存条件修正：主保存按钮不再依赖当前后端或受管状态；从 Native 可切到 QSign 并补齐默认或受管版本；版本受环境管理时表单隐藏版本字段、保留受管 profile/runtime，连接与恢复设置仍可保存。
- R08 归属写入统一校验：所有 managed 记录写入复用 `validateManagedV2` 与 8192 字节上限，第 17 个账号条目在提交前拒绝且保留原文件。
- R09 声明进入产物：新增 `scripts/copy-profile-declarations.mjs` 在构建后把共享纯 ESM 模块的 `.d.ts` 复制进 `lib/declarations`，Dockerfile 构建步骤与 `.dockerignore` 白名单已接入；最小 TypeScript 消费检查通过。

复核结果（同一环境）：`tsc --noEmit` 通过；插件 79 个测试文件、732 项通过（含审查方 7 项回归检查与本仓库新增回归）；仓库维护测试 29 项通过；完整构建通过；`b56-consumer.ts` 消费 `lib/declarations/support/types` 的 TypeScript 检查通过。Docker build / Compose / Linux smoke 与真实账号回归仍未执行（本机无 Docker 与授权环境）。

## B5.5 测试号异常退出实测结果

Linux amd64 Docker 隔离实例中，修正版本 `1bbf6e1765a1364b3b7c785468ee5daf3c7fdde3` 复测通过。测试号只扫码一次。本轮总共执行两次 SIGKILL，首轮发现问题，修正后再次强制退出，约 8 秒后免扫码恢复上线，恢复事务为 recovered，注册和心跳验证通过。随后实际观察 68 秒，12 次状态检查均在线。

实测先后修正工作进程锁识别、未指定启动账号时的账号恢复选择，以及恢复过程中替换会话对象的时序问题。687 项插件测试及 [Linux Docker 构建检查](https://github.com/gfriendyelin/ga-onebot/actions/runs/50733014884)通过。两个上游未修改，没有发送聊天消息。

测试结束后退出账号，删除隔离容器与数据卷，移除本轮临时 SSH 授权及本地私钥。原有实例未替换。本次未覆盖断电及长时间稳定性，辅助脚本的停机瞬间文件快照未成功采集，退出码 137、同卷重启、真实在线接口、恢复事务及时间线已核实。

## B5.5 恢复过程的会话对象时序

恢复流程曾在连接阶段设置登录会话后，再创建并替换一次会话对象。真实网络中的安全通道回包可能仍在等待，此时会被识别为过期会话。现保持同一会话对象直到注册完成，新增延迟回包测试验证该顺序。通道失败日志增加命令和受控错误码，不输出请求、响应或登录票据。真实账号结果以本轮最终记录为准。

## B5.5 重启账号选择修正

测试号首次扫码上线后，执行一次 SIGKILL，确认旧锁与恢复记录保留且设备会话被自动重建。随后实例回到扫码页，未达到免扫码恢复目标。原因是未指定启动账号时，原有登录加载逻辑不读取任何已保存账号。

已管理设备现保存上次成功登录账号，启动时保留显式账号配置的优先级。没有历史选择时只自动选择当前设备唯一有效的 QSign 登录记录，主动退出会持久化取消自动恢复。新增测试覆盖账号选择及退出后重启行为。真实账号复测结果以本轮最终实测记录为准。

## B5.5 工作进程集成修正

NAS 上的首次隔离启动发现 LLBot 协议工作进程使用独立 IPC 描述符，原实现只检查当前进程的描述符 3，导致自动恢复没有启用。该轮未扫码、未登录账号，隔离容器与数据卷已停止清理。原有容器保持不变。

启动器现登记持锁管理器 PID，协议工作进程核对真实祖先关系、对应文件身份和 FLOCK 状态。新增 7 项测试覆盖工作进程验证、非祖先 PID、文件替换、失去锁及符号链接等情况。Linux 容器检查增加真实 LLBot 工作进程必须写入设备登记记录的断言，避免只验证启动器而遗漏插件进程。

## B5.5 自动恢复与实例排他锁

本地 Windows x64 类型检查及 73 个插件测试文件共 676 项通过，22 项仓库测试通过。新增测试使用临时数据、模拟 HTTP 和模拟 QQ 连接，没有登录真实账号或连接用户 NAS。

验证覆盖旧记录首次接管、全新设备登记、没有系统锁时禁止恢复、恢复串行合并、按设备备份、认证失败、关闭响应异常及超时、恢复各阶段重启、记录被其他持有者替换、持久化失败、三次失败后暂停、正常等待扫码不增加失败次数、旧客户端关闭后重建会话、WebUI 接口和显示。恢复成功仍需实际注册和心跳完成，HTTP 200 或关闭阶段完成不会单独标记成功。

Linux 发布工作流还会执行真实文件锁互斥和 SIGKILL 后释放检查，并在实际 LLBot 进程上验证权限、重复实例拒绝、普通用户只读诊断、正常退出和重启。结果见对应提交的 [Docker 工作流](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml)。同一设备复制到不同卷或其他主机的并发无法由一个本地文件锁排除，迁移时须停止旧副本。真实账号上的自动恢复和长时稳定性尚未复测。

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
