# 实现与数据流

## 启动与选择

LLBot 9.0.13 → NTQQ 插件 `apply` → `normalizeSigningSelection` → `mountSigningSelection` → `DirectQQProtocol` → `DirectProtocolClient`。配置有效期覆盖进程，活动插件只有一个所有者。保存新配置后标记待重启。后端错误不会触发跨后端回退。

| 环节 | Native | QSign |
| --- | --- | --- |
| 启动 | 旧配置默认选择。保留 Auth Token 与官方能力查询 | 显式选择，仅 Direct Linux 55173。由服务端负责签名授权 |
| 请求 | setupSign → createSigningRuntime → createNativeSignBackend → 官方 addon | sendQSignCommand → QSignClientBinding.sign → createQSignProvider → HTTP /sign |
| 令牌 | client-native，原有客户端与 Native 模块处理获取及刷新 | remote-sdk，服务端维护签名令牌。客户端不接管其刷新，也不复用官方 Auth Token |
| 登录凭据 | 沿用各平台存档路径 | 独立 qsign-linux-55173 存档，校验账号、设备及会话信息。签名 API Key 与 QQ 登录凭据用途不同 |
| 交付 | 源码保留原实现，构建层验证官方 Native 模块 | 最终镜像只带 QSign 运行所需文件 |

## 回调和连接

1. Provider 检查 `/healthz`，取得本地设备独占权。在 `attachConnection` 绑定连接和身份代次，启动 `/channel/session`。
2. 签名响应和 `/channel/poll` 返回的事件交给 `createChannelManager`。默认请求时限 10 秒、通道时限 15 秒、注册时限 30 秒，最多同时处理 4 个通道任务。
3. `sendQSignChannel` 将事件送回同一个 Direct 客户端和 QQ SSO 连接，结果经 `/channel/complete` 回送服务端。代次已经改变的响应不能提交给新连接。
4. `beforeRegister` 和 `registerQSign` 隔离扫码、恢复与重连。确认注册后才处理在线业务。二维码期限不控制后续连接及心跳。

## 故障与停机

允许恢复的网络中断按 5、10、20、40 秒退避，随后间隔最多 60 秒。仍有结果未知的 POST 或通道回执时保留恢复保护，禁止盲目重放。主动停用会停止新工作并等待已发出的回执。正常关闭按所属标识核对锁，先清标记后释放锁。短暂占用依次等待 25、50、100、200、400、800 毫秒，每次重新校验所有权。等待耗尽或所有权不匹配时停止清理。

## 构建和升级

Docker 构建从固定提交取得整个插件，再覆盖本仓库的 `plugin/src` 与 `plugin/test`。同步工具先做整段历史分类，再对重叠文件比较原始上游、当前覆盖与新上游。权限和回滚步骤见 [上游同步](UPSTREAM_SYNC.md)。
