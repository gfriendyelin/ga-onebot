import { getProtocol, type ProtocolId } from '../../../support/utils/environment'
import type { ProtocolProfile, ProtocolName, ProtocolFamily, SessionProfile } from './types'
import { LINUX_PROFILE } from './linux'
import { WINDOWS_PROFILE } from './windows'
import { MACOS_PROFILE } from './macos'
import { WATCH_PROFILE } from './watch'
import { IPAD_PROFILE, IPHONE_PROFILE } from './ios'
import { HARMONY_PAD_PROFILE, HARMONY_PHONE_PROFILE } from './harmony'
import { QSIGN_LINUX_PROFILE, QSIGN_SESSION_PROFILE, buildQSignLinuxProfile } from './qsign-linux'
import { SigningError } from '../signing/types'
import type { ProviderKind } from '../signing/types'
import { getSigningSelection } from '../signing/selection'
import { normalizeQSignConfig } from '../qsign/config'

export type { ProtocolProfile, ProtocolName, ProtocolFamily, ProtocolLoginMethod, ReserveVariant, MobileProfileExtra, SessionProfile } from './types'

// 当前进程生效的 QSign profile：只由已校验的生效快照构造，按完整指纹缓存。
let _qsign: { fingerprint: string; profile: ProtocolProfile } | null = null

function qsignProfile(): { profile: ProtocolProfile; cacheKey: string } {
  const selection = getSigningSelection()
  // 未挂载 QSign 选择时仍返回内置默认预设，避免仅为读取能力的调用被迫先初始化。
  if (selection.provider !== 'qsign') return { profile: QSIGN_LINUX_PROFILE, cacheKey: 'qsign:default' }
  // 旧结构（只带 runtime）按同一套规则解析，保证能力查询与生命周期使用同一份快照。
  const config = selection.qsign.profile ? selection.qsign : normalizeQSignConfig(selection.qsign)
  const resolved = config.profile
  if (_qsign?.fingerprint !== resolved.profileFingerprint) {
    _qsign = { fingerprint: resolved.profileFingerprint, profile: buildQSignLinuxProfile(resolved.document, resolved.sessionNamespace as SessionProfile) }
  }
  return { profile: _qsign.profile, cacheKey: `qsign:${resolved.profileFingerprint}` }
}

export function getProtocolProfile(id: ProtocolId, provider: ProviderKind = 'native'): ProtocolProfile {
  if (provider === 'qsign') {
    if (id !== 'linux') throw new SigningError('UNSUPPORTED_PROFILE', 'QSign supports only the Linux profile', 'new-attempt')
    return qsignProfile().profile
  }
  if (provider !== 'native' || !PROFILES[id]) throw new SigningError('UNSUPPORTED_PROFILE', 'Unsupported protocol profile', 'new-attempt')
  return PROFILES[id]!
}

export const PROFILES: Partial<Record<ProtocolName, ProtocolProfile>> = {
  linux: LINUX_PROFILE,
  windows: WINDOWS_PROFILE,
  macos: MACOS_PROFILE,
  watch: WATCH_PROFILE,
  ipad: IPAD_PROFILE,
  iphone: IPHONE_PROFILE,
  harmonypad: HARMONY_PAD_PROFILE,
  harmony: HARMONY_PHONE_PROFILE,
}

export function isMobileFamily(family: ProtocolFamily): boolean {
  return family === 'ios' || family === 'harmony'
}

export function isMobileProtocol(id: ProtocolId | string): boolean {
  return id === 'ipad' || id === 'iphone' || id === 'harmonypad' || id === 'harmony'
}

export function supportsQrLogin(profile: ProtocolProfile = getActiveProfile()): boolean {
  if (profile.loginMethods) return profile.loginMethods.includes('qr')
  return profile.family === 'nt' || profile.family === 'watch'
}

export function supportsPasswordLogin(profile: ProtocolProfile = getActiveProfile()): boolean {
  if (profile.loginMethods) return profile.loginMethods.includes('password')
  return profile.family === 'nt' || isMobileFamily(profile.family)
}

export function getSupportedLoginMethods(id?: ProtocolId | string, provider: ProviderKind = getSigningSelection().provider): ('qr' | 'password')[] {
  const profile = provider === 'native' ? (id ? PROFILES[id as ProtocolName] : undefined) ?? getActiveProfile() : getProtocolProfile((id ?? getProtocol()) as ProtocolId, provider)
  const methods: ('qr' | 'password')[] = []
  if (supportsQrLogin(profile)) methods.push('qr')
  if (supportsPasswordLogin(profile)) methods.push('password')
  return methods
}

export const DEFAULT_PROFILE = LINUX_PROFILE

let _active: { id: string; profile: ProtocolProfile } | null = null

/** Follows getProtocol() dynamically as the active protocol selection changes. */
export function getActiveProfile(provider: ProviderKind = getSigningSelection().provider): ProtocolProfile {
  const id = getProtocol()
  if (provider === 'qsign') {
    if (id !== 'linux') throw new SigningError('UNSUPPORTED_PROFILE', 'QSign supports only the Linux profile', 'new-attempt')
    const { profile, cacheKey } = qsignProfile()
    if (_active?.id === cacheKey) return _active.profile
    _active = { id: cacheKey, profile }
    return profile
  }
  const cacheKey = `${provider}:${id}:native`
  if (_active?.id === cacheKey) return _active.profile
  const profile = PROFILES[id] ?? DEFAULT_PROFILE
  if (!PROFILES[id]) console.warn(`[profile] protocol "${id}" 尚未实现, 回退 linux`)
  _active = { id: cacheKey, profile }
  return profile
}

export function _resetActiveProfileForTest(): void {
  _active = null
  _qsign = null
}

export { QSIGN_SESSION_PROFILE }
