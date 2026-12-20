# 项目交接

## 接手提示

> 在 GA OneBot 仓库工作，先读本页、[验证记录](TEST_REPORT.md) 和 [同步手册](UPSTREAM_SYNC.md)。用 git status、upstream.lock、最新 Actions 运行和镜像的完整提交号核实当前状态。只维护本仓库的插件覆盖、测试和容器工具。LLBot 与 DeepSuki-QSign 只读，发现上游缺陷就整理复现证据交给用户。不得在上游提交、未经审查替换签名代码、移除设备保护或擅自登录、外发和保留账号凭据。

## 当前基线

- 第一轮维护工具已加入，运行时代码保持 B5.3。主程序 LLBot 9.0.13，插件基线 NTQQ 1.1.9。当前版本以 [锁文件](../../upstream.lock) 为准。不要用浮动 latest 判断版本。
- [逐文件清单](MODIFIED_FILES.md) 包括 37 个源码文件和 16 个插件测试文件。默认 Native 的选择在 signing/selection.ts，镜像在 docker/init.mjs 初始化 QSign。
- 关键路径为 `apply → DirectQQProtocol → DirectProtocolClient → QSignClientBinding → createQSignProvider`。通道经 `sendQSignChannel` 复用 QQ 连接，`acquireDeviceSession` 管理设备所有权。详见 [架构](ARCHITECTURE.md)。
- 插件基线 634 项测试通过。权限更新后本地 20 项维护测试通过。容器的 CI 结果请看 [构建记录](https://github.com/gfriendyelin/ga-onebot/actions/workflows/docker.yml)。
- NAS 挂载需是专用读写目录。镜像入口先用 root 运行 permissions.mjs，再用 setpriv 切换到 PUID:PGID（默认 1000:1000）。配置初始化、插件和 LLBot 均在降权后运行。不要将容器配置中的 root 等同于 LLBot 实际身份。排查 EACCES 时先核对挂载、启动日志、ACL 和密钥文件可读性。
- 已知阻塞为 [067d1655 至 549cf8df](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/compare/067d1655c642bddc8227212e516668dad2a16412...549cf8df52be3b8fc7f839200c841530ed545c3f) 的 src/index.ts 导入冲突。本地新增签名选择和状态，上游引入 Harness 并增加插件注册。另涉及命令表、依赖及 Native 包版本。保留双方意图，在独立候选中审核整个范围。此更新没有进入当前镜像。
- 前次 Windows 长测目录仍有保护文件。不得拿它当空白目录做容器测试。B5.3 对短暂占用的修复已复现验证，但不能证明之前残留的唯一原因。

## 下一轮

选择由已验证提交标识的镜像与独立数据卷。先验证 QSign 可达、扫码、收发范围、受控中断、恢复和正常停机，再做长测。涉及重启保留会话时先确认该轮授权。出现异常先分清宿主、插件和外部签名服务，只修本项目。不要将离线模拟、Windows 长测或 Native 接口加载记为 Docker 真实账号验收。

改动后运行维护测试及插件构建。同步更新文件清单、变更记录、验证记录、待办及本页，注明未通过项和回滚版本。
