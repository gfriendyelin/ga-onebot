import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PROFILE_DOCUMENT,
  DEFAULT_PROFILE_ID,
  parseProfileDocument,
  profileProtocolTuple,
  profileRuntime,
  serializeProfileProtocolTuple,
} from '../../../src/qqProtocol/direct-lib/qsign/profile-document'
import { resolveProfileDocument } from '../../../src/qqProtocol/direct-lib/qsign/profile-node'
import { resolveProfile } from '../../../src/qqProtocol/direct-lib/qsign/profile-adapters'
import { DEFAULT_PROFILE_FINGERPRINT, parseSessionNamespace, sessionNamespaceForFingerprint } from '../../../src/qqProtocol/direct-lib/qsign/profile-identity'
import { normalizeQSignConfig } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { normalizeSigningSelection, mountSigningSelection } from '../../../src/qqProtocol/direct-lib/signing/selection'
import { getProtocolProfile, _resetActiveProfileForTest } from '../../../src/qqProtocol/direct-lib/profiles'
import { NTProtocolSchema } from '../../../src/settings'

const registryKey = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')
const custom = {
  schemaVersion: 1,
  id: 'linux-3.2.40-60000',
  adapter: 'qsign-linux',
  adapterVersion: 1,
  qq: { version: '3.2.40', build: 60000, appId: 1600001615, subAppId: 537404842, appClientVersion: 13172, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
}
const selection = (profile: unknown = custom) => ({ mode: 'direct', protocol: 'linux', sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', profile } } })
afterEach(() => {
  Reflect.deleteProperty(globalThis, registryKey)
  _resetActiveProfileForTest()
})

describe('strict QSign profile documents', () => {
  it('parses the built-in preset and derives runtime, fingerprint and namespace', () => {
    const resolved = resolveProfileDocument(DEFAULT_PROFILE_DOCUMENT)
    expect(resolved.document).toEqual(DEFAULT_PROFILE_DOCUMENT)
    expect(resolved.runtime).toBe('linux-3.2.36-55173')
    expect(profileRuntime(DEFAULT_PROFILE_DOCUMENT)).toBe('linux-3.2.36-55173')
    expect(resolved.profileFingerprint).toBe('8ca30689359b142e34dafb3cbaa191db0c0bfdef73b497301a296c35cd1ec421')
    expect(resolved.sessionNamespace).toBe('qsign-linux-55173')
    expect(resolved.capabilities).toEqual({ platform: 'linux', loginMethods: ['qr'] })
  })

  it('keeps the documented fingerprint input and does not hash id, formatting or source', () => {
    const reordered = {
      qq: { qua: DEFAULT_PROFILE_DOCUMENT.qq.qua, appClientVersion: 13172, subAppId: 537404842, appId: 1600001615, build: 55173, version: '3.2.36' },
      adapterVersion: 1,
      adapter: 'qsign-linux',
      id: DEFAULT_PROFILE_ID,
      schemaVersion: 1,
    }
    expect(serializeProfileProtocolTuple(DEFAULT_PROFILE_DOCUMENT)).toBe(
      '["ga-onebot/qsign-profile",1,"qsign-linux",1,"linux-3.2.36-55173","3.2.36",55173,1600001615,537404842,13172,"V1_LNX_NQ_3.2.36_55173_GW_B"]',
    )
    expect(resolveProfileDocument(reordered).profileFingerprint).toBe(DEFAULT_PROFILE_FINGERPRINT)
    expect(resolveProfileDocument(custom).profileFingerprint).not.toBe(DEFAULT_PROFILE_FINGERPRINT)
  })

  it('changes identity for every protocol field and rejects unsupported adapter versions', () => {
    const base = resolveProfileDocument(DEFAULT_PROFILE_DOCUMENT).profileFingerprint
    const variants = [
      { ...DEFAULT_PROFILE_DOCUMENT, id: 'variant-build', qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, build: 55174, qua: 'V1_LNX_NQ_3.2.36_55174_GW_B' } },
      { ...DEFAULT_PROFILE_DOCUMENT, id: 'variant-appid', qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, appId: 1600001616 } },
      { ...DEFAULT_PROFILE_DOCUMENT, id: 'variant-subappid', qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, subAppId: 537404843 } },
      { ...DEFAULT_PROFILE_DOCUMENT, id: 'variant-client', qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, appClientVersion: 13173 } },
      { ...DEFAULT_PROFILE_DOCUMENT, id: 'variant-version', qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, version: '3.2.37', qua: 'V1_LNX_NQ_3.2.37_55173_GW_B' } },
    ]
    for (const variant of variants) expect(resolveProfileDocument(variant).profileFingerprint).not.toBe(base)
    expect(() => parseProfileDocument({ ...custom, adapterVersion: 2 })).toThrow(/adapterVersion/)
    expect(() => resolveProfile({ ...custom, adapterVersion: 2 } as never, 'a'.repeat(64))).toThrow(/不支持的适配器版本/)
    expect(() => parseProfileDocument({ ...custom, adapter: 'other' })).toThrow(/adapter/)
  })

  it('rejects malformed documents with a field path and never accepts typed strings', () => {
    const cases: unknown[] = [
      null, [], [], '{}',
      { ...custom, extra: true },
      { ...custom, schemaVersion: 2 },
      { ...custom, id: 'Linux-3.2.40' },
      { ...custom, qq: { ...custom.qq, build: '60000' } },
      { ...custom, qq: { ...custom.qq, build: 60000.5 } },
      { ...custom, qq: { ...custom.qq, appId: 0 } },
      { ...custom, qq: { ...custom.qq, appId: 4294967296 } },
      { ...custom, qq: { ...custom.qq, version: '3.02.40' } },
      { ...custom, qq: { ...custom.qq, version: '3.2.40-beta' } },
      { ...custom, qq: { ...custom.qq, version: '3.2.40', qua: 'V1_LNX_NQ_3.2.41_60000_GW_B' } },
      { ...custom, qq: { ...custom.qq, qua: 'V1_LNX_NQ_3.2.40_60000_GW_C' } },
      { ...custom, qq: { ...custom.qq, extra: 1 } },
      JSON.parse('{"__proto__":{"polluted":true},"schemaVersion":1}'),
    ]
    for (const value of cases) expect(() => parseProfileDocument(value)).toThrow()
    const prototype = JSON.parse(JSON.stringify({ ...custom, qq: { ...custom.qq } }))
    Object.defineProperty(prototype.qq, 'constructor', { value: {}, enumerable: true })
    expect(() => parseProfileDocument(prototype)).toThrow()
  })

  it('reserves the built-in id for content identical to the built-in preset', () => {
    expect(() => parseProfileDocument({ ...custom, id: DEFAULT_PROFILE_ID })).toThrow(expect.objectContaining({ code: 'PROFILE_ID_CONFLICT', field: 'id' }))
    expect(parseProfileDocument({ ...DEFAULT_PROFILE_DOCUMENT, id: 'copy-of-default' }).id).toBe('copy-of-default')
  })

  it('maps only the default protocol content to the legacy QSign namespace', () => {
    expect(sessionNamespaceForFingerprint(DEFAULT_PROFILE_FINGERPRINT)).toBe('qsign-linux-55173')
    const customFingerprint = resolveProfileDocument(custom).profileFingerprint
    expect(sessionNamespaceForFingerprint(customFingerprint)).toBe('qsign-p1-' + customFingerprint)
    expect(parseSessionNamespace('qsign-linux-55173')).toEqual({ namespace: 'qsign-linux-55173', profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, legacy: true })
    expect(parseSessionNamespace('qsign-p1-' + 'a'.repeat(64))).toEqual({ namespace: 'qsign-p1-' + 'a'.repeat(64), profileFingerprint: 'a'.repeat(64), legacy: false })
    expect(parseSessionNamespace('qsign-linux-60000')).toBeNull()
  })

  it('keeps legacy runtime-only configuration compatible and rejects conflicts', () => {
    expect(normalizeQSignConfig({ baseUrl: 'http://127.0.0.1:18080', runtime: 'linux-3.2.36-55173' }).profile.profileFingerprint).toBe(DEFAULT_PROFILE_FINGERPRINT)
    const resolved = resolveProfileDocument(custom)
    expect(normalizeQSignConfig({ baseUrl: 'http://127.0.0.1:18080', runtime: resolved.runtime, profile: custom }).runtime).toBe('linux-3.2.40-60000')
    expect(() => normalizeQSignConfig({ baseUrl: 'http://127.0.0.1:18080', runtime: 'linux-3.2.36-55173', profile: custom })).toThrow(/不一致/)
    expect(() => normalizeQSignConfig({ baseUrl: 'http://127.0.0.1:18080', runtime: 'linux-9.9.9-1' })).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_PROFILE' }))
  })

  it('generates the default ProtocolProfile with the known B5.5 values', () => {
    const profile = getProtocolProfile('linux', 'qsign')
    expect(profile).toMatchObject({
      profileId: 'qsign-linux-55173',
      appId: 1600001615,
      subAppId: 537404842,
      appClientVersion: 13172,
      qua: 'V1_LNX_NQ_3.2.36_55173_GW_B',
      currentVersion: '3.2.36-55173',
      buildVer: '3.2.36-55173',
      ssoHeadVersion: '3.2.36-55173',
      loginMethods: ['qr'],
      family: 'nt',
      reserveVariant: 'qsign-linux',
      wtLoginFrameVer: 13172,
    })
    expect(Buffer.isBuffer(profile.wtLoginServerPub)).toBe(true)
    expect(profile.wtLoginServerPub.length).toBeGreaterThan(0)
  })

  it('keeps appClientVersion independent from wtLoginFrameVer', () => {
    const document = parseProfileDocument({ ...custom, qq: { ...custom.qq, appClientVersion: 99999 } })
    const resolved = resolveProfile(document, resolveProfileDocument(document).profileFingerprint)
    const owner = mountSigningSelection(normalizeSigningSelection(selection(document)))
    try {
      expect(owner).toBeDefined()
      const profile = getProtocolProfile('linux', 'qsign')
      expect(profile.appClientVersion).toBe(99999)
      expect(profile.wtLoginFrameVer).toBe(13172)
      expect(profile.profileId).toBe(resolved.sessionNamespace)
      expect(profile.currentVersion).toBe('3.2.40-60000')
      expect(profile.qua).toBe('V1_LNX_NQ_3.2.40_60000_GW_B')
    } finally { owner.release() }
  })

  it('rebuilds the cached profile when the effective fingerprint changes', () => {
    expect(getProtocolProfile('linux', 'qsign').currentVersion).toBe('3.2.36-55173')
    const owner = mountSigningSelection(normalizeSigningSelection(selection(custom)))
    try {
      expect(getProtocolProfile('linux', 'qsign').currentVersion).toBe('3.2.40-60000')
      expect(getProtocolProfile('linux', 'qsign').profileId).toBe('qsign-p1-' + resolveProfileDocument(custom).profileFingerprint)
    } finally { owner.release() }
    Reflect.deleteProperty(globalThis, registryKey)
    _resetActiveProfileForTest()
    expect(getProtocolProfile('linux', 'qsign').currentVersion).toBe('3.2.36-55173')
    expect(profileProtocolTuple(DEFAULT_PROFILE_DOCUMENT)).toHaveLength(11)
  })

  it('rejects invalid full-config saves through the exported schema before persistence', () => {
    const validate = (value: unknown) => (NTProtocolSchema as any)['~standard'].validate(value) as { issues?: Array<{ message: string; path?: unknown[] }>; value?: unknown }
    const base = {
      mode: 'direct', protocol: 'linux',
      sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', runtime: 'linux-3.2.36-55173', profile: DEFAULT_PROFILE_DOCUMENT } },
    }
    expect(validate(base).issues).toBeUndefined()
    expect(validate({ sign: { provider: 'native' } }).issues).toBeUndefined()
    // 旧 B5.5 配置只有 runtime，没有 profile，仍应通过保存校验。
    expect(validate({ sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', runtime: 'linux-3.2.36-55173' } } }).issues).toBeUndefined()

    const wrongQua = {
      ...base,
      sign: { provider: 'qsign', qsign: { ...base.sign.qsign, profile: { ...custom, id: 'bad-qua', qq: { ...custom.qq, qua: 'WRONG_QUA' } } } },
    }
    const reject = (value: unknown) => {
      expect(() => normalizeSigningSelection(value)).toThrow()
      const result = validate(value)
      expect(result.issues?.length ?? 0).toBeGreaterThan(0)
      return result.issues!
    }
    expect(reject(wrongQua)[0].path).toEqual(['sign', 'qsign', 'profile', 'qq', 'qua'])
    const mismatch = { ...base, sign: { provider: 'qsign', qsign: { ...base.sign.qsign, profile: custom } } }
    expect(reject(mismatch)[0].path).toEqual(['sign', 'qsign', 'runtime'])
    expect(reject({ ...base, protocol: 'windows' }).length).toBeGreaterThan(0)
    expect(reject({ ...base, sign: { provider: 'qsign', qsign: { ...base.sign.qsign, profile: { ...custom, id: DEFAULT_PROFILE_ID } } } })[0].path).toEqual(['sign', 'qsign', 'profile', 'id'])
    expect(reject({ ...base, sign: { provider: 'qsign', qsign: { ...base.sign.qsign, profile: { ...custom, adapterVersion: 2 } } } }).length).toBeGreaterThan(0)
  })
})
