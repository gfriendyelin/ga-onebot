import Schema from 'schemastery'
import type { NTProtocolConfig } from './support/types'
import { isNativeQQPlatformSupported } from './support/utils/environment'
import {
  DEFAULT_PROFILE_DOCUMENT,
  PROFILE_ID_PATTERN,
  PROFILE_VERSION_PATTERN,
} from './qqProtocol/direct-lib/qsign/profile-document'
import { normalizeSigningSelection } from './qqProtocol/direct-lib/signing/selection'
import { SigningError } from './qqProtocol/direct-lib/signing/types'

// 字段 Schema 之外还要执行完整的跨字段校验（QUA 与 version/build、内置 id、runtime 一致性等），
// 否则 LLBot 的通用保存入口会在严格解析之前把无效配置写入 plugins.json。
function signingRuleIssues(value: unknown): Array<{ message: string; path: string[] }> {
  try {
    normalizeSigningSelection(value as { mode?: string; protocol?: string; sign?: unknown })
    return []
  } catch (error) {
    if (error instanceof SigningError) {
      const field = error.details?.field
      const path = field === 'runtime'
        ? ['sign', 'qsign', 'runtime']
        : field && field !== 'profileFingerprint'
          ? ['sign', 'qsign', 'profile', ...field.split('.')]
          : field
            ? ['sign', 'qsign', 'profile']
            : ['sign']
      return [{ message: error.message, path }]
    }
    return [{ message: error instanceof Error ? error.message : 'Invalid signing configuration', path: ['sign'] }]
  }
}

// 与 profile-document.js 的权威校验一致；最终保存仍由后端重新严格解析。
const qsignProfileSchema = Schema.object({
  schemaVersion: Schema.const(1).required(),
  id: Schema.string().pattern(PROFILE_ID_PATTERN).required().description('版本配置标识'),
  adapter: Schema.const('qsign-linux').required().description('协议适配器'),
  adapterVersion: Schema.const(1).required().description('适配器版本'),
  qq: Schema.object({
    version: Schema.string().pattern(PROFILE_VERSION_PATTERN).required().description('QQ 三段版本号'),
    build: Schema.natural().min(1).max(4294967295).required().description('构建号'),
    appId: Schema.natural().min(1).max(4294967295).required().description('应用标识'),
    subAppId: Schema.natural().min(1).max(4294967295).required().description('子应用标识'),
    appClientVersion: Schema.natural().min(1).max(4294967295).required().description('客户端版本字段'),
    qua: Schema.string().required().description('QUA'),
  }).required(),
}).description('QQ 版本参数')

// An entry is saved without what equals these defaults, so changing one changes every entry that left it out:
// installs from before the change get the old value written in (migrateToInstances in main/config/migrate.ts)
export function createNTProtocolSchema(platform: NodeJS.Platform = process.platform): Schema<NTProtocolConfig> {
  const nativeQQSchema = Schema.object({
    qqPath: Schema.string().default('').description('QQ 可执行文件绝对路径（留空自动检测）'),
    hookMode: Schema.string().default('').hidden().description('NativeQQ 注入方式（留空：docker 里用 inline，其他用 NativeQQ 的默认）'),
  }).description('官方 QQ 客户端桥接')
  const schema = Schema.object({
    sign: Schema.union([
      Schema.object({ provider: Schema.const('native').required() }),
      Schema.object({
        provider: Schema.const('qsign').required(),
        qsign: Schema.object({
          baseUrl: Schema.string().pattern(/^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[^\s\x00-\x20\x7f@:/?#\\]+)(?::[0-9]{1,5})?\/?$/).default('http://127.0.0.1:18080').description('QSign服务根地址'),
          apiKey: Schema.string().pattern(/^[\x21-\x7e]{0,512}$/).role('secret').default('').description('QSign API Key'),
          runtime: Schema.string().pattern(/^linux-(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-[1-9][0-9]*$/).hidden().description('由版本配置派生，仅用于兼容和展示'),
          profile: qsignProfileSchema.default({ ...DEFAULT_PROFILE_DOCUMENT, qq: { ...DEFAULT_PROFILE_DOCUMENT.qq } }).description('QQ 版本参数（严格校验）'),
          requestTimeoutMs: Schema.number().min(1000).max(60000).step(1).default(10000).description('请求超时（毫秒）'),
          autoRecover: Schema.boolean().default(true).description('自动恢复已由本实例接管的设备，需要 Docker 数据卷进程锁'),
        }).required(),
      }),
    ]).default({ provider: 'native' }).description('签名后端（QSign仅限纯协议Linux，修改后需重启进程）'),
    mode: Schema.union([
      Schema.const('direct').description('纯协议'),
      Schema.const('native').description('官方 QQ 客户端桥接'),
      // Anything else is the pure protocol: a mistyped --ntqq-mode, or nativeqq saved before the bridge was renamed
      Schema.transform(Schema.any(), () => 'direct' as const),
    ]).default('direct').description('登录方式'),
    protocol: Schema.union([
      Schema.const('linux').description('Linux'),
      Schema.const('macos').description('macOS'),
      Schema.const('windows').description('Windows'),
      Schema.const('watch').description('Android 手表'),
      Schema.const('ipad').description('iPad'),
      Schema.const('iphone').description('iPhone'),
      Schema.const('harmonypad').description('鸿蒙 Pad'),
      Schema.const('harmony').description('鸿蒙手机'),
    ]).default('linux').description('协议'),
    nativeQQ: isNativeQQPlatformSupported(platform) ? nativeQQSchema : nativeQQSchema.hidden(),
    signCDN: Schema.union([
      Schema.const('cf').description('Cloudflare'),
      Schema.const('china').description('中国大陆'),
    ]).default('cf').hidden().description('签名服务线路'),
    autoLoginUin: Schema.string().pattern(/^(?:[1-9][0-9]*)?$/).default('').hidden()
      .description('实例启动时自动登录的 QQ 号，登录成功后设置，留空关闭'),
  }) as Schema<NTProtocolConfig>

  // 保存前校验：保留原字段 Schema 解析，再执行与运行时一致的完整规则；无效配置不会落盘。
  type StandardLike = { version: number; vendor: string; validate(value: unknown): { value?: unknown; issues?: unknown[] } }
  const base = (schema as unknown as { '~standard': StandardLike })['~standard']
  Object.defineProperty(schema, '~standard', {
    configurable: true,
    enumerable: false,
    value: {
      version: base.version,
      vendor: base.vendor,
      validate(value: unknown) {
        const result = base.validate(value)
        if (result?.issues) return result
        const issues = signingRuleIssues(result?.value ?? value)
        return issues.length ? { issues } : result
      },
    },
  })
  return schema
}

export const NTProtocolSchema: Schema<NTProtocolConfig> = createNTProtocolSchema()
