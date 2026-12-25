# NTQQ 上游检查

结果：review

[查看完整差异](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/compare/5a8d59f60b7d4023f46fa1150cc2eacb645f6160...5fc5e0c35e87ecb3e12a52afe9e410ea540bebde)

基线 5a8d59f60b7d4023f46fa1150cc2eacb645f6160

目标 5fc5e0c35e87ecb3e12a52afe9e410ea540bebde

本次涉及 42 个路径。禁止自动合并。

人工解决记录：`src/qqProtocol/direct-lib/sign.ts` 的三方冲突已在 ga-onebot 覆盖层手工处理。保留本地签名运行时初始化入口，并接入上游 relay 状态跟踪、初始化后的 token/UIN 状态记录和相同 authToken 更新跳过逻辑。`src/qqProtocol/direct-lib/client.ts` 与 `src/qqProtocol/direct.ts` 的非重叠恢复会话 UIN 同步及重复 token 初始化修复已合入。基线已推进至目标提交。此报告只记录审核范围，其他 Native、依赖、协议和测试变更仍须按完整差异人工审核。

整批检查，包含中间提交。函数和调用名取自差异行及上下文，仅作为审查线索。

| 路径 | 判断 | 符号或调用 |
| --- | --- | --- |
| `CHANGELOG.md` | 增删或改名 | — |
| `native/production/android-arm64/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/android-arm64/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/darwin-arm64/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/darwin-arm64/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/darwin-arm64/libpmhq.dylib` | 协议、配置、Native 或依赖 | — |
| `native/production/darwin-x64/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/darwin-x64/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/darwin-x64/libpmhq.dylib` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-arm64-glibc/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-arm64-glibc/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-arm64-glibc/libpmhq.so` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-arm64-musl/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-arm64-musl/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-arm64-musl/liblucky_vmp_138bcfc0493c4459b756ff1100d5e552.so` | 增删或改名 | — |
| `native/production/linux-arm64-musl/liblucky_vmp_2732a6c016de44a4a3f3a437e36ee081.so` | 增删或改名 | — |
| `native/production/linux-arm64-musl/liblucky_vmp_a206508d90824e478d49bed46588ac46.so` | 增删或改名 | — |
| `native/production/linux-arm64-musl/liblucky_vmp_f34fa97b60a640ba82dea0aea7a8b2ac.so` | 增删或改名 | — |
| `native/production/linux-arm64-musl/libpmhq.so` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-x64-glibc/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-x64-glibc/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-x64-glibc/libpmhq.so` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-x64-musl/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-x64-musl/build.json` | 协议、配置、Native 或依赖 | — |
| `native/production/linux-x64-musl/liblucky_vmp_2754559607f745b3a88f19c1f5b7dd44.so` | 增删或改名 | — |
| `native/production/linux-x64-musl/liblucky_vmp_3db4d3fabf0641009a199808584212d6.so` | 增删或改名 | — |
| `native/production/linux-x64-musl/liblucky_vmp_57f948b1fd64435daa3ad478870d9292.so` | 增删或改名 | — |
| `native/production/linux-x64-musl/liblucky_vmp_a3a86c0fa72f43b7badbbc44783beef8.so` | 增删或改名 | — |
| `native/production/linux-x64-musl/libpmhq.so` | 协议、配置、Native 或依赖 | — |
| `native/production/manifest.json` | 协议、配置、Native 或依赖 | — |
| `native/production/win-x64/LuckyLillia.NTQQ.node` | 协议、配置、Native 或依赖 | — |
| `native/production/win-x64/build.json` | 协议、配置、Native 或依赖 | — |
| `package-lock.json` | 协议、配置、Native 或依赖 | — |
| `package.json` | 协议、配置、Native 或依赖 | — |
| `scripts/release.mjs` | 未列入普通范围 | inspectTarball, assert.ok, includes |
| `src/native/relay.ts` | 协议、配置、Native 或依赖 | RelayBinding, nativeRelay, nativeRelayState, bindings.get |
| `src/qqProtocol/direct-lib/client.ts` | 覆盖文件三方合并 | DirectProtocolClient, this.syncNativeUin, UIN, syncSessionUin, num, Number, Number.isFinite, syncNativeUin |
| `src/qqProtocol/direct-lib/sign.ts` | 覆盖文件三方合并，已人工解决，需人工审核 | setupSign, updateAuthToken, nativeWasInitialized, native.setAuthToken, state, nativeRelayState |
| `src/qqProtocol/direct.ts` | 覆盖文件三方合并 | DirectQQProtocol, currentToken, this.doInitDirectClient, this.directClient.syncSessionUin, this.logger.warn |
| `src/version.ts` | 未列入普通范围 | version |
| `test/unit/nativeTimingLogs.test.ts` | 未列入普通范围 | describe, it, async, init, vi.fn, setAuthToken, vi.resetModules, vi.doMock |
| `test/unit/qqProtocol/directSession.test.ts` | 未列入普通范围 | describe, it, async, vi.mocked, mockReturnValue, savedSession, createSession, registration |
