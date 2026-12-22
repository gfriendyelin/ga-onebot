// 已实现适配器的注册表与能力声明。纯 ESM：只接收已校验文档和指纹，不接收原始 unknown。

import { DEFAULT_PROFILE_DOCUMENT, DEFAULT_PROFILE_ID, profileRuntime } from './profile-document.js'
import { sessionNamespaceForFingerprint, PROFILE_FINGERPRINT_PATTERN } from './profile-identity.js'

export const PROFILE_ADAPTERS = Object.freeze({
  'qsign-linux': Object.freeze({
    version: 1,
    capabilities: Object.freeze({ platform: 'linux', loginMethods: Object.freeze(['qr']) }),
  }),
})

/** 唯一内置预设；没有新的真实登录记录前不提供其他“已支持”预设。 */
export const BUILTIN_PROFILE_DOCUMENTS = Object.freeze({ [DEFAULT_PROFILE_ID]: DEFAULT_PROFILE_DOCUMENT })

export function builtinProfileIds() {
  return Object.keys(BUILTIN_PROFILE_DOCUMENTS)
}

/**
 * 由已校验文档与完整指纹构造只读生效配置。
 * adapter / adapterVersion 不受支持时拒绝，禁止默认回退。
 */
export function resolveProfile(document, profileFingerprint) {
  const adapter = PROFILE_ADAPTERS[document.adapter]
  if (!adapter) throw new Error(`不支持的适配器 ${document.adapter}`)
  if (adapter.version !== document.adapterVersion) throw new Error(`不支持的适配器版本 ${document.adapterVersion}`)
  if (typeof profileFingerprint !== 'string' || !PROFILE_FINGERPRINT_PATTERN.test(profileFingerprint)) throw new Error('Invalid profile fingerprint')
  return Object.freeze({
    document,
    runtime: profileRuntime(document),
    profileFingerprint,
    sessionNamespace: sessionNamespaceForFingerprint(profileFingerprint),
    adapter: document.adapter,
    adapterVersion: document.adapterVersion,
    capabilities: adapter.capabilities,
  })
}

/** 界面与接口使用的摘要；不含 API Key、凭据或文件路径。 */
export function profileSummary(profile) {
  return {
    id: profile.document.id,
    runtime: profile.runtime,
    profileFingerprint: profile.profileFingerprint,
    profileFingerprintShort: profile.profileFingerprint.slice(0, 12),
    sessionNamespace: profile.sessionNamespace,
    adapter: profile.adapter,
    adapterVersion: profile.adapterVersion,
    platform: profile.capabilities.platform,
    loginMethods: [...profile.capabilities.loginMethods],
    version: profile.document.qq.version,
    build: profile.document.qq.build,
    appId: profile.document.qq.appId,
    appClientVersion: profile.document.qq.appClientVersion,
    builtin: profile.document.id === DEFAULT_PROFILE_ID,
  }
}
