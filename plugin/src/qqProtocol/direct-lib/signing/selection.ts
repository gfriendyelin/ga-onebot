import { createHmac, randomBytes } from 'node:crypto'
import { normalizeQSignConfig, type QSignConfig } from '../qsign/config'
import { SigningError, type SigningStatus } from './types'

export type SigningSelection = Readonly<{ provider: 'native' }> | Readonly<{ provider: 'qsign'; qsign: QSignConfig }>
const key = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')
interface SelectionState {
  salt: Buffer
  fingerprint: string
  effective: SigningSelection
  restartRequired: boolean
  owner?: symbol
  status?: () => SigningStatus
}
const registry = globalThis as typeof globalThis & { [key]?: SelectionState }

export function normalizeSigningSelection(config: { mode?: string; protocol?: string; sign?: unknown }): SigningSelection {
  const sign = config.sign as Record<string, unknown> | undefined
  if (sign === undefined) return Object.freeze({ provider: 'native' })
  if (!sign || typeof sign !== 'object' || Array.isArray(sign)) throw new SigningError('CONFIG_INVALID', 'Invalid signing configuration', 'new-attempt')
  if (sign.provider === undefined || sign.provider === 'native') return Object.freeze({ provider: 'native' })
  if (sign.provider !== 'qsign') throw new SigningError('CONFIG_INVALID', 'Unknown signing provider', 'new-attempt')
  if ((config.mode ?? 'direct') !== 'direct' || (config.protocol ?? 'linux') !== 'linux') throw new SigningError('UNSUPPORTED_PROFILE', 'QSign仅支持纯协议Linux 55173扫码登录', 'new-attempt')
  return Object.freeze({ provider: 'qsign', qsign: normalizeQSignConfig(sign.qsign) })
}

const fingerprint = (selection: SigningSelection, salt: Buffer) => createHmac('sha256', salt).update(JSON.stringify(selection)).digest('hex')
export const getSigningSelection = (): SigningSelection => registry[key]?.effective ?? { provider: 'native' }
export const isQSignSelected = () => getSigningSelection().provider === 'qsign'
export function setSelectedSigningStatus(status: () => SigningStatus): void {
  const state = registry[key]
  if (state?.owner) state.status = status
}

export function mountSigningSelection(selection: SigningSelection): { setStatus(status: () => SigningStatus): void; release(): void } {
  let state = registry[key]
  if (!state) {
    const salt = randomBytes(32)
    state = registry[key] = { salt, fingerprint: fingerprint(selection, salt), effective: selection, restartRequired: false }
  }
  if (state.fingerprint !== fingerprint(selection, state.salt)) throw new SigningError('RESTART_REQUIRED', '签名配置已变化，请重启LLBot进程', 'new-attempt')
  if (state.owner) throw new SigningError('STALE_CONTEXT', 'NTQQ签名后端已有活动实例', 'new-attempt')
  const owner = Symbol()
  state.owner = owner
  return {
    setStatus(status) { if (state.owner === owner) state.status = status },
    release() { if (state.owner === owner) { state.owner = undefined; state.status = undefined } },
  }
}

export function signingUpdateRequiresRestart(selection: SigningSelection): boolean {
  const state = registry[key]
  if (!state) return false
  state.restartRequired = state.fingerprint !== fingerprint(selection, state.salt)
  return state.restartRequired
}

export function selectedSigningStatus(): SigningStatus {
  const state = registry[key]
  const effective = getSigningSelection()
  const current = state?.status?.() ?? { provider: effective.provider, phase: 'idle', channelPending: 0, restartRequired: false, recoveryRequired: false }
  return { ...current, restartRequired: !!state?.restartRequired, ...(current.lastError ? { lastError: { ...current.lastError } } : {}) }
}
