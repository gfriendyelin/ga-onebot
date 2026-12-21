# NTQQ 上游检查

结果：conflict

[查看完整差异](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/compare/067d1655c642bddc8227212e516668dad2a16412...fb8a3bc397a72cb3cb277073c8af09f09504bd96)

基线 067d1655c642bddc8227212e516668dad2a16412

目标 fb8a3bc397a72cb3cb277073c8af09f09504bd96

本次涉及 46 个路径。禁止自动合并。

**暂停。仅保留报告，基线和覆盖文件均未改动。请勿直接合并此分支。**

整批检查，包含中间提交。函数和调用名取自差异行及上下文，仅作为审查线索。

| 路径 | 判断 | 符号或调用 |
| --- | --- | --- |
| `native/production/manifest.json` | 协议、配置、Native 或依赖 | — |
| `native/production/win-x64/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/win-x64/build.json` | 协议、配置、Native 或依赖 | — |
| `package-lock.json` | 协议、配置、Native 或依赖 | — |
| `package.json` | 协议、配置、Native 或依赖 | — |
| `src/account.ts` | 未列入普通范围 | NTQQNative, createNTQQNative |
| `src/harness.ts` | 增删或改名 | — |
| `src/harness/admin.ts` | 增删或改名 | Kit, GROUP_REQUEST, REQUEST_STATE, FRIEND_STATE, apply, groupRequests, async, Promise.all |
| `src/harness/basic.ts` | 增删或改名 | AgentSession, Kit, apply, register, Schema.object, Schema.natural, default, description |
| `src/harness/forward.ts` | 增删或改名 | Peer, RawMessage, SendMessageElement, AgentSession, Kit, ToolContext, MAX_NODES, MAX_IMAGES |
| `src/harness/index.ts` | 增删或改名 | HarnessTools, AI, messages, ctx.commands.isOwner, view, credentials, name, inject |
| `src/harness/messages.ts` | 增删或改名 | RawMessage, AgentSession, Kit, ToolContext, apply, peerOf, sender, chatPeer |
| `src/harness/qzone.ts` | 增删或改名 | Kit, FEED_CACHE, VISIBILITY, apply, feeds, remember, key, feeds.delete |
| `src/harness/self.ts` | 增删或改名 | Kit, STATUS_CODE, Object.fromEntries, Object.entries, map, GENDER_CODE, apply, mine |
| `src/harness/shared.ts` | 增删或改名 | MessageElement, RawMessage, what, ctx.commands.isOwner, tools, harness, AgentSession, ToolContext |
| `src/harness/social.ts` | 增删或改名 | Kit, STATUS, apply, register, Schema.object, currentGroup, as, execute |
| `src/index.ts` | **冲突** 覆盖文件三方合并 | apply, installed, own.plugin |
| `src/ntqqapi/api/webapi.ts` | 未列入普通范围 | NTWebApi, constructor, QzoneClient, getQzoneRecomFeeds, this.qzone.getRecomFeeds, getQzoneFriendFeeds, this.qzone.getFriendFeeds, getQzoneUserFeeds |
| `src/ntqqapi/helper/messageBuilding.ts` | 普通 | MessageBuilding |
| `src/ntqqapi/helper/qzone.ts` | 增删或改名 | QZONE_TIMEOUT_MS, QZONE_USER_AGENT, normalizeQzoneUin, Number.isSafeInteger, String, trimmed, raw.trim, test |
| `src/ntqqapi/helper/qzoneClient.ts` | 增删或改名 | QzoneHost, genBkn, getCookies, cookieToString, Object.entries, map, join, requireSelfInfo |
| `src/ntqqapi/proto/index.ts` | 未列入普通范围 | — |
| `src/ntqqapi/proto/qzone.ts` | 增删或改名 | QZONE_V4_CMDS, QZONE_V4_GET_PUBLIC_RECOM_CMD, QZONE_V4_GET_FEED_DETAIL_CMD, QZONE_QUA, QZONE_DEVICE_INFO, PUBLIC_RECOM_REFER, QZONE_FEED_REFER, nextSeq |
| `src/ntqqapi/proto/qzoneExt.ts` | 增删或改名 | encodeSetQzoneRightListMixReq, body, writeVarintField, uin, test, BigInt, encodeQzoneV4Envelope, Uint8Array.from |
| `src/ntqqapi/types/index.ts` | 未列入普通范围 | — |
| `src/ntqqapi/types/qzone.ts` | 增删或改名 | QzoneMediaItem, QzoneReplyItem, QzoneCommentItem, QzoneLikeUser, QzoneFeedOrigin, QzoneFeedItem, QzoneFeedTarget, QzoneMoodVisibility |
| `src/onebot/service.ts` | 未列入普通范围 | OneBotActions |
| `src/qqProtocol/direct-lib/cmd.ts` | 协议、配置、Native 或依赖 | Cmd |
| `src/store.ts` | 未列入普通范围 | Store |
| `src/support/logger.ts` | 未列入普通范围 | Buffer.isBuffer, value.toString, String, cordis, legacyFormatters |
| `src/universal/event/friend.ts` | 未列入普通范围 | parseFriendRequest, parseFriendAdded, id, data.uin.toString, bot.event, parseFriendRemoved, parseFriendNudge, peerId |
| `src/universal/event/notice.ts` | 增删或改名 | groupContext, id, groupCode.toString, parseGroupNudge, senderId, data.senderUin.toString, bot.event, parseGroupDisband |
| `src/universal/index.ts` | 未列入普通范围 | inject, apply, ctx.on, forward, parseGroupNudge, parseGroupDisband, parseGroupAdminChanged, parseGroupMute |
| `src/universal/message.ts` | 普通 | MessageEncoder |
| `src/universal/types.ts` | 未列入普通范围 | SatoriEvent, NormalizeHost |
| `src/universal/utils.ts` | 业务文件涉及权限、调用或依赖 | decodeGuildChannelId, decodeElement, ForwardExpandState, MAX_FORWARD_DEPTH, MAX_FORWARD_MESSAGES, MAX_FORWARD_ARCHIVES, elements, node |
| `src/version.ts` | 未列入普通范围 | version |
| `test/bootstrap/loginResources.test.ts` | 未列入普通范围 | beforeEach, async, ctx.plugin, protocol |
| `test/bootstrap/storeDatabase.test.ts` | 未列入普通范围 | describe, fibers.push, ctx.plugin, Protocol, mount, async, f |
| `test/lifecycle.test.ts` | 未列入普通范围 | createContext, ctx, app.ctx.extend, describe, ctx.plugin, entry |
| `test/types/nativeInternal.ts` | 未列入普通范围 | nativeConsumer, qzoneFeeds, account.web.getQzoneRecomFeeds, unionIdBase64, account.web.getQzoneFeedDetail, account.web.getQzoneFeedComments, account.web.getQzoneCommentReplies, account.web.likeQzoneFeed |
| `test/unit/harness.test.ts` | 增删或改名 | vi.mock, vi.fn, async, segments.map, stub, extends, constructor, super |
| `test/unit/ntqqapi/qzone.test.ts` | 增删或改名 | encodeVarint, BigInt, BigInt.asUintN, out, out.push, Number, pbVarint, pbBytes |
| `test/unit/storage.test.ts` | 未列入普通范围 | describe, primary, ctx.plugin, installFFmpegBridge, secondary |
| `test/universal/decodeForwardAndEvents.test.ts` | 增删或改名 | RawMessage, SAMPLE_FORWARD_XML, makeRaw, makeHost, event, describe, it, async |
| `test/universal/ntqq.test.ts` | 未列入普通范围 | beforeEach, async, ctx.plugin, describe, it, bot, ctx.bots.get, bot.sendMessage |
