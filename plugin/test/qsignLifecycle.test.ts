import { Context, Service } from 'cordis'
import { createTestApp } from '@luckylillia-dev/plugin-sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as NTProtocol from '../src/index'
import { getSigningSelection, selectedSigningStatus } from '../src/qqProtocol/direct-lib/signing/selection'

const state = vi.hoisted(() => ({ starts: 0, stops: 0 }))
vi.mock('../src/qqProtocol', async () => {
  const { Service } = await import('cordis')
  class FakeProtocol extends Service {
    selfInfo = { uin: '', uid: '', nick: '', online: false }
    constructor(ctx: Context) { super(ctx, 'qqProtocol') }
    onDisconnect() { return 'test' }
    offDisconnect() {}
    async [Service.init]() { state.starts++; return () => { state.stops++ } }
  }
  return { DirectQQProtocolClient: FakeProtocol, NativeQQProtocolClient: FakeProtocol }
})

const registryKey = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')
const apps: Awaited<ReturnType<typeof createTestApp>>[] = []
const qsign = { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'fixture-key', runtime: 'linux-3.2.36-55173' } }
async function host() {
  const app = await createTestApp(); apps.push(app)
  app.ctx.provide('config', { get: () => ({ logLevel: 'error', msgCacheExpire: 3600, webui: { enable: false } }) })
  return app.ctx
}
beforeEach(() => { Reflect.deleteProperty(globalThis, registryKey); state.starts = state.stops = 0 })
afterEach(async () => { for (const app of apps.splice(0)) await app.dispose(); Reflect.deleteProperty(globalThis, registryKey) })

describe('QSign configuration in the real host lifecycle', () => {
  it('keeps the current Native instance after saving QSign and reports a process restart', async () => {
    const ctx = await host()
    const entry = await ctx.plugin(NTProtocol)
    await vi.waitFor(() => expect(state.starts).toBe(1))
    const current = ctx.reflect._getImpl('qqProtocol')
    await entry.update({ mode: 'direct', protocol: 'linux', sign: qsign })
    expect(ctx.reflect._getImpl('qqProtocol')).toBe(current)
    expect(state).toEqual({ starts: 1, stops: 0 })
    expect(getSigningSelection().provider).toBe('native')
    expect(selectedSigningStatus().restartRequired).toBe(true)
    await entry.update({ mode: 'direct', protocol: 'linux', sign: { provider: 'native' } })
    expect(selectedSigningStatus().restartRequired).toBe(false)
  })

  it('keeps the current QSign identity and secret when credentials change, and can cancel the change', async () => {
    const ctx = await host()
    const entry = await ctx.plugin(NTProtocol, { sign: qsign })
    await vi.waitFor(() => expect(state.starts).toBe(1))
    const selected = getSigningSelection()
    await entry.update({ sign: { ...qsign, qsign: { ...qsign.qsign, apiKey: 'new-fixture-key' } } })
    expect(getSigningSelection()).toBe(selected)
    expect(selectedSigningStatus()).toMatchObject({ provider: 'qsign', restartRequired: true })
    expect(state).toEqual({ starts: 1, stops: 0 })
    await entry.update({ sign: qsign })
    expect(selectedSigningStatus().restartRequired).toBe(false)
  })

  it('releases the mount owner after disposal and permits the same frozen configuration to remount', async () => {
    const ctx = await host()
    const entry = await ctx.plugin(NTProtocol, { sign: qsign })
    await vi.waitFor(() => expect(state.starts).toBe(1))
    await entry.dispose()
    expect(state.stops).toBe(1)
    expect(ctx.get('qqProtocol')).toBeUndefined()
    await ctx.plugin(NTProtocol, { sign: qsign })
    await vi.waitFor(() => expect(state.starts).toBe(2))
    expect(getSigningSelection().provider).toBe('qsign')
  })
})
