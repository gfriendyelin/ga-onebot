# 状态与待办

## 已完成并本地验证

- 保留 Native 默认配置，隔离 Linux 55173 后端、存档和设备状态。
- 核验官方 Windows 模块加载及接口，回归插件类型、构建与测试。
- 验证日常更新分类、碰撞保护、失败不推进基线和冲突报告拦截。维护入口见 [同步手册](UPSTREAM_SYNC.md)。
- 校验容器的 PUID/PGID 参数、挂载路径限制和 Compose 示例。

## 已实现，仍待实际事件验证

- GitHub 定时触发、机器人首次建 PR、权限不足后的比较链接、重复任务去重。
- 自动合并保持关闭。仅在维护者明确启用并满足平台保护时验证低风险合并和发布联动。
- 查看当前提交的 [镜像构建](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml) 和 [上游比较](https://github.com/gfriendyelin/ga-onebot/actions/workflows/upstream-sync.yml) 结果，区分工作流执行成功与候选可合并。

## 进行中与阻塞

- 上游 549cf8df 暂停，先审查 src/index.ts、cmd.ts、依赖和平台包。禁止只改锁文件。
- 原长测目录有历史保护文件，需要核实旧实例及签名会话状态。此次未操作该目录。

## 第二轮尚未开展

- 对实际 NAS 目录核对 ACL、挂载读写模式和降权后的运行身份。容器内 uid 0 的准备阶段不保证能修改 NFS 或 NAS 的受限目录。

- 在 Linux amd64 的独立卷上验证真实扫码、收发、断网恢复、退出清理和经授权的重启恢复。
- 通过短测后进行 Docker 8 小时真实在线观测。根据实际安装的接口插件补测文件、群聊和 OneBot 等业务。
- 需要完整官方环境和相应授权才能进行 Native 真实账号端到端回归。
