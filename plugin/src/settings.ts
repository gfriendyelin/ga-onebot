import Schema from 'schemastery'
import type { NTProtocolConfig } from './support/types'
import { isNativeQQPlatformSupported } from './support/utils/environment'

// An entry is saved without what equals these defaults, so changing one changes every entry that left it out:
// installs from before the change get the old value written in (migrateToInstances in main/config/migrate.ts)
export function createNTProtocolSchema(platform: NodeJS.Platform = process.platform): Schema<NTProtocolConfig> {
  const nativeQQSchema = Schema.object({
    qqPath: Schema.string().default('').description('QQ 可执行文件绝对路径（留空自动检测）'),
    hookMode: Schema.string().default('').hidden().description('NativeQQ 注入方式（留空：docker 里用 inline，其他用 NativeQQ 的默认）'),
  }).description('官方 QQ 客户端桥接')
  return Schema.object({
    sign: Schema.union([
      Schema.object({ provider: Schema.const('native').required() }),
      Schema.object({
        provider: Schema.const('qsign').required(),
        qsign: Schema.object({
          baseUrl: Schema.string().pattern(/^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[^\s\x00-\x20\x7f@:/?#\\]+)(?::[0-9]{1,5})?\/?$/).default('http://127.0.0.1:18080').description('QSign服务根地址'),
          apiKey: Schema.string().pattern(/^[\x21-\x7e]{0,512}$/).role('secret').default('').description('QSign API Key'),
          runtime: Schema.const('linux-3.2.36-55173').default('linux-3.2.36-55173').description('Linux 3.2.36-55173'),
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
}

export const NTProtocolSchema: Schema<NTProtocolConfig> = createNTProtocolSchema()
