import { describe, expect, it } from 'vitest'
import { buildSigningSavePayload, hideVersionFields } from '../../src/client/signingDraft'
import { DEFAULT_PROFILE_DOCUMENT } from '../../src/qqProtocol/direct-lib/qsign/profile-document'

const customProfile = {
  ...DEFAULT_PROFILE_DOCUMENT,
  id: 'linux-3.2.40-60000',
  qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, version: '3.2.40', build: 60000, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
}
const base = {
  mode: 'direct', protocol: 'linux', nativeQQ: { qqPath: '', hookMode: '' }, signCDN: 'cf', autoLoginUin: '',
} as any
const nativeBase = { ...base, mode: 'native', sign: { provider: 'native' } } as any
const qsignBase = (profile = DEFAULT_PROFILE_DOCUMENT, runtime = 'linux-3.2.36-55173') => ({
  ...base,
  sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'saved-key', runtime, profile, requestTimeoutMs: 10000, autoRecover: true } },
}) as any

describe('signing settings draft helpers', () => {
  it('hides only version fields when the environment manages the profile', () => {
    const schema = {
      uid: 136,
      refs: {
        48: { type: 'object', dict: { version: 15, build: 22 } },
        90: { type: 'object', dict: { baseUrl: 68, apiKey: 73, runtime: 77, profile: 79, requestTimeoutMs: 82, autoRecover: 85 } },
        136: { type: 'object', dict: { sign: 94, mode: 103 } },
      },
    }
    const hidden = hideVersionFields(schema) as typeof schema
    expect(Object.keys(hidden.refs[90].dict)).toEqual(['baseUrl', 'apiKey', 'requestTimeoutMs', 'autoRecover'])
    expect(Object.keys(hidden.refs[48].dict)).toEqual(['version', 'build'])
    expect(Object.keys(schema.refs[90].dict)).toContain('profile')
  })

  it('lets a Native draft switch to QSign with a derived runtime', () => {
    const draft = { ...nativeBase, sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: '', requestTimeoutMs: 10000, autoRecover: true } } } as any
    const payload = buildSigningSavePayload(nativeBase, draft, false) as any
    expect(payload).toMatchObject({ mode: 'direct', protocol: 'linux' })
    expect(payload.sign.qsign).toMatchObject({ profile: DEFAULT_PROFILE_DOCUMENT, runtime: 'linux-3.2.36-55173', baseUrl: 'http://127.0.0.1:18080' })
  })

  it('always derives runtime from the selected profile content', () => {
    const draft = { ...qsignBase(), sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', runtime: 'linux-3.2.36-55173', profile: customProfile, requestTimeoutMs: 10000, autoRecover: true } } } as any
    const payload = buildSigningSavePayload(qsignBase(), draft, false) as any
    expect(payload.sign.qsign.profile).toEqual(customProfile)
    expect(payload.sign.qsign.runtime).toBe('linux-3.2.40-60000')
  })

  it('keeps the managed profile and runtime while saving connection and recovery settings', () => {
    const draft = { ...qsignBase(), sign: { provider: 'qsign', qsign: { baseUrl: 'http://qsign:18080', apiKey: 'new-key', requestTimeoutMs: 20000, autoRecover: false, profile: customProfile } } } as any
    const payload = buildSigningSavePayload(qsignBase(), draft, true) as any
    expect(payload.sign.qsign).toMatchObject({
      baseUrl: 'http://qsign:18080', apiKey: 'new-key', requestTimeoutMs: 20000, autoRecover: false,
      profile: DEFAULT_PROFILE_DOCUMENT, runtime: 'linux-3.2.36-55173',
    })
  })

  it('keeps an explicit Native draft save unchanged', () => {
    const payload = buildSigningSavePayload(qsignBase(), { ...qsignBase(), sign: { provider: 'native' } } as any, false) as any
    expect(payload.sign).toEqual({ provider: 'native' })
  })
})
