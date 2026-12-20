import { describe, expect, it, vi } from 'vitest'
import { getProtocolProfile, getSupportedLoginMethods, PROFILES } from '../../../src/qqProtocol/direct-lib/profiles'
import { QSIGN_SESSION_PROFILE } from '../../../src/qqProtocol/direct-lib/profiles/qsign-linux'
import { getSessionFilePathForUin } from '../../../src/qqProtocol/direct-lib/session'
import { normalizeSigningSelection } from '../../../src/qqProtocol/direct-lib/signing/selection'
import { fetchSupportedProtocols } from '../../../src/qqProtocol/direct-lib/supportedProtocols'
import { basename } from 'node:path'

describe('Native compatibility with the QSign overlay installed', () => {
  it.each(['linux', 'windows', 'macos', 'watch', 'ipad', 'iphone', 'harmonypad', 'harmony'] as const)(
    'keeps the original profile and login options for %s', protocol => {
      expect(normalizeSigningSelection({ protocol })).toEqual({ provider: 'native' })
      expect(getProtocolProfile(protocol)).toBeDefined()
      expect(getProtocolProfile(protocol)).toBe(PROFILES[protocol])
      expect(getSupportedLoginMethods(protocol)).toEqual(getSupportedLoginMethods(protocol, 'native'))
      if (protocol !== 'linux') expect(() => getProtocolProfile(protocol, 'qsign')).toThrow()
    })
  it('separates the legacy Linux session path and QSign login policy', () => {
    expect(basename(getSessionFilePathForUin('10001', 'linux'))).toBe('qq-session-10001.json')
    expect(getSessionFilePathForUin('10001', QSIGN_SESSION_PROFILE)).not.toBe(getSessionFilePathForUin('10001', 'linux'))
    expect(getProtocolProfile('linux')).not.toBe(getProtocolProfile('linux', 'qsign'))
    expect(getSupportedLoginMethods('linux')).toContain('password')
    expect(getSupportedLoginMethods('linux', 'qsign')).toEqual(['qr'])
  })
  it('keeps the official capability query and never silently falls back after denial', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 403 }))
    const options = { forceRefresh: true, baseUrl: 'https://manager.invalid', fetchImpl }
    expect((await fetchSupportedProtocols({ ...options, readToken: () => '' })).source).toBe('no-token')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect((await fetchSupportedProtocols({ ...options, readToken: () => 'test' })).source).toBe('unauthorized')
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith('https://manager.invalid/api/sign/info',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test' }) }))
  })
})
