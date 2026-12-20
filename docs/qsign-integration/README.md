# QSign 集成维护指南

GA OneBot 将独立的 QSign 后端接入 NTQQ 协议插件。LLBot 主程序和 DeepSuki-QSign 服务都由各自上游维护。本项目只维护插件差异、容器和自动检查工具。

当前为 B5.3 运行时代码加第一轮维护工具。正式构建使用 [upstream.lock](../../upstream.lock) 中的提交。候选提交未经合并不会进入发布镜像。支持 linux/amd64 镜像、Direct、Linux 3.2.36-55173 扫码。

1. [运行与配置](../../README.md) 包含 docker run、Compose、环境变量、数据卷及停机方法。
2. [交接说明](HANDOVER.md) 列出当前阻塞点和复现路径。
3. [架构](ARCHITECTURE.md) 说明后端、令牌、回调和连接关系。[决策记录](DECISIONS.md) 说明边界。
4. [文件清单](MODIFIED_FILES.md) 可按路径追踪行为、风险和测试。
5. [上游同步与回滚](UPSTREAM_SYNC.md) 说明更新、保护条件和冲突处理。
6. [验证记录](TEST_REPORT.md)、[待办](TODO.md) 和 [变更记录](CHANGELOG.md) 区分已有证据与后续实机验收。

插件源码在缺少 `sign` 配置时保持 Native。QSign 镜像首次初始化明确选择 QSign，需要设置 `QSIGN_BASE_URL`，配置变更后重启生效。镜像不包含 QSign 服务或完整 Native 运行时。不要复用其他进程正在使用的设备或把原始凭据、二维码和账号日志提交到仓库。
