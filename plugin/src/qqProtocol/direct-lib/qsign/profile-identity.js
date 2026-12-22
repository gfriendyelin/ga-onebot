// QSign 会话命名空间与旧命名空间的唯一映射规则。纯 ESM，不依赖 Node 专有 API。

/** 默认预设（55173）的协议指纹固定向量，B5.5 的默认会话只映射到这里。 */
export const DEFAULT_PROFILE_FINGERPRINT = '8ca30689359b142e34dafb3cbaa191db0c0bfdef73b497301a296c35cd1ec421'
/** B5.5 使用的旧 QSign 会话标识，也是默认预设的命名空间。 */
export const DEFAULT_SESSION_NAMESPACE = 'qsign-linux-55173'
export const DYNAMIC_NAMESPACE_PREFIX = 'qsign-p1-'
export const PROFILE_FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/
export const DYNAMIC_NAMESPACE_PATTERN = /^qsign-p1-[0-9a-f]{64}$/
export const NATIVE_SESSION_PROFILES = ['linux', 'windows', 'macos', 'watch', 'ipad', 'iphone', 'harmonypad', 'harmony']

/** 只有协议内容与内置默认完全一致（指纹相同）时才复用旧命名空间。 */
export function sessionNamespaceForFingerprint(profileFingerprint) {
  if (!PROFILE_FINGERPRINT_PATTERN.test(String(profileFingerprint))) throw new Error('Invalid profile fingerprint')
  return profileFingerprint === DEFAULT_PROFILE_FINGERPRINT
    ? DEFAULT_SESSION_NAMESPACE
    : DYNAMIC_NAMESPACE_PREFIX + profileFingerprint
}

/** 解析会话命名空间；默认命名空间只能对应默认指纹，不能用版本名、id 或 build 推断。 */
export function parseSessionNamespace(value) {
  if (value === DEFAULT_SESSION_NAMESPACE) {
    return { namespace: DEFAULT_SESSION_NAMESPACE, profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, legacy: true }
  }
  if (typeof value === 'string' && DYNAMIC_NAMESPACE_PATTERN.test(value)) {
    return { namespace: value, profileFingerprint: value.slice(DYNAMIC_NAMESPACE_PREFIX.length), legacy: false }
  }
  return null
}

export function isQSignSessionNamespace(value) {
  return parseSessionNamespace(value) !== null
}

export function isNativeSessionProfile(value) {
  return NATIVE_SESSION_PROFILES.includes(value)
}

/** 会话文件后缀；默认 QSign 保留 B5.5 的旧文件名。 */
export function sessionFileSuffix(profile) {
  const identity = parseSessionNamespace(profile)
  if (identity) return `-${identity.namespace}`
  if (profile === 'linux') return ''
  if (isNativeSessionProfile(profile)) return `-${profile}`
  throw new Error('Unsupported session profile')
}

export function qsignSessionFileName(uin, namespace) {
  return `qq-session-${uin}-${namespace}.json`
}

/** 供界面显示的短指纹。 */
export function shortProfileFingerprint(profileFingerprint) {
  return PROFILE_FINGERPRINT_PATTERN.test(String(profileFingerprint)) ? String(profileFingerprint).slice(0, 12) : ''
}
