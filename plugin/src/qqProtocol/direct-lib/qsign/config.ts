import { SigningError } from '../signing/types'

export const QSIGN_RUNTIME = 'linux-3.2.36-55173' as const
export const limits = Object.freeze({
  requestTimeoutMs: 10000,
  channelTimeoutMs: 15000,
  registerTimeoutMs: 30000,
  httpQueued: 64,
  channelActive: 4,
  channelPending: 64,
  channelHistory: 4096,
  pollIntervalMs: 15000,
  bodyBytes: 1048576,
  jsonBytes: 4194304,
})

export interface QSignConfig {
  readonly baseUrl: string
  readonly apiKey: string
  readonly runtime: typeof QSIGN_RUNTIME
  readonly requestTimeoutMs: number
  readonly autoRecover?: boolean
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
  if (value.runtime !== QSIGN_RUNTIME) throw new SigningError('UNSUPPORTED_PROFILE', 'QSign requires the Linux 55173 runtime', 'new-attempt')
  const requestTimeoutMs = value.requestTimeoutMs === undefined ? limits.requestTimeoutMs : value.requestTimeoutMs
  if (typeof requestTimeoutMs !== 'number' || !Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1000 || requestTimeoutMs > 60000) return invalid()
  if (value.autoRecover !== undefined && typeof value.autoRecover !== 'boolean') return invalid()
  return Object.freeze({ baseUrl: url.origin, apiKey, runtime: QSIGN_RUNTIME, requestTimeoutMs, ...(value.autoRecover !== undefined ? { autoRecover: value.autoRecover as boolean } : {}) })
}
