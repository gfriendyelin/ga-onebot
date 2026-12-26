# 实现与数据流

## 启动与选择

LLBot 9.1.1 → NTQQ 插件 `apply` → `normalizeSigningSelection` → `mountSigningSelection` → `DirectQQProtocol` → `DirectProtocolClient`。配置有效期覆盖进程，活动插件只有一个所有者。保存新配置后标记待重启。后端错误不会触发跨后端回退。

| 环节 | Native | QSign |
| --- | --- | --- |
| 启动 | 旧配置默认选择。保留 Auth Token 与官方能力查询 | 显式选择，仅 Direct Linux。版本参数来自严格 JSON 生效快照 |
| 请求 | setupSign → createSigningRuntime → createNativeSignBackend → 官方 addon | sendQSignCommand → QSignClientBinding.sign → createQSignProvider → HTTP /sign |
| 令牌 | client-native，原有客户端与 Native 模块处理获取及刷新 | remote-sdk，服务端维护签名令牌。客户端不接管其刷新，也不复用官方 Auth Token |
| 登录凭据 | 沿用各平台存档路径 | 默认预设沿用 `qsign-linux-55173` 存档；其他协议内容使用 `qsign-p1-<指纹>` 独立存档，校验账号、设备、runtime 与会话信息。签名 API Key 与 QQ 登录凭据用途不同 |
| 交付 | 源码保留原实现，构建层验证官方 Native 模块 | 最终镜像只带 QSign 运行所需文件，并复制共享版本解析模块 |

## 版本配置层（B5.6）

`sign.qsign.profile` 是唯一版本来源，`runtime` 由 `linux-<version>-<build>` 派生。`profile-document.js` 负责严格校验与指纹输入，`profile-node.js` 负责文件读取与 SHA-256，`profile-adapters.js` 只接收已校验文档与指纹并声明能力，`profile-identity.js` 负责命名空间映射。插件构建与 `/opt/ga-onebot/profile/` 使用同一份源码。

进程启动时构造一份只读快照：`normalizeQSignConfig` → `ResolvedQSignProfile` → `getProtocolProfile` 按指纹缓存 ProtocolProfile。客户端参数、能力展示、会话路径和恢复绑定都从该快照读取；保存或外部文件变化只标记待重启。协议模板中的 Buffer 由适配器复制，UI 与导入文档拿不到可变引用。

会话侧只有默认指纹映射旧命名空间与旧关联数据；其他指纹使用完整指纹构造文件身份与 v2 关联数据。物理设备键仍只由签名端点与 GUID 决定，与版本无关。

## 恢复元数据（B5.6）

设备归属记录升级为 schema 2，携带 `activeProfile` 与按完整指纹索引的 `accounts`；恢复事务也携带 `profileFingerprint` 与 `runtime`。B5.5 的 schema 1 记录在持有真实实例锁后通过迁移日志、原文件摘要与备份迁移，保留主动退出状态与事务阶段。旧版本仍有活动标记或未结束事务时，目标 profile 被阻止并给出可操作提示，不会自动远端关闭或删除本地记录。真正应用 profile 时把完整文档保存到 `qsign-state/profiles/<指纹>.json`，预览与只读检查不创建文件。

## 回调和连接

1. Provider 检查 `/healthz`，取得本地设备独占权。在 `attachConnection` 绑定连接和身份代次，启动 `/channel/session`。
2. 签名响应和 `/channel/poll` 返回的事件交给 `createChannelManager`。默认请求时限 10 秒、通道时限 15 秒、注册时限 30 秒，最多同时处理 4 个通道任务。
3. `sendQSignChannel` 将事件送回同一个 Direct 客户端和 QQ SSO 连接，结果经 `/channel/complete` 回送服务端。代次已经改变的响应不能提交给新连接。
4. `beforeRegister` 和 `registerQSign` 隔离扫码、恢复与重连。确认注册后才处理在线业务。二维码期限不控制后续连接及心跳。

每条连接最多保留 64 条未完成任务。回执完成后立即释放队列名额和请求体，按接收顺序保留最近 4096 条已完成任务的 ID 和内容指纹。处理中的任务始终参与去重。相同 ID、相同内容只处理一次，内容冲突时整批拒绝。DeepSuki 在同一服务进程中递增分配 ID。超出历史窗口后，无法核对且不大于已淘汰最大值的 ID 会触发恢复保护。服务重启后若 ID 回退到这个范围，也需要重新建立连接。

## 故障与停机

在线阶段每轮间隔 15 秒，先做只读的 `/healthz` 探测。探测暂时不可用、轮询连接未建立或轮询在本地排队超时，都会记录最近错误并等待下一轮。完整轮询成功或新连接上线后清零。连续失败达到 5 次时，若没有在途 POST 和待处理回调，则走原有断线重连流程。

`/channel/poll` 会取走远端事件。已发送的轮询如果丢失响应，下一次轮询无法保证取回同一批事件。此时保留恢复保护。认证失败、协议异常、业务签名、注册和回执沿用各自的错误处理。回执收到 404 时不会在旧连接上另开会话。普通断线和干净停机不调用按设备生效的 `/channel/close`，避免影响后续连接。异常残留由[设备恢复流程](RECOVERY.md)处理。

允许恢复的网络中断按 5、10、20、40 秒退避，随后间隔最多 60 秒。仍有结果未知的 POST 或通道回执时保留恢复保护，禁止盲目重放。主动停用会停止新工作并等待已发出的回执。正常关闭按所属标识核对锁，先清标记后释放锁。短暂占用依次等待 25、50、100、200、400、800 毫秒，每次重新校验所有权。等待耗尽或所有权不匹配时停止清理。

## 构建和升级

Docker 构建从固定提交取得整个插件，再覆盖本仓库的 `plugin/src` 与 `plugin/test`。同步工具先做整段历史分类，再对重叠文件比较原始上游、当前覆盖与新上游。权限和回滚步骤见 [上游同步](UPSTREAM_SYNC.md)。
