import { afterEach, describe, expect, it, vi } from 'vitest'
import { NTProtocolSchema } from '../../../src/settings'
import { getSigningSelection, mountSigningSelection, normalizeSigningSelection, selectedSigningStatus, setSelectedSigningStatus, signingUpdateRequiresRestart } from '../../../src/qqProtocol/direct-lib/signing/selection'

const key = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')
const config = { mode: 'direct', protocol: 'linux', sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'private-fixture-key', runtime: 'linux-3.2.36-55173' } } }
afterEach(() => { Reflect.deleteProperty(globalThis, key); vi.restoreAllMocks() })

describe('process-scoped signing selection', () => {
  it('preserves missing Native configuration and exposes secret schema metadata', () => {
    expect(normalizeSigningSelection({})).toEqual({ provider: 'native' })
    expect(NTProtocolSchema({}).sign).toEqual({ provider: 'native' })
    const schema = NTProtocolSchema as any
    const qsignSchema = schema.dict.sign.list.find((s: any) => s.dict?.qsign)
    expect(qsignSchema.dict.qsign.dict.apiKey.meta.role).toBe('secret')
    expect(NTProtocolSchema(config as never).sign).toMatchObject(config.sign)
    expect(() => NTProtocolSchema({ sign: { provider: 'qsng' } } as never)).toThrow()
  })

  it.each([
    { ...config, mode: 'native' }, { ...config, protocol: 'windows' }, { sign: { provider: 'wrong' } },
    { sign: null }, { sign: [] }, { ...config, sign: { provider: 'qsign', qsign: { ...config.sign.qsign, runtime: 'wrong' } } },
  ])('rejects invalid provider, runtime or bridge/platform combinations', input => {
    expect(() => normalizeSigningSelection(input)).toThrow()
    expect(getSigningSelection().provider).toBe('native')
  })

  it('freezes the effective config, retains secrets privately and requests restart without switching', async () => {
    const selection = normalizeSigningSelection(config)
    const owner = mountSigningSelection(selection)
    owner.setStatus(() => ({ provider: 'qsign', phase: 'prelogin', channelPending: 2, restartRequired: false, recoveryRequired: false }))
    const changed = normalizeSigningSelection({ ...config, sign: { provider: 'qsign', qsign: { ...config.sign.qsign, apiKey: 'replacement' } } })
    expect(signingUpdateRequiresRestart(changed)).toBe(true)
    expect(getSigningSelection()).toBe(selection)
    expect(selectedSigningStatus()).toMatchObject({ provider: 'qsign', phase: 'prelogin', restartRequired: true })
    expect(JSON.stringify(selectedSigningStatus())).not.toContain('private-fixture-key')
    expect(Object.isFrozen(selection)).toBe(true)
    expect(Object.isFrozen(selection.provider === 'qsign' && selection.qsign)).toBe(true)
    owner.release()
    expect(() => mountSigningSelection(changed)).toThrow(expect.objectContaining({ code: 'RESTART_REQUIRED' }))
    vi.resetModules()
    const reloaded = await import('../../../src/qqProtocol/direct-lib/signing/selection')
    expect(reloaded.getSigningSelection()).toBe(selection)
    expect(() => reloaded.mountSigningSelection(changed)).toThrow()
    expect(signingUpdateRequiresRestart(selection)).toBe(false)
    reloaded.mountSigningSelection(selection).release()
  })

  it('rejects another owner and prevents a released owner clearing the new one', () => {
    const selection = normalizeSigningSelection(config)
    const first = mountSigningSelection(selection)
    expect(() => mountSigningSelection(selection)).toThrow(expect.objectContaining({ code: 'STALE_CONTEXT' }))
    first.release()
    const next = mountSigningSelection(selection)
    first.release()
    setSelectedSigningStatus(() => ({ provider: 'qsign', phase: 'online', channelPending: 0, restartRequired: false, recoveryRequired: false }))
    expect(selectedSigningStatus().phase).toBe('online')
    expect(() => mountSigningSelection(selection)).toThrow()
    next.release()
    expect(selectedSigningStatus().phase).toBe('idle')
  })
})
