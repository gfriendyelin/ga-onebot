# 上游同步、冲突处理与回滚

[检查记录](https://github.com/gfriendyelin/ga-onebot/actions/workflows/upstream-sync.yml) · [兼容性检查](../../.github/workflows/qsign-compat.yml) · [分类与合并代码](../../scripts/upstream-sync.mjs)

## 日常操作

- 每天 UTC 02:27（北京时间 10:27）检查 NTQQ 插件的 main，与本仓库 [版本锁](../../upstream.lock) 比较。LLBot 和 DeepSuki-QSign 不属于同步目标。
- 手动运行默认只预览。勾选 `publish` 或由定时任务触发才会在 **ga-onebot** 建候选分支和 PR。同步工具、测试、工作流或锁文件推入 main 时按工作流中的路径过滤执行只读比较。
- 仓库变量 `UPSTREAM_SYNC_PAUSED=true` 暂停后续检查。需要立即停止还应取消正在运行的任务。将 `UPSTREAM_AUTO_MERGE` 清空或设为 false 关闭自动合并，默认关闭。
- 运行摘要含两个提交、完整比较链接、全范围涉及的路径、原因和函数线索。候选补丁保存为 `candidate-<摘要>`，保留 30 天。分类失败时查看失败作业，不推进基线。

## 候选如何产生

`inspect` 只从公开上游读取 Git 对象。检查基线是目标的祖先，列出中途出现后又撤回的文件。已有同路径覆盖文件由 Git 对本地副本、旧基线和目标做三方合并。仅在整批无冲突时写候选锁。非重叠功能由 Docker 从新提交取回，无需向仓库导入整份上游源码。

| 结果 | 行为 |
| --- | --- |
| current | 无新提交，不生成候选。 |
| ordinary | 仅限已存在的说明文档、指定表情数据和少数消息处理文件。业务代码即使分类普通仍需人工合并。 |
| review | 签名、Native、协议、配置、依赖、覆盖文件、增删、改名、未知路径和可疑调用等，整批生成待审草稿。 |
| conflict | 文本冲突、覆盖文件被删除、Provider 保留区、路径碰撞或链接等，丢弃本次所有候选源码改动，仅生成报告和草稿。发布检查禁止直接合入冲突报告。 |

上游新增的文件若已提前择取到本地，只有双方均为普通文本文件、唯一路径及大小写一致、内容一致（允许 LF/CRLF 差异）时，才记录为已包含并进入 `review`，不重复覆盖。内容不同、异常模式、符号链接和保留区仍阻断。

检查使用路径、差异行和函数名提示，不能完整解析跨模块调用链。审核人须查看比较中的实际调用者、导入、令牌归属、报文、注册及停机顺序。签名改动即使没有文本冲突也不能自动合并。

## 写入与权限

1. `verify` 与 `propose` 分开读取同一运行的补丁并核对 SHA-256。前者只读，构建并两次离线启动，后者只写候选分支和 PR，不执行上游脚本。冲突时跳过构建，保留报告。普通 PR 和人工处理后的 PR 也有独立兼容性工作流。
2. 候选分支名为 `sync/ntqq-<目标提交>-<本地 main 基线>`。PR 已创建时，旧格式 `sync/ntqq-<目标提交>` 和同目标所有新格式分支的已开、已关闭记录都会去重，跨基线也不会自动重开被拒绝的目标。若推送成功但创建 PR 失败，main 推进后会使用新的确定性分支，保留原孤立分支。相同基线的已有分支仍校验内容和父提交，不匹配则暂停，不强推。创建 PR 失败时看作业摘要中的比较链接，检查 [Actions 权限设置](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)。仓库需允许 Actions 创建 PR。工作流不自动批准任何 PR。
3. 仅当显式设置 `UPSTREAM_AUTO_MERGE=true`、main 有平台保护、同次验证成功且只涉及合规数据或文档，才会尝试自动合并。仅处理本次新建的机器人 PR，复核仓库、目标分支、基线、已测提交、非草稿和 GitHub 的 clean 状态。合并时指定头提交，拒绝或条件未就绪则交人工。合并成功后显式触发 Docker 构建，详见 [GitHub 事件触发规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)。
4. [CODEOWNERS](../../.github/CODEOWNERS) 指定审查人。平台强制审核还需 main 的保护规则。建议禁止强推、要求分支保持最新、要求 compatibility 成功并启用代码所有者审核。若平台要求审核，机器人不会绕过。没有在本次提交中更改仓库级权限或规则。

## 本地预览

使用 Node.js 24 和 Git，在仓库根目录执行。命令本身不改当前分支或上游。

```sh
git clone --bare --single-branch --branch main --no-tags https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol.git ../ntqq-readonly.git
node scripts/upstream-sync.mjs ../ntqq-readonly.git
node --test test/*.test.mjs
```

需要重现补丁时只在干净的临时副本内追加 `--stage`，用 `git diff --cached` 查看。工具没有自动推送步骤，远端写入由单独的作业完成。

## 人工解决与回滚

1. 暂停定时任务，记录上游起止提交、冲突路径及原运行链接。从最新 main 创建修复分支，重现原始范围，保留双方功能，禁止整文件择一覆盖。报告分支本身不能作为升级结果。
2. 对每个重叠文件检查三方差异，更新适配层、版本锁、测试和文档，在修复 PR 中列明处理理由。复查完整范围，测试通过且人工审核后合并。关闭对应报告草稿。
3. 如果测试、PR 或发布失败，在运行摘要和失败步骤查看详情。上游代码问题记录最小复现交给维护者，不向两个上游写入。不要提交账号或原始请求日志。
4. 回滚先暂停同步，停止容器，保留当前卷备份。使用上一个已验证的 `sha-<完整提交号>` 镜像或离线包及其兼容的卷快照。代码回滚以 PR 撤销整次升级，版本锁和覆盖一同回退。保留被拒绝 PR，避免同一目标再次自动合入。

## LLBot 稳定版检查

[LLBot 稳定版检查](../../.github/workflows/llbot-release.yml) 每天查询 LuckyLilliaBot 的最新正式 Release，排除草稿和预发布版本，下载 `LuckyLillia.zip` 并校验 SHA-256。只接受比当前锁更新的版本。同一版本的摘要发生变化时停止并报错。

1. 只读作业用候选 `llbot.lock` 运行仓库测试、Compose 校验、Docker 构建和容器烟测，并记录对应的 Git 文件树。
2. 预检通过后，发布作业从同一份 main 重新生成锁文件，核对上游版本、摘要和文件树。仅当变更只有 `llbot.lock` 时才推送候选分支。默认只合并本次新建的机器人 PR。合并前复核来源、目标、提交、文件数和 GitHub 合并状态，按已验证的头提交执行 squash。遇到分支变动、平台保护或审核要求时停止，保留 PR 供排查。已有 PR 不会重复创建或自动重开。
3. 合并后显式启动 [Docker 工作流](../../.github/workflows/docker.yml)，发布 `llbot-v<版本号>` 等镜像标签。如果合并成功但发布未启动，可在 Actions 中选择 Docker，对 main 手动运行一次。

GitHub 要求人工批准由 `GITHUB_TOKEN` 创建的 PR 所触发的工作流。为避免重复运行同一套测试，只有通过预检、文件树一致且仅修改 `llbot.lock` 的自动更新会在候选提交中写入 `[skip ci]`。PR 和主分支的 squash 提交均链接到预检记录。主分支提交不含该标记，Docker 发布仍会重新测试。草稿、人工提交和 NTQQ 插件的检查规则保持不变。若分支保护要求单独的 PR 检查，自动合并会停止。此时可在候选分支追加不含该标记的提交，待检查通过后人工审核合并。

将仓库变量 `LLBOT_AUTO_MERGE` 设为 `false` 可改回草稿 PR。这个开关独立于 NTQQ 的 `UPSTREAM_AUTO_MERGE`。LLBot 作业不修改插件、`upstream.lock` 或上游仓库。

## 异常邮件

NTQQ 检查的冲突、人工审核分类、兼容性失败和候选 PR 创建失败会进入通知作业。Docker 发布失败和 LLBot 候选工作流失败也会尝试通知。配置 `ALERT_SMTP_HOST`、`ALERT_SMTP_USERNAME`、`ALERT_SMTP_PASSWORD`、`ALERT_MAIL_FROM` 和 `ALERT_MAIL_TO` 后发送邮件。发件人及收件人只填邮箱地址，多个收件人可用逗号或分号分隔。SMTP 用户名和密码不能含空白、引号、井号、反斜杠或控制字符。可选 `ALERT_SMTP_PORT`（默认 465）和 `ALERT_SMTP_SECURE`（默认 true）。将 secure 设为 false 时使用 SMTP 587 并强制 STARTTLS，仍要求 TLS。通知缓存尽量抑制重复邮件，但缓存可能被 GitHub 清理，不能保证严格去重。未配置 Secrets 时跳过发送并在运行摘要说明。
