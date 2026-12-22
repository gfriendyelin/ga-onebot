# QSign 集成维护指南

GA OneBot 将独立的 QSign 后端接入 NTQQ 协议插件。LLBot 主程序和 DeepSuki-QSign 服务都由各自上游维护。本项目只维护插件差异、容器和自动检查工具。

当前为 B5.6 候选运行时代码：QSign 版本参数由严格 JSON 配置驱动，默认预设仍为 Linux 3.2.36-55173。正式构建使用 [upstream.lock](../../upstream.lock) 中的提交。当前锁定的是与 LLBot 9.0.13 SDK 1.2 兼容的 NTQQ 提交 `a6dba059c5ccadd49d435ff68a02ada3c63c135e`，并合入消息事件、Store 和 Harness 工具等不冲突更新。候选提交未经合并不会进入发布镜像。支持 linux/amd64 镜像、Direct、Linux 扫码。

1. [运行与配置](../../README.md) 包含 docker run、Compose、环境变量、版本选择、数据卷及停机方法。
2. [版本配置格式](PROFILE_FORMAT.md) 说明 JSON 契约、指纹、命名空间、快照与迁移边界。
3. [交接说明](HANDOVER.md) 列出当前阻塞点和复现路径。
4. [架构](ARCHITECTURE.md) 说明后端、令牌、回调和连接关系。[决策记录](DECISIONS.md) 说明边界。
5. [文件清单](MODIFIED_FILES.md) 可按路径追踪行为、风险和测试。
6. [上游同步与回滚](UPSTREAM_SYNC.md) 说明更新、保护条件和冲突处理。
7. [验证记录](TEST_REPORT.md)、[待办](TODO.md) 和 [变更记录](CHANGELOG.md) 区分已有证据与后续实机验收。

插件源码在缺少 `sign` 配置时保持 Native。QSign 镜像首次初始化明确选择 QSign，需要设置 `QSIGN_BASE_URL`，配置变更后重启生效。镜像不包含 QSign 服务或完整 Native 运行时。不要复用其他进程正在使用的设备或把原始凭据、二维码和账号日志提交到仓库。
