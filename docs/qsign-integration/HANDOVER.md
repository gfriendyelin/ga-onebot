# 项目交接

## 接手提示

> 在 GA OneBot 仓库工作，先读本页、[版本配置格式](PROFILE_FORMAT.md)、[验证记录](TEST_REPORT.md) 和 [同步手册](UPSTREAM_SYNC.md)。用 git status、upstream.lock、最新 Actions 运行和镜像的完整提交号核实当前状态。只维护本仓库的插件覆盖、测试和容器工具。LLBot 与 DeepSuki-QSign 只读，发现上游缺陷就整理复现证据交给用户。不得在上游提交、未经审查替换签名代码、移除设备保护或擅自登录、外发和保留账号凭据。

## 当前基线

- 运行时代码为 B5.6：QSign 版本参数由严格 JSON 配置驱动，默认预设仍为 Linux 3.2.36-55173。主程序 LLBot 9.0.13，插件以 NTQQ 1.2.0 的兼容提交 `a6dba059c5ccadd49d435ff68a02ada3c63c135e` 为锁定上游，并保留本项目的 QSign 覆盖。当前版本以 [锁文件](../../upstream.lock) 为准。不要用浮动 latest 判断版本。
- 共享规则位于 `plugin/src/qqProtocol/direct-lib/qsign/profile-document.js`、`profile-identity.js`、`profile-adapters.js` 与 `profile-node.js`，插件与 Docker 工具直接共用，镜像内位于 `/opt/ga-onebot/profile/`。
- [逐文件清单](MODIFIED_FILES.md) 包括源码与测试文件。默认 Native 的选择在 `signing/selection.ts`，镜像在 `docker/init.mjs` 初始化 QSign。
- 关键路径为 `apply → DirectQQProtocol → DirectProtocolClient → QSignClientBinding → createQSignProvider`。通道经 `sendQSignChannel` 复用 QQ 连接，`acquireDeviceSession` 管理设备所有权。详见 [架构](ARCHITECTURE.md)。
- B5.6 候选本地验证：插件 87 个测试文件共 826 项通过，仓库维护测试 55 项通过，类型检查、插件/WebUI 构建与产物声明消费检查通过。本轮补齐 Docker 构建上下文漏掉的三个启动工具，并新增本地 `COPY` 源检查。独立审查提出的 R01–R09 和后续恢复、启动、WebUI 回归已修正，见[验证记录](TEST_REPORT.md)。容器镜像构建与真实账号联调未在本机执行。
- NAS 挂载需是专用读写目录。镜像入口先用 root 运行 permissions.mjs，再用 setpriv 切换到 PUID:PGID（默认 1000:1000）。配置初始化、插件和 LLBot 均在降权后运行。不要将容器配置中的 root 等同于 LLBot 实际身份。排查 EACCES 时先核对挂载、启动日志、ACL 和密钥文件可读性。
- 上游 1.3.0 需要 LLBot SDK 1.3 与新的计时器接口，和当前 LLBot 9.0.13 的 SDK 1.2 不兼容。本候选锁定兼容的 `a6dba059c5ccadd49d435ff68a02ada3c63c135e`，合入消息事件、Store、Harness 工具及插件注册等不冲突更新。SDK 迁移和计时器接口变更留在上游同步报告中，未强行带入镜像。
- 前次 Windows 长测目录仍有保护文件。不得拿它当空白目录做容器测试。B5.3 对短暂占用的修复已复现验证，但不能证明之前残留的唯一原因。

## 下一轮

2026-12-23 同步修复：`notice.ts` 和 `decodeForwardAndEvents.test.ts` 在本地与上游 `5a8d59f…` 完全相同，此前被“基线不存在”的通用规则误判。现仅对相同新增普通文本覆盖放行为人工审核；候选分支加入本地基线，恢复无 PR 的旧孤立分支场景并保留跨基线拒绝记录。运行时版本锁不变，SDK 1.3 与新计时器迁移仍待单独验证。见 [同步手册](UPSTREAM_SYNC.md) 和 [本次验证](TEST_REPORT.md#上游同步误报与孤立候选恢复--2026-12-23)。

选择由已验证提交标识的镜像与独立数据卷。先验证 QSign 可达、扫码、收发范围、受控中断、恢复和正常停机，再做长测。涉及重启保留会话时先确认该轮授权。出现异常先分清宿主、插件和外部签名服务，只修本项目。不要将离线模拟、Windows 长测或 Native 接口加载记为 Docker 真实账号验收。

B5.6 之后仍需实测：Docker 镜像构建与 smoke、`QSIGN_PROFILE`/`QSIGN_PROFILE_FILE` 在真实容器的加载与锁状态、B5.5 卷升级迁移、默认 55173 的扫码/恢复/主动退出回归。只有上游确实支持新的 QQ 运行时并有可信参数时，才安排跨版本真实登录验证。

改动后运行维护测试及插件构建。同步更新文件清单、变更记录、验证记录、待办及本页，注明未通过项和回滚版本。
