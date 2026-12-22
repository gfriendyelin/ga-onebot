# QSign 版本配置格式（B5.6）

本文面向上游同步与维护人员，说明版本 JSON 的正式契约、规范化方式、身份与存储边界。权威实现是 [profile-document.js](../../plugin/src/qqProtocol/direct-lib/qsign/profile-document.js)、[profile-identity.js](../../plugin/src/qqProtocol/direct-lib/qsign/profile-identity.js)、[profile-node.js](../../plugin/src/qqProtocol/direct-lib/qsign/profile-node.js) 和 [profile-adapters.js](../../plugin/src/qqProtocol/direct-lib/qsign/profile-adapters.js)。插件、Docker 初始化与只读检查共用同一份源码，不各自复制规则。

## 能配置什么，不能配置什么

可以配置 QQ 三段版本号、构建号、`appId`、`subAppId`、`appClientVersion`、QUA，以及选择已实现的适配器版本。

以下仍由适配器提供，JSON 无权修改：封包布局、握手顺序、协议能力、QSign HTTP 路径与格式、帧格式、保留字段、算法与公钥、认证与完整性检查、超时、队列上限和重试限制。JSON 不接受脚本、模块路径、动态模板、二进制字段或远程地址。

`appClientVersion` 与 `build` 是两个独立字段，不能按数字相近推算。`wtLoginFrameVer` 是帧参数，即使默认值与 `appClientVersion` 相等也不联动。

**导入新版本 JSON 不会让固定 55173 的签名服务自动支持新的 QQ 运行时。** 目标运行时必须已由所用 QSign 发行版支持；需要改变上述协议行为时，应新增适配器实现或适配器版本。

## 文档结构

```json
{
  "schemaVersion": 1,
  "id": "linux-3.2.36-55173",
  "adapter": "qsign-linux",
  "adapterVersion": 1,
  "qq": {
    "version": "3.2.36",
    "build": 55173,
    "appId": 1600001615,
    "subAppId": 537404842,
    "appClientVersion": 13172,
    "qua": "V1_LNX_NQ_3.2.36_55173_GW_B"
  }
}
```

| 字段 | 规则 |
| --- | --- |
| 根对象 | 普通 JSON 对象，只允许上述五个字段，全部必填 |
| `schemaVersion` | 整数，当前仅接受 `1` |
| `id` | `^[a-z][a-z0-9.-]{0,63}$`。为容纳内置 id `linux-3.2.36-55173` 允许点号；id 只作选择标识和展示，不参与路径拼接 |
| `adapter` | 当前仅接受 `qsign-linux` |
| `adapterVersion` | 整数，当前仅接受 `1` |
| `qq` | 普通对象，严格包含六个字段 |
| `qq.version` | 三段非负十进制整数，无前导零、空白、构建后缀或预发布标签，最长 32 字符 |
| `qq.build` | 1 至 4294967295 的整数 |
| `qq.appId` / `qq.subAppId` / `qq.appClientVersion` | 1 至 4294967295 的整数，拒绝字符串、浮点与自动转换 |
| `qq.qua` | 1 至 256 字节可见 ASCII；适配器 v1 要求等于 `V1_LNX_NQ_<version>_<build>_GW_B` |
| 整份文件 | UTF-8、标准 JSON、最多 65536 字节；拒绝注释、尾逗号、多个文档、数组、`null` 和任意层级的 `__proto__` / `prototype` / `constructor` |

不允许出现“verified”“兼容组”“忽略版本检查”“关闭签名验证”等字段。API Key、QSign 地址、超时、自动恢复开关、账号凭据和 GUID 都不属于本文件。

内置 id 保留：导入文件使用内置 id 时，协议内容必须与内置默认配置完全一致，否则返回 `PROFILE_ID_CONFLICT`。其他 id 可以描述自定义配置，但相同 id 的不同内容仍由内容指纹区分。

## runtime 与指纹

`runtime` 统一派生为 `linux-<version>-<build>`，不接受另一个独立变化的来源。保存配置可保留 `sign.qsign.runtime` 供兼容和展示，但它必须与解析结果一致；两者不一致时拒绝。

协议配置指纹对下面数组执行单行紧凑 `JSON.stringify`，按 UTF-8 计算 SHA-256，输出 64 位小写十六进制：

```text
["ga-onebot/qsign-profile",1,adapter,adapterVersion,runtime,qq.version,qq.build,qq.appId,qq.subAppId,qq.appClientVersion,qq.qua]
```

默认预设的指纹固定向量：

```text
8ca30689359b142e34dafb3cbaa191db0c0bfdef73b497301a296c35cd1ec421
```

`id`、来源路径、JSON 字段书写顺序和排版不参与指纹。API Key、QSign 地址、超时和自动恢复开关也不放入协议指纹，但它们仍参加现有完整签名配置比较和设备身份判断。

## 三种身份

| 身份 | 用途 |
| --- | --- |
| 协议配置指纹 | 会话隔离、协议缓存、配置预览、恢复事务的版本绑定 |
| 完整签名选择的进程指纹 | 保留现有随机盐 HMAC 比较，发现地址、密钥或内容变化并要求重启 |
| 物理设备键 | `SHA256(normalizedOrigin + NUL + machineGuidHex)`，控制同一签名端点与设备的独占 |

物理设备键**不包含** profile 指纹、QQ 版本或会话命名空间。不同版本在同一设备上共用同一把锁，不能通过版本目录逃过互斥。

## 会话命名空间

只有协议指纹精确等于默认向量时，才映射到 B5.5 的旧命名空间 `qsign-linux-55173`，继续使用原文件名和 `luckylillia-qsign-session-v1` 关联数据，保证已有有效加密凭据可读取。

其他指纹使用 `qsign-p1-<64位指纹>` 命名空间：

```text
qq-session-<uin>-qsign-p1-<64位指纹>.json
```

文件保存并校验 `sessionProfile`、完整 `profileFingerprint`、`runtime`、`uin`、`uid`、`guid`、`savedAt`。动态命名空间使用 `luckylillia-qsign-session-v2` 关联数据，按 NUL 分隔：

```text
luckylillia-qsign-session-v2
sessionNamespace
profileFingerprint
runtime
uin
guid
uid
```

文件名、元数据、当前 profile 和加密关联数据必须一致；Native 读取路径拒绝 QSign 文件，QSign 读取路径拒绝 Native 文件和其他版本文件。

## 生效快照与迁移

一次进程启动只创建一份生效快照。Docker 初始化把已解析文档按值写入受管插件配置；插件启动时重新严格校验并构造只读快照。所有客户端、能力、请求参数、会话和恢复模块使用这一份快照。修改设置或外部文件后显示待重启，已有连接继续使用旧快照。

设置保存或环境变量改变不会在线改写当前客户端、会话路径或恢复事务。`QSIGN_PROFILE` 与 `QSIGN_PROFILE_FILE` 互斥，空字符串视为未设置；两者优先级高于已保存 profile。环境管理状态由受管启动过程写入 `instances/default/.ga-managed-profile.json`，不从上传 JSON 中读取。

每次真正应用 profile 前，把完整文档按值保存到 `qsign-state/profiles/<完整指纹>.json`。同名文件必须内容一致，冲突不覆盖。预览和只读检查不创建该文件。

B5.5 的归属记录（schema 1）与恢复事务在持有真实实例锁后迁移到 schema 2：保留上次账号、`resumeAllowed=false`、事务 id、阶段、次数和时间。迁移使用 `.profile-migration.json` 记录、原文件摘要与 `archive/profile-migration/<id>/` 备份，按摘要判断进度；发现未知文件变化时暂停。迁移完成前禁止发出会改变远端状态的请求。旧 `closing` 阶段仍按既有规则转为 `uncertain`，不会获得一次无条件重发。

同一物理设备上存在旧 profile 的活动标记或未结束事务时，目标 profile 的登录和自动恢复被阻止，提示旧 runtime、新 runtime、恢复阶段和需要先回到旧配置完成收尾。该错误不会自动调用远端 close、删除本地标记、重置 attempt 或覆盖旧绑定。

## 适配器边界

`qsign-linux` v1 只声明 Linux Direct 扫码能力，平台固定为 `linux`，登录方式固定为 `qr`。其他平台或密码登录不会因为导入 JSON 而显示为已支持。能力变化需要新增适配器版本，并让指纹规范化版本产生新的身份。

## 验证记录

内置预设具有 B5.5 的真实登录与恢复实测基础。合成的自定义配置只证明配置机制、隔离与迁移，不证明任何新增 QQ 运行时已支持或可在线登录。当前 QSign 健康与管理接口没有可证明远端 QQ 版本的字段，界面和工具统一显示“远端版本未报告”。
