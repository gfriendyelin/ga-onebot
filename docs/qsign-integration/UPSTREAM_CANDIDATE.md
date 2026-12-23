# NTQQ 上游检查

结果：review

[查看完整差异](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/compare/a6dba059c5ccadd49d435ff68a02ada3c63c135e...5a8d59f60b7d4023f46fa1150cc2eacb645f6160)

基线 a6dba059c5ccadd49d435ff68a02ada3c63c135e

目标 5a8d59f60b7d4023f46fa1150cc2eacb645f6160

本次涉及 20 个路径。禁止自动合并。

整批检查，包含中间提交。函数和调用名取自差异行及上下文，仅作为审查线索。

| 路径 | 判断 | 符号或调用 |
| --- | --- | --- |
| `native/production/manifest.json` | 协议、配置、Native 或依赖 | — |
| `native/production/win-x64/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/win-x64/build.json` | 协议、配置、Native 或依赖 | — |
| `package-lock.json` | 协议、配置、Native 或依赖 | — |
| `package.json` | 协议、配置、Native 或依赖 | — |
| `src/onebot/service.ts` | 未列入普通范围 | OneBotActions |
| `src/store.ts` | 覆盖文件三方合并，已合入候选 | Store |
| `src/universal/event/friend.ts` | 覆盖文件三方合并 | parseFriendRequest, parseFriendAdded, id, data.uin.toString, bot.event, parseFriendRemoved, parseFriendNudge, peerId |
| `src/universal/event/notice.ts` | 新增覆盖文件已包含，内容一致，需人工审核 | groupContext, id, groupCode.toString, parseGroupNudge, senderId, data.senderUin.toString, bot.event, parseGroupDisband |
| `src/universal/index.ts` | 覆盖文件三方合并，已合入候选 | inject, apply, ctx.on, forward, parseGroupNudge, parseGroupDisband, parseGroupAdminChanged, parseGroupMute |
| `src/universal/types.ts` | 覆盖文件三方合并 | SatoriEvent, NormalizeHost |
| `src/universal/utils.ts` | 覆盖文件三方合并 | decodeGuildChannelId, decodeElement, ForwardExpandState, MAX_FORWARD_DEPTH, MAX_FORWARD_MESSAGES, MAX_FORWARD_ARCHIVES, elements, node |
| `src/version.ts` | 未列入普通范围 | version |
| `test/bootstrap/loginResources.test.ts` | 未列入普通范围 | beforeEach, async, ctx.plugin, protocol |
| `test/bootstrap/storeDatabase.test.ts` | 未列入普通范围 | describe, fibers.push, ctx.plugin, Protocol, mount, async, f |
| `test/lifecycle.test.ts` | 未列入普通范围 | createContext, ctx, app.ctx.extend, describe, ctx.plugin, entry |
| `test/unit/harness.test.ts` | 未列入普通范围 | beforeEach, async, toolsKey, dispose, describe, ctx.registry.delete, Promise.all, ctx.registry.get |
| `test/unit/storage.test.ts` | 未列入普通范围 | describe, primary, ctx.plugin, installFFmpegBridge, secondary |
| `test/universal/decodeForwardAndEvents.test.ts` | 新增覆盖文件已包含，内容一致，需人工审核 | RawMessage, SAMPLE_FORWARD_XML, makeRaw, makeHost, event, describe, it, async |
| `test/universal/ntqq.test.ts` | 未列入普通范围 | beforeEach, async, ctx.plugin, describe |
