import { getProtocol, type ProtocolId } from '../../../support/utils/environment'
import type { ProtocolProfile, ProtocolName, ProtocolFamily } from './types'
import { LINUX_PROFILE } from './linux'
import { WINDOWS_PROFILE } from './windows'
import { MACOS_PROFILE } from './macos'
import { WATCH_PROFILE } from './watch'
import { IPAD_PROFILE, IPHONE_PROFILE } from './ios'
import { HARMONY_PAD_PROFILE, HARMONY_PHONE_PROFILE } from './harmony'
import { QSIGN_LINUX_PROFILE } from './qsign-linux'
import { SigningError } from '../signing/types'
import type { ProviderKind } from '../signing/types'
import { getSigningSelection } from '../signing/selection'

export type { ProtocolProfile, ProtocolName, ProtocolFamily, ProtocolLoginMethod, ReserveVariant, MobileProfileExtra, SessionProfile } from './types'

export function getProtocolProfile(id: ProtocolId, provider: ProviderKind = 'native'): ProtocolProfile {
  if (provider === 'qsign') {
    if (id !== 'linux') throw new SigningError('UNSUPPORTED_PROFILE', 'QSign supports only the Linux 55173 profile', 'new-attempt')
    return QSIGN_LINUX_PROFILE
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
  const cacheKey = `${provider}:${id}`
  if (_active?.id === cacheKey) return _active.profile
  let profile = provider === 'native' ? PROFILES[id] : getProtocolProfile(id, provider)
  if (!profile) {
    console.warn(`[profile] protocol "${id}" 尚未实现, 回退 linux`)
    profile = DEFAULT_PROFILE
  }
  _active = { id: cacheKey, profile }
  return profile
}

export function _resetActiveProfileForTest(): void {
  _active = null
}
