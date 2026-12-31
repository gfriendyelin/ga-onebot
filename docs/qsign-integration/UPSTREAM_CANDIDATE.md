# NTQQ 上游检查

结果：conflict

[查看完整差异](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/compare/2d590bb4dd1e712d68026164ccf522115870e1c4...11dc236b3e1bea93c1565abe947d15b1e358f03c)

基线 2d590bb4dd1e712d68026164ccf522115870e1c4

目标 11dc236b3e1bea93c1565abe947d15b1e358f03c

本次涉及 71 个路径。禁止自动合并。

**暂停。仅保留报告，基线和覆盖文件均未改动。请勿直接合并此分支。**

整批检查，包含中间提交。函数和调用名取自差异行及上下文，仅作为审查线索。

| 路径 | 判断 | 符号或调用 |
| --- | --- | --- |
| `CHANGELOG.md` | 未列入普通范围 | — |
| `package-lock.json` | 协议、配置、Native 或依赖 | — |
| `package.json` | 协议、配置、Native 或依赖 | — |
| `src/helpers.ts` | 未列入普通范围 | — |
| `src/ntqqapi/api/group.ts` | 未列入普通范围 | NTGroupApi, ctx.on, selfUid, applyGroupOwner, cachedInList, this.groupsCache.find, cachedSingle, this.groupCache.get |
| `src/ntqqapi/api/msg.ts` | 未列入普通范围 | ParsedMusicShare, ParsedLinkShare, ParsedMiniAppShare, NTMsgApi, Promise.resolve, cards, signCard, hasCardToken |
| `src/ntqqapi/api/user.ts` | 未列入普通范围 | NTUserApi, selfUin, selfUid, this.getUserByUin, user, this.ctx.logger.warn, getSelfNick, this.getUserByUid |
| `src/ntqqapi/core.ts` | 未列入普通范围 | Core, OfflineSync, this.offlineSync.touchOnlineWatermark, this.offlineSync.dispose, getPendingOfflineMessages, this.offlineSync.getPendingOfflineMessages, registerDispatcher, earlyPushes |
| `src/ntqqapi/dispatcher.ts` | 未列入普通范围 | GroupCallAction, GroupCallMediaType, enum, GROUP_VOICE_APP_ID, GROUP_VIDEO_APP_ID, MAX_TRACKED_CALL_GROUPS, registerDispatcher, GroupCallState |
| `src/ntqqapi/offlineSync.ts` | 增删或改名 | logger, getLogger, CHAT_MSG_TYPES, Set, GROUP_BACKFILL_PAGE_SIZE, SEEN_KEYS_LIMIT, CURSOR_PERSIST_THROTTLE_MS, OfflineSyncOptions |
| `src/ntqqapi/proto/msg.ts` | 未列入普通范围 | ProtoField, InfoSyncPushGroupNotification, ProtoMessage.of, InfoSyncPushC2cSession |
| `src/ntqqapi/proto/notify.ts` | 未列入普通范围 | ProtoField, GroupMemberDecreaseOperator, ProtoMessage.of, GroupOwnerChange, GroupAppUnread, GroupVideoRoomExt, GroupCallInvite, GroupCallMemberUpdate |
| `src/ntqqapi/proto/oidb.ts` | 未列入普通范围 | ProtoField, ShareMusic0xb77Req, ProtoMessage.of, ShareMusic0xb77Resp, MiniAppAdaptShareReq, MiniAppAdaptShareResp |
| `src/ntqqapi/types/event.ts` | 未列入普通范围 | MessageCreatedEvent, OfflineMessageCreatedEvent, GroupAdminChangedEvent, GroupOwnerChangedEvent, GroupCallMediaType, GroupCallAction, GroupCallEvent |
| `src/onebot/action/group/SetGroupAddRequest.ts` | 未列入普通范围 | Payload, SetGroupAddRequest, Schema.string, Schema.union, Schema.transform, default |
| `src/onebot/transform/message/outgoing.ts` | 未列入普通范围 | transformOutgoingSegments, Error, card, requestMusicCard, buildMusicCard, musicCardSignUrl, unsigned, ctx.ntMsgApi.signCard |
| `src/qqProtocol/base.ts` | 协议、配置、Native 或依赖 | QQProtocolBase, emitRawPacket, this.earlyInfoSyncPushes.push, Buffer.from, this.earlyInfoSyncPushes.shift, this.ctx.parallel, claimEarlyInfoSyncPushes, this.earlyInfoSyncPushes.splice |
| `src/qqProtocol/direct-lib/appInfo.ts` | 覆盖文件三方合并 | AppInfo, getDeviceNameForGuid, effective, loadMachineGuidSync, trim, effective.toString, slice, DeviceInfo |
| `src/qqProtocol/direct-lib/client.ts` | **冲突** 覆盖文件三方合并 | DirectClientConfig, DirectProtocolClient, loadMachineGuidSync, Buffer.from, resolveInitialGuidSync, String, syncProfile, resolvedGuid |
| `src/qqProtocol/direct-lib/cmd.ts` | 协议、配置、Native 或依赖 | Cmd |
| `src/qqProtocol/direct-lib/cmdWhitelist.ts` | 协议、配置、Native 或依赖 | WHITELIST, Set |
| `src/qqProtocol/direct-lib/index.ts` | 协议、配置、Native 或依赖 | — |
| `src/qqProtocol/direct-lib/login.ts` | **冲突** 覆盖文件三方合并 | fetchQrCode, tlv.addTlv, buildTlvD1, client.getGuid, loginWithQrResult, innerTlv.addTlv, Buffer.from, getDeviceNameForGuid |
| `src/qqProtocol/direct-lib/machineGuid.ts` | 协议、配置、Native 或依赖 | machine_guid.bin, ctx.storage.dir, GUID, defaultFile, path.join, getHostDataDir, accountDevicesDir, instanceDevicesDir |
| `src/qqProtocol/direct-lib/macosDevice.ts` | 协议、配置、Native 或依赖 | identity, logger, getLogger, DEFAULT_FILE, path.resolve, MacosDeviceFile, MacosDevice, cache |
| `src/qqProtocol/direct-lib/mobile/device.ts` | 协议、配置、Native 或依赖 | defaultDeviceName, deviceFilePath, join, getHostDataDir, legacyDeviceFilePath, getCachedMobileDevice, exact, cache.get |
| `src/qqProtocol/direct-lib/mobile/ntlogin.ts` | 协议、配置、Native 或依赖 | iOS, HarmonyOS, fetchCaptchaRelayResult, contentType, contentType.toLowerCase, includes, cancel |
| `src/qqProtocol/direct-lib/mobile/whitelists.ts` | 协议、配置、Native 或依赖 | cmd_whitelist.rs, whitelist.rs, IOS_SIGN_CMDS, Set, SHORT_SIGN_CMDS, LONG_SIGN_CMDS, sub_100B6A83C, HARMONY_SIGN_CMDS |
| `src/qqProtocol/direct-lib/online.ts` | **冲突** 覆盖文件三方合并 | buildRegisterDeviceInfo, devName, getDeviceNameForGuid, buildC2cMsgCookie, buildSsoInfoSync, groupTime, BigInt, Math.floor |
| `src/qqProtocol/direct-lib/profiles/harmony.ts` | 协议、配置、Native 或依赖 | makeHarmonyProfile, x2007EDC3, x2007EDCE, x2008271B, x20082726 |
| `src/qqProtocol/direct-lib/profiles/ios.ts` | 协议、配置、Native 或依赖 | QQ, makeIosProfile, x200786BB, x200786C6, x20084217, x20084222 |
| `src/qqProtocol/direct-lib/profiles/types.ts` | **冲突** 覆盖文件三方合并 | ProtocolLoginMethod |
| `src/qqProtocol/direct-lib/sign.ts` | 覆盖文件三方合并 | requestSign, device32FromGuid, loadMachineGuidSync, toString, acquireSignToken, acquireMacosA2Token, acquireMacosSignToken, signLinuxXwidBurst |
| `src/qqProtocol/direct-lib/ssoReserved.ts` | 覆盖文件三方合并 | isMobileNtKernelCmd, reserve, buildIosReservedField, qimei36, bit5, bit1, buildHarmonyReservedField, parts.push |
| `src/qqProtocol/direct-lib/syncCursor.ts` | 增删或改名 | SyncCursor, getSyncCursorFilePathForUin, join, getHostDataDir, loadSyncCursor, test, filePath, existsSync |
| `src/qqProtocol/direct-lib/watch/qimei.ts` | 协议、配置、Native 或依赖 | makeFreshBlobClockNs, deviceFilePath, join, getHostDataDir, legacyDeviceFilePath, getCachedWatchDevice, exact, deviceCache.get |
| `src/qqProtocol/direct.ts` | **冲突** 覆盖文件三方合并 | DirectQQProtocol, protocol, getProtocol, existingSession, loadSession, targetGuid, Buffer.from, loadAccountGuidSync |
| `src/qqProtocol/mixins/group.ts` | 协议、配置、Native 或依赖 | GroupMixin, new, handleGroupRequest, GroupMixinMethods |
| `src/qqProtocol/mixins/message.ts` | 协议、配置、Native 或依赖 | MessageMixin, new, shareMusic0xb77, msgSeq, BigInt, randomBytes, readUInt32BE, msgStyle |
| `src/qqProtocol/mixins/user.ts` | 协议、配置、Native 或依赖 | UserMixin, new, Error, fetchUserInfoByUin, fetchUserInfoByUid |
| `src/qqProtocol/nativeQQ.ts` | 协议、配置、Native 或依赖 | NativeQQProtocol, this.ctx.parallel, this.logger.error, this.emitRawPacket |
| `src/store.ts` | 覆盖文件三方合并 | StoredSyncCursor, PeerSyncState, Store, Promise.resolve, Map, this.initDatabase, this.ctx.logger.error, waitReady |
| `src/support/globalVars.ts` | 未列入普通范围 | path.join, dir, ctx.storage.dir, getHostDataDir, getInstanceDataDir, initPluginStorage, storage.dir |
| `src/support/utils/linkCard.ts` | 增删或改名 | LinkCardData, LinkShareAppInfo, ParsedLinkShare, LINK_SHARE_CLIENT, name, icon, LINK_SHARE_APPS, matchesDomain |
| `src/support/utils/miniAppCard.ts` | 增删或改名 | MiniAppCardData, ParsedMiniAppShare, MINI_APP_PRESETS, Ark, buildMiniAppCard, appId, String, trim |
| `src/support/utils/musicCard.ts` | 未列入普通范围 | Song, PLATFORMS, MusicPlatformInfo, MUSIC_PLATFORMS, ParsedMusicShare, parseUnsignedMusicCard, hasCardToken, JSON.parse |
| `src/universal/bot.ts` | 未列入普通范围 | NTQQBot |
| `src/universal/event/notice.ts` | 覆盖文件三方合并 | parseGroupAdminChanged, parseGroupOwnerChanged, groupContext, newOwnerId, data.newOwnerUin.toString, oldOwnerId, data.oldOwnerUin.toString, bot.event |
| `src/universal/index.ts` | 覆盖文件三方合并 | apply, ctx.on, forward, parseGroupOwnerChanged, parseGroupCall |
| `src/universal/message.ts` | 业务文件涉及权限、调用或依赖 | MessageEncoder, this.flush, unsigned, buildLinkCard, String, getPeer, this.ctx.ntMsgApi.signCard, this.ctx.logger.warn |
| `src/version.ts` | 未列入普通范围 | version |
| `test/unit/cardSelfSign.test.ts` | 增删或改名 | RawMessage, makeSignedMusicArk, JSON.stringify, createTestMsgApi, ctx, Context, ctx.provide, vi.fn |
| `test/unit/groupRequestBlacklist.test.ts` | 增删或改名 | describe, blacklist, it, withBlacklist, Oidb.HandleGroupRequestReq.encode, decodedWith, Oidb.HandleGroupRequestReq.decode, expect |
| `test/unit/ntqqapi/groupOwnerAndCallDispatcher.test.ts` | 增删或改名 | makeHarness, emitted, ctx, vi.fn, emitted.push, async, num, Number |
| `test/unit/ntqqapi/offlineSync.test.ts` | 增删或改名 | Fiber, INFO_SYNC_PUSH_CMD, MSG_PUSH_CMD, fibers, afterEach, async, fiber, fibers.splice |
| `test/unit/ntqqapi/selfNickAndGroupDecrease.test.ts` | 增删或改名 | makeUserApi, selfInfo, logger, vi.fn, qqProtocol, api, Object.create, makeUserResp |
| `test/unit/qqProtocol/captchaRelay.test.ts` | 未列入普通范围 | vi.mock, vi.fn, Buffer.alloc, describe, htmlPending, Response, html, fetchMock.mockResolvedValueOnce |
| `test/unit/qqProtocol/cmdNotPermitted.test.ts` | 未列入普通范围 | vi.mock, Buffer.alloc |
| `test/unit/qqProtocol/deviceGuidIsolation.test.ts` | 增删或改名 | dirs, vi.hoisted, nativeMock, vi.fn, async, slice, Buffer.from, toString |
| `test/unit/qqProtocol/directPackets.test.ts` | 未列入普通范围 | vi.mock, Buffer.alloc |
| `test/unit/qqProtocol/directResilience.test.ts` | 未列入普通范围 | vi.mock, Buffer.alloc |
| `test/unit/qqProtocol/directSession.test.ts` | 未列入普通范围 | vi.mock, vi.fn, Buffer.alloc, async, describe, it, order, vi.spyOn |
| `test/unit/qqProtocol/macosEskLifecycle.test.ts` | 未列入普通范围 | vi.mock, Buffer.alloc |
| `test/unit/qqProtocol/mobileClientLifecycle.test.ts` | 未列入普通范围 | vi.mock, Buffer.alloc, async, profile.name.startsWith |
| `test/unit/qqProtocol/mobileCryptoO3NtLogin.test.ts` | 未列入普通范围 | describe, legacyFile, join, fs.writeFile, JSON.stringify, guid.toString, _resetMobileDeviceCacheForTest, nativeMock.getHarmonyQimei.mockClear |
| `test/unit/qqProtocol/mobileProfiles.test.ts` | 未列入普通范围 | describe, expect, toBe, cmdNeedsSign, sec, Buffer.alloc, Buffer.from, harO3Signed |
| `test/unit/qqProtocol/protocolStop.test.ts` | 未列入普通范围 | vi.mock, vi.fn, Buffer.alloc |
| `test/unit/qqProtocol/signTokenRouting.test.ts` | 未列入普通范围 | vi.mock |
| `test/unit/qqProtocol/supportedProtocols.test.ts` | 未列入普通范围 | describe, expect, matchQuaPattern, toBe, resolveSupportedProtocolsFromQuas, toEqual |
| `test/universal/decodeForwardAndEvents.test.ts` | 覆盖文件三方合并 | describe, parseGroupOwnerChanged, parseGroupCall, expect, toBe, toEqual, toMatchObject |
| `test/universal/ntqq.test.ts` | 未列入普通范围 | describe, expect, ctx.bots.get, toEqual, it, async, signedArk, JSON.stringify |
