# 逐文件改动清单

比较对象为 NTQQ 协议插件 1.1.9（067d1655）。路径相对 [plugin/](../../plugin)。修改上游源码 21 个，新增源码 16 个、测试 16 个。所有覆盖文件都须复核，包括 UI 和测试。下表的测试名对应末尾的测试文件，表示最相关的回归入口。WebUI 样式和真实账号结果需另验。

## 插件启动、配置与页面

| 文件及类型 | 入口 | 原行为 → 变更及原因 | 同步风险 | 回归入口 |
| --- | --- | --- | --- | --- |
| src/index.ts 修改 | apply、selectionOf | 加载协议 → 在挂载时固定后端，卸载后释放所有权，防止热切换 | 宿主生命周期、插件注册顺序 | qsignLifecycle |
| src/settings.ts 修改 | NTProtocolSchema | 无后端设置 → 默认 Native，QSign 校验并标记私密字段 | 配置迁移、密钥暴露 | qsignSelectionIntegration |
| src/support/types.ts 修改 | NTProtocolConfig.sign | 无签名项 → 增加可选的后端联合类型，兼容旧配置 | 旧配置反序列化 | qsignSelectionIntegration |
| src/authTokenRoutes.ts 修改 | createAuthTokenRoutes | 只处理官方令牌 → QSign 隔离不适用操作，避免混用令牌 | 身份权限 | qsignRoutes |
| src/loginInfoRoutes.ts 修改 | createSignStatusRoutes、createSupportedProtocolsRoutes | 登录和协议查询 → 另提供后端状态与能力，避免误导用户 | 接口兼容、状态脱敏 | qsignRoutes |
| src/client/LoginMethod.tsx 修改 | LoginMethod | 统一令牌门槛 → 按后端展示可用登录方式 | UI 登录限制 | qsignRoutes、页面复查 |
| src/client/NTProtocolPage.tsx 修改 | NTProtocolPage | 协议设置页 → 串接签名设置与状态，提示重启 | 保存与轮询 | qsignLifecycle、页面复查 |
| src/client/loginOptions.ts 修改 | SupportedProtocolsSource | 只有官方查询来源 → 接受 qsign，识别固定能力 | 联合类型变化 | nativeCompatibility |
| src/client/QSignStatus.tsx 新增 | QSignStatus | 无独立状态视图 → 展示阶段、待处理回调及恢复提示 | 误报在线 | qsignRoutes、页面复查 |
| src/client/SigningSettings.tsx 新增 | SigningSettings | 无 QSign 设置入口 → 填写后端配置与私密字段 | 密钥回显 | qsignSelectionIntegration、页面复查 |
| src/qqProtocol/direct.ts 修改 | DirectQQProtocol | 官方认证启动 → 区分后端、恢复存档和退避重连，停用时等待回执 | 重复登录、未清理资源 | qsignClientIntegration、qsignCleanup |

## Direct 核心

下表源码前缀为 `src/qqProtocol/direct-lib/`。

| 文件及类型 | 入口 | 原行为 → 变更及原因 | 同步风险 | 回归入口 |
| --- | --- | --- | --- | --- |
| appInfo.ts 修改 | getDeviceNameForGuid | 通用设备名 → 允许按 GUID 派生稳定名称 | 设备身份漂移 | qsignLogin |
| client.ts 修改 | DirectProtocolClient、registerQSign、sendQSignChannel | 官方签名与发包 → 增加连接代次、注册屏障、通道及停机等待，共用原连接 | 重入、旧回包、重复注册 | qsignClientIntegration、signingSetup |
| ecdh.ts 修改 | generateEcdhKeyPair | 原有编码 → 为独立协议增加标准压缩选项，默认行为保留 | 线格式偏差 | qsignLogin |
| login.ts 修改 | fetchQrCode、buildWtLoginFrame | 固定上下文 → 传递本次登录配置和请求上下文 | 二维码、跨次状态 | qsignLogin |
| online.ts 修改 | registerOnline、buildSsoInfoSync、startHeartbeat | 通用注册 → 区分扫码、恢复与重连，确认注册成功再在线 | 误报在线、心跳丢失 | qsignClientIntegration、qsignWire |
| packet.ts 修改 | PacketContext、buildSsoHead12、buildSsoHead13 | 隐式协议 → 显式传递 Profile、帧类型与追踪信息 | 封包兼容 | qsignWire |
| session.ts 修改 | saveSession、loadSession、getSessionFilePathForUin | 原协议存档 → QSign 独立路径并验证账号归属，保留旧路径 | 错用凭据 | qsignPersistedSession、nativeCompatibility |
| sign.ts 修改 | setupSign、requestSign、getSignStatus | 直接 Native 调用 → 通过适配器保留官方初始化和签名语义 | 令牌、回调、异常约定 | signingFacade、signingSetup |
| ssoReserved.ts 修改 | buildSsoReservedField | 通用保留区 → 增加 55173 分支，要求明确帧协议 | 字段遗漏 | qsignWire |
| supportedProtocols.ts 修改 | fetchSupportedProtocols | 官方能力探测 → QSign 固定 Linux，Native 继续使用官方查询 | 错误授权或回退 | nativeCompatibility、qsignRoutes |
| profiles/index.ts 修改 | getProtocolProfile、getActiveProfile | 单维缓存 → 加入后端维度，避免交叉污染 | 多端兼容 | nativeCompatibility、qsignWire |
| profiles/types.ts 修改 | SessionProfile、ProtocolProfile | 平台类型 → 支持专用存档及线格式 | 类型与协议不一致 | qsignWire、类型检查 |
| profiles/qsign-linux.ts 新增 | QSIGN_LINUX_PROFILE | 无专属配置 → 独立 Linux 55173 扫码能力与存档名 | 版本错配 | qsignWire、qsignLogin |
| signing/types.ts 新增 | SignBackend、SigningError、SigningStatus | 无跨后端约定 → 统一状态、错误和请求类型 | 契约漂移 | signingBackend、类型检查 |
| signing/native-backend.ts 新增 | createNativeSignBackend | 无适配层 → 保留 Native 调用和客户端令牌归属 | 错误返回变化 | signingBackend、signingFacade |
| signing/runtime.ts 新增 | createSigningRuntime | 无统一生命周期 → 管理初始化、重入、状态及关闭 | 并发与死锁 | signingBackend |
| signing/selection.ts 新增 | normalizeSigningSelection、mountSigningSelection | 无实例互斥 → 固定有效配置和所有者，配置变化提示重启 | 热更新串号 | qsignSelectionIntegration、qsignLifecycle |
| qsign/channel-manager.ts 新增 | createChannelManager | 无外部回调 → 排队、去重、限流和过期处理 | 重放、积压 | qsignChannel |
| qsign/client-binding.ts 新增 | QSignClientBinding.attach、beforeRegister | 无绑定 → 关联连接和账号代次，隔离过期请求 | 串会话 | qsignClientIntegration |
| qsign/config.ts 新增 | normalizeQSignConfig、limits | 无独立校验 → 检查地址、版本、请求超时和限制 | 参数漂移 | qsignHttp |
| qsign/deadline.ts 新增 | monotonicNow、bounded | 无共享时限 → 统一取消及剩余时间判断 | 请求悬挂 | qsignHttp、qsignChannel |
| qsign/http-client.ts 新增 | createQSignHttpClient | 无外部服务客户端 → 封装探活、签名和通道调用 | 超时、未知回执 | qsignHttp |
| qsign/index.ts 新增 | createQSignProvider、normalizeQSignConfig | 无公共入口 → 导出 Provider 及配置类型 | 外部引用失效 | 类型检查、构建 |
| qsign/provider.ts 新增 | createQSignProvider、attachConnection、sign | 无远端后端 → 协调探活、登录、签名、恢复和停机 | 未确认操作重试 | qsignProvider、qsignClientIntegration |
| qsign/session-manager.ts 新增 | acquireDeviceSession、releaseOwned | 无设备独占 → 锁、恢复标记与短暂占用重试 | 误删他人锁 | qsignSession、qsignCleanup |
| qsign/types.ts 新增 | decodeBatch、decodeSign | 无响应验证 → 约束响应结构与回调事件 | 异常数据进入协议 | qsignHttp、qsignChannel |

## 新增回归测试

这些场景原先没有对应的专项检查。下表列出文件验证的行为和上游变更时容易漏掉的风险。路径相对 `plugin/test/`，除前两项外均位于 `unit/qqProtocol/`。

| 测试文件 | 被测入口和新增断言 | 要防止的回归 |
| --- | --- | --- |
| qsignLifecycle.test.ts | apply 的挂载、修改、卸载 | 热切换覆盖活动后端 |
| routes/qsignRoutes.test.ts | createSignStatusRoutes 和认证路由的权限与返回值 | 官方令牌误用 |
| nativeCompatibility.test.ts | getProtocolProfile、fetchSupportedProtocols 和旧存档路径 | 破坏八种 Native 平台及拒绝授权行为 |
| qsignChannel.test.ts | createChannelManager 的调度、过期和去重 | 通道阻塞或重复回执 |
| qsignCleanup.test.ts | releaseOwned 的暂时占用与所有权检查 | 残留或误删保护文件 |
| qsignClientIntegration.test.ts | DirectProtocolClient 登录、注册、重连及停用 | 额外连接、错误重放 |
| qsignHttp.test.ts | normalizeQSignConfig、createQSignHttpClient 的响应与超时 | 接受错误响应 |
| qsignLogin.test.ts | fetchQrCode 等扫码请求字节向量 | 登录帧偏差 |
| qsignPersistedSession.test.ts | saveSession、loadSession 跨账号与平台隔离 | 旧票据误用 |
| qsignProvider.test.ts | createQSignProvider 生命周期与故障 | 状态错乱 |
| qsignSelectionIntegration.test.ts | mountSigningSelection 跨模块实例的所有权与配置冻结 | 密钥暴露、并发后端 |
| qsignSession.test.ts | acquireDeviceSession 和恢复标记持久化 | 重复设备会话 |
| qsignWire.test.ts | QSIGN_LINUX_PROFILE 与帧字段 | 改坏原协议 |
| signingBackend.test.ts | createSigningRuntime 和 createNativeSignBackend 的并发、失败、重入 | 初始化死锁 |
| signingFacade.test.ts | setupSign、requestSign 的参数与返回值 | 官方签名契约变化 |
| signingSetup.test.ts | DirectProtocolClient 初始化等待和重试 | 无令牌误启动、失败缓存 |

## 容器与维护工具

| 文件 | 行为、原因与风险 | 检查 |
| --- | --- | --- |
| Dockerfile、upstream.lock | 原先固定标签和散列，现在只以锁定提交取源码并复核 HEAD，离线加载官方模块。生产层继续只带 QSign 所需运行文件 | Docker 构建、native-check |
| Dockerfile、.dockerignore、docker/entrypoint.sh | root 仅启动权限准备，setpriv 清理附加组并降权后执行原有 init.mjs 和 LLBot，保留命令参数和停机信号 | 检查进程实际身份与能力 |
| docker/permissions.mjs、test/permissions.test.mjs | parseId 校验 PUID/PGID，checkDataPath 校验独立可写挂载，prepare 通过打开的文件描述符调整受管路径。现有挂载的所有权会改变 | 编号、目录防护、跨挂载检查 |
| compose.yaml、docker/smoke.sh、docker/smoke.mjs | Compose 传递 PUID 和 PGID。发布及 PR 工作流复用同一套离线检查，测试默认卷、绑定目录、身份迁移、配置保持和异常拒绝 | Compose 校验、Linux 容器验证 |
| scripts/native-check.mjs | 新增官方 loader、ping 和接口断言，防止误用纯模拟结果 | Windows 与镜像构建阶段 |
| scripts/upstream-sync.mjs | 新增 plan、prepare、report，比较完整范围，冲突时只生成报告 | test/upstream-sync.test.mjs |
| scripts/apply-candidate.mjs | 新增候选补丁摘要核验，阻止错误产物进入测试或提交 | 兼容性及提案作业 |
| scripts/publish-candidate.mjs | 新增 getBranch、safeToMerge 和建 PR 逻辑。避免重复推送或合并未测提交 | test/merge-policy.test.mjs |
| test/upstream-sync.test.mjs、test/merge-policy.test.mjs、test/release.test.mjs | 新增临时 Git 仓库、GitHub 合并条件、未解决冲突拦截 | node --test test/*.test.mjs |
| .github/workflows/upstream-sync.yml、.github/workflows/qsign-compat.yml | 新增定时检查、候选审查和只读构建，避免运行候选时授予写权限 | actionlint、上游比较、PR |
| .github/workflows/docker.yml | 发布前增加策略测试，避免误发冲突报告分支 | GitHub Actions |
| .github/CODEOWNERS、.gitignore、.dockerignore | 新增审查归属，明确允许提交和打包的文件 | git ls-files、Docker 构建 |
