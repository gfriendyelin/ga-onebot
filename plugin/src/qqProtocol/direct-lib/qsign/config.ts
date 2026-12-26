import { SigningError } from '../signing/types'
import { resolveProfile, type ResolvedQSignProfile } from './profile-adapters'
import { DEFAULT_PROFILE_DOCUMENT, DEFAULT_PROFILE_ID, parseProfileDocument, profileRuntime } from './profile-document'
import { profileFingerprint, resolveBuiltinProfile, resolveProfileDocument } from './profile-node'

/** 默认预设 runtime；保留导出供旧引用，实际值由内置文档派生。 */
export const QSIGN_RUNTIME: string = profileRuntime(DEFAULT_PROFILE_DOCUMENT)
export const limits = Object.freeze({
  requestTimeoutMs: 10000,
  channelTimeoutMs: 15000,
  registerTimeoutMs: 30000,
  httpQueued: 64,
  channelActive: 4,
  channelPending: 64,
  channelHistory: 4096,
  pollIntervalMs: 15000,
  pollFailureLimit: 5,
  bodyBytes: 1048576,
  jsonBytes: 4194304,
})

export interface QSignConfig {
  readonly baseUrl: string
  readonly apiKey: string
  readonly runtime: string
  readonly requestTimeoutMs: number
  readonly autoRecover?: boolean
  /** 本进程生效的只读版本快照；runtime 由它派生，不接受独立来源。 */
  readonly profile: ResolvedQSignProfile
}

export function normalizeQSignConfig(input: unknown): QSignConfig {
  const invalid = () => { throw new SigningError('CONFIG_INVALID', 'Invalid QSign configuration', 'new-attempt') }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid()
  const value = input as Record<string, unknown>
  if (typeof value.baseUrl !== 'string' || value.baseUrl !== value.baseUrl.trim()) return invalid()
  let url: URL
  try { url = new URL(value.baseUrl) } catch { return invalid() }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return invalid()
  if (/[\x00-\x20\x7f@]/.test(value.baseUrl) || !/^https?:\/\/[^/?#\\]+\/?$/i.test(value.baseUrl)) return invalid()
  const apiKey = value.apiKey === undefined ? '' : value.apiKey
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{0,512}$/.test(apiKey)) return invalid()
  const requestTimeoutMs = value.requestTimeoutMs === undefined ? limits.requestTimeoutMs : value.requestTimeoutMs
  if (typeof requestTimeoutMs !== 'number' || !Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1000 || requestTimeoutMs > 60000) return invalid()
  if (value.autoRecover !== undefined && typeof value.autoRecover !== 'boolean') return invalid()

  const profile = resolveProfileInput(value.profile, value.runtime)
  return Object.freeze({
    baseUrl: url.origin,
    apiKey,
    runtime: profile.runtime,
    requestTimeoutMs,
    ...(value.autoRecover !== undefined ? { autoRecover: value.autoRecover as boolean } : {}),
    profile,
  })
}

/**
 * 解析版本配置入口：
 * - 提供 profile 时严格校验，并拒绝与之冲突的 runtime；
 * - 未提供 profile 时仅接受旧默认 runtime，映射到内置默认预设；
 * - 未知 runtime、未知适配器或格式错误都失败，不静默回退到默认版本或 Native。
 */
function resolveProfileInput(profile: unknown, runtime: unknown): ResolvedQSignProfile {
  if (profile !== undefined) {
    let resolved: ResolvedQSignProfile
    try {
      // 已是本进程构造的生效快照时仍重新校验文档，并重算指纹，不信任调用方提供的指纹。
      const snapshot = profile as Partial<ResolvedQSignProfile>
      if (snapshot && typeof snapshot === 'object' && snapshot.document && typeof snapshot.profileFingerprint === 'string') {
        const document = parseProfileDocument(snapshot.document)
        const fingerprint = profileFingerprint(document)
        if (fingerprint !== snapshot.profileFingerprint) throw new SigningError('CONFIG_INVALID', 'QSign profile fingerprint 与内容不一致', 'new-attempt', { operation: 'qsign-profile', field: 'profileFingerprint' })
        resolved = resolveProfile(document, fingerprint)
      } else {
        resolved = resolveProfileDocument(profile)
      }
    } catch (error) {
      throw profileError(error)
    }
    if (runtime !== undefined && runtime !== resolved.runtime) {
      throw new SigningError('CONFIG_INVALID', 'QSign 配置的 runtime 与 profile 不一致，请统一由一个来源生成', 'new-attempt', { operation: 'qsign-profile', field: 'runtime' })
    }
    return resolved
  }
  if (runtime === undefined || runtime === QSIGN_RUNTIME) {
    return resolveBuiltinProfile(DEFAULT_PROFILE_ID)!
  }
  throw new SigningError('UNSUPPORTED_PROFILE', 'QSign 仅支持已内置的协议配置；请通过 profile 提供完整版本参数', 'new-attempt')
}

function profileError(error: unknown): SigningError {
  const message = error instanceof Error ? error.message : 'Invalid QSign profile'
  if (message.startsWith('不支持的适配器')) return new SigningError('UNSUPPORTED_PROFILE', message, 'new-attempt')
  const field = (error as { field?: string })?.field
  return new SigningError('CONFIG_INVALID', message, 'new-attempt', { operation: 'qsign-profile', ...(field ? { field } : {}) })
}
