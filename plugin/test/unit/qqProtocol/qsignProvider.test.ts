import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createQSignProvider } from '../../../src/qqProtocol/direct-lib/qsign'
import { limits, QSIGN_RUNTIME } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { establishCommand, reportCommand } from '../../../src/qqProtocol/direct-lib/qsign/types'
import type { ChannelSendRequest, QSignProvider, QSignRequest } from '../../../src/qqProtocol/direct-lib/signing/types'

vi.mock('../../../src/native', () => ({ getNativeAddon: () => { throw new Error('QSign must never load Native') } }))

const config = { baseUrl: 'http://127.0.0.1:18080', apiKey: 'fixture-secret', runtime: QSIGN_RUNTIME }
const stamp = { connectionEpoch: 1, identityEpoch: 1 }
const registeredStamp = { connectionEpoch: 1, identityEpoch: 2 }
const identity = { machineId: '11'.repeat(16), uin: '0', qimei: '' as const }
const loggedIn = { ...identity, uin: '12345' }
const event = (id: number, cmd = reportCommand) => ({ id, cmd, data: 'aabb' })
const signed = (events: unknown[] = []) => ({ value: { sign: 'aa', token: '', extra: 'bb' }, channel_requests: events })
const health = { ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true }
function request(change: Partial<QSignRequest> = {}): QSignRequest {
  return { purpose: 'login', command: 'wtlogin.login', sequence: 1, body: Buffer.from('body'), guid: Buffer.from(identity.machineId, 'hex'), qua: 'linux-fixture', uin: '0', stamp, deadlineAt: performance.now() + 10000, ...change }
}
const roots: string[] = []
const providers: QSignProvider[] = []
function fixture(handler?: (endpoint: string, body: Record<string, unknown>) => unknown | Promise<unknown>, directory?: string) {
  const root = directory ?? mkdtempSync(path.join(tmpdir(), 'qsign-provider-'))
  if (!directory) roots.push(root)
  const calls: { endpoint: string; body: Record<string, unknown> }[] = []
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const endpoint = new URL(String(url)).pathname
    const body = init?.body ? JSON.parse(init.body as string) : {}
    calls.push({ endpoint, body })
    const value = handler ? await handler(endpoint, body) : endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : { ok: true, requests: [] }
    return value instanceof Response ? value : Response.json(value)
  })
  const provider = createQSignProvider(config, { stateDirectory: root, fetch: fetcher })
  providers.push(provider)
  const sendChannel = vi.fn<(request: ChannelSendRequest) => Promise<Buffer>>(async () => Buffer.from('qq-reply'))
  const reportError = vi.fn()
  const controller = new AbortController()
  const init = () => provider.init({ signal: controller.signal, sendChannel, reportError })
  return { provider, root, fetcher, calls, sendChannel, reportError, controller, init }
}
afterEach(async () => {
  for (const provider of providers.splice(0)) await provider.close()
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(root).startsWith('qsign-provider-')) throw new Error('Invalid cleanup root')
    rmSync(root, { recursive: true, force: true })
  }
  vi.useRealTimers()
})

describe('QSign provider lifecycle', () => {
  it.each([401, 403])('releases only its rejected first session before another client starts (%s)', async status => {
    const state = fixture(endpoint => endpoint === '/healthz' ? health : new Response('private-body', { status }))
    await state.init()
    await expect(state.provider.attachConnection(stamp, identity)).rejects.toMatchObject({ code: 'AUTH_REJECTED', details: { endpoint: '/channel/session', httpStatus: status } })
    expect(state.provider.status()).toMatchObject({ phase: 'error', recoveryRequired: false, diagnostics: { leaseHeld: false, lockPresent: false, recoveryRecordPresent: false } })
    expect(readdirSync(state.root)).toEqual([])
    const next = fixture(undefined, state.root)
    await next.init()
    await next.provider.attachConnection(stamp, identity)
    // Closing the rejected client must not remove the new client's records.
    await state.provider.close()
    expect(readdirSync(state.root)).toHaveLength(2)
    await next.provider.close()
    expect(readdirSync(state.root)).toEqual([])
  })

  it('keeps recovery when an established session later rejects authentication', async () => {
    let rejected = false
    const state = fixture(endpoint => endpoint === '/healthz' ? health : rejected ? new Response('', { status: 401 }) : { ok: true, requests: [] })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    rejected = true
    await expect(state.provider.sign(request())).rejects.toMatchObject({ code: 'AUTH_REJECTED' })
    expect(state.provider.status()).toMatchObject({ recoveryRequired: true, phase: 'recovery-required' })
    await state.provider.close()
    expect(readdirSync(state.root)).toEqual([expect.stringMatching(/\.recovery\.json$/)])
  })

  it('does not release a resumed session rejected by the signer', async () => {
    let rejected = false
    const state = fixture(endpoint => endpoint === '/healthz' ? health : rejected ? new Response('', { status: 403 }) : { ok: true, requests: [] })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    state.provider.detachConnection(stamp)
    rejected = true
    await expect(state.provider.attachConnection({ connectionEpoch: 2, identityEpoch: 2 }, identity)).rejects.toMatchObject({ code: 'AUTH_REJECTED' })
    await state.provider.close()
    expect(readdirSync(state.root)).toEqual([expect.stringMatching(/\.recovery\.json$/)])
  })

  it('exposes read-only local checks without paths, identities, API keys or extra HTTP calls', async () => {
    const state = fixture()
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    const before = readdirSync(state.root).map(p => readFileSync(path.join(state.root, p), 'utf8'))
    const calls = state.calls.length
    const status = state.provider.status()
    expect(status.diagnostics).toMatchObject({ apiKeyConfigured: true, deviceKnown: true, leaseHeld: true, lockPresent: true, recoveryRecordPresent: true, directoryPresent: true })
    for (const secret of [config.baseUrl, config.apiKey, state.root, identity.machineId]) expect(JSON.stringify(status)).not.toContain(secret)
    expect(state.calls).toHaveLength(calls)
    expect(readdirSync(state.root).map(p => readFileSync(path.join(state.root, p), 'utf8'))).toEqual(before)
  })

  it('is inert until init and never uses an official token or Native addon', async () => {
    const { provider, fetcher, init, root } = fixture()
    expect(fetcher).not.toHaveBeenCalled()
    expect(readdirSync(root)).toEqual([])
    expect(provider.status()).toMatchObject({ provider: 'qsign', phase: 'idle' })
    await init()
    expect(provider.status().phase).toBe('waiting-connection')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(readdirSync(root)).toEqual([])
  })

  it('forwards bytes and separates packet uin from synchronized remote uin', async () => {
    const { provider, init, calls } = fixture()
    await init()
    await provider.attachConnection(stamp, identity)
    expect(await provider.sign(request({ uin: '12345' }))).toEqual({ sign: Buffer.from('aa', 'hex'), token: Buffer.alloc(0), extra: Buffer.from('bb', 'hex') })
    expect(calls.find(call => call.endpoint === '/sign')!.body.uin).toBe('0')
    expect(provider.status().phase).toBe('prelogin')
  })

  it('handles reentrant signing, deferred batches, identity transition and chained callbacks', async () => {
    let reportProduced = false
    const state = fixture((endpoint, body) => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/channel/session') return { ok: true, requests: body.uin === '0' ? [event(1, establishCommand), event(2)] : [event(5)] }
      if (endpoint === '/sign') {
        if (body.cmd === 'wtlogin.login' && !reportProduced) { reportProduced = true; return signed([event(3)]) }
        return signed()
      }
      if (endpoint === '/channel/complete') return { ok: true, requests: body.id === 3 ? [event(4)] : [] }
      return { ok: true, requests: [] }
    })
    const { provider, sendChannel, init, calls } = state
    sendChannel.mockImplementation(async channel => {
      const signature = await provider.sign(request({ purpose: 'channel', command: channel.command, body: channel.body, stamp: channel.stamp, deadlineAt: channel.deadlineAt, uin: '12345' }))
      expect(signature?.sign.toString('hex')).toBe('aa')
      return Buffer.from('channel-response')
    })
    await init()
    await provider.attachConnection(stamp, identity)
    expect(sendChannel).not.toHaveBeenCalled()
    expect(provider.status().channelPending).toBe(2)
    await provider.sign(request())
    const firstBarrier = provider.beforeRegister(registeredStamp, loggedIn)
    expect(provider.beforeRegister(registeredStamp, loggedIn)).toBe(firstBarrier)
    await firstBarrier
    expect(provider.status()).toMatchObject({ phase: 'registering', channelPending: 0, recoveryRequired: false })
    expect(sendChannel).toHaveBeenCalledTimes(5)
    expect(sendChannel.mock.calls.find(([channel]) => channel.command === establishCommand)![0]).toMatchObject({ protocol: 12, encryption: 'd2', stamp })
    expect(sendChannel.mock.calls.some(([channel]) => channel.protocol === 13)).toBe(true)
    expect(calls.find(call => call.endpoint === '/channel/complete' && call.body.id === 1)!.body).toMatchObject({ ok: true, wait_ms: 100 })
    expect(calls.filter(call => call.endpoint === '/channel/complete')).toHaveLength(5)
    expect(calls.filter(call => call.endpoint === '/channel/session').map(call => call.body.uin)).toEqual(['0', '12345'])
    provider.markOnline(registeredStamp)
    await provider.sign(request({ purpose: 'business', stamp: registeredStamp, uin: '12345' }))
    expect(calls.at(-1)!.body.uin).toBe('12345')
    await provider.close()
    expect(calls.some(call => call.endpoint === '/channel/close')).toBe(false)
    expect(readdirSync(state.root)).toEqual([])
  })

  it('rejects business and registration requests before admission', async () => {
    const { provider, init, calls } = fixture()
    await init()
    await provider.attachConnection(stamp, identity)
    await expect(provider.sign(request({ purpose: 'business' }))).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await expect(provider.sign(request({ purpose: 'registration' }))).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(calls.filter(call => call.endpoint === '/sign')).toHaveLength(0)
  })

  it.each([{ sequence: -1 }, { sequence: 0x80000000 }, { sequence: 1.5 }, { guid: Buffer.alloc(16) }, { uin: '4294967296' }, { body: Buffer.alloc(1048577) }, { command: 'bad command' }, { deadlineAt: Infinity }])('rejects invalid input before dispatch', async change => {
    const { provider, init, calls } = fixture()
    await init()
    await provider.attachConnection(stamp, identity)
    await expect(provider.sign(request(change))).rejects.toMatchObject({ code: 'CONFIG_INVALID', retry: 'safe-before-dispatch' })
    expect(calls.filter(call => call.endpoint === '/sign')).toHaveLength(0)
    expect(provider.status().recoveryRequired).toBe(false)
  })

  it('persists uncertain outcomes across close and refuses reuse', async () => {
    const { provider, init, root, calls, reportError } = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? { value: { sign: 'xx', token: '', extra: '' }, channel_requests: [] } : { ok: true, requests: [] })
    await init()
    await provider.attachConnection(stamp, identity)
    await expect(provider.sign(request())).rejects.toMatchObject({ retry: 'operator-recovery' })
    expect(provider.status()).toMatchObject({ phase: 'recovery-required', recoveryRequired: true })
    expect(reportError).toHaveBeenCalledTimes(1)
    await provider.close()
    const files = readdirSync(root)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/\.recovery\.json$/)
    expect(readFileSync(path.join(root, files[0]), 'utf8')).not.toContain('fixture-secret')
    const next = fixture(undefined, root)
    await next.init()
    await expect(next.provider.attachConnection({ connectionEpoch: 2, identityEpoch: 2 }, identity)).rejects.toMatchObject({ code: 'RECOVERY_RECORD_PRESENT' })
    expect(next.calls.some(call => call.endpoint === '/channel/session')).toBe(false)
    expect(calls.some(call => call.endpoint === '/channel/close')).toBe(false)
  })

  it('cancels an in-flight POST on disconnect and drops late events', async () => {
    const gate = Promise.withResolvers<unknown>()
    const { provider, init, calls, sendChannel } = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? gate.promise : { ok: true, requests: [] })
    await init()
    await provider.attachConnection(stamp, identity)
    const signing = expect(provider.sign(request())).rejects.toMatchObject({ retry: 'operator-recovery' })
    await vi.waitFor(() => expect(calls.some(call => call.endpoint === '/sign')).toBe(true))
    provider.detachConnection(stamp)
    gate.resolve(signed([event(1)]))
    await signing
    expect(provider.status().recoveryRequired).toBe(true)
    expect(sendChannel).not.toHaveBeenCalled()
    expect(calls.filter(call => call.endpoint === '/channel/complete')).toHaveLength(0)
  })

  it('supports quiescent reconnect and ignores old disconnect callbacks', async () => {
    const { provider, init, calls } = fixture()
    await init()
    await provider.attachConnection(stamp, identity)
    await provider.beforeRegister(registeredStamp, loggedIn)
    provider.markOnline(registeredStamp)
    provider.detachConnection(registeredStamp)
    expect(provider.status().phase).toBe('suspended')
    await expect(provider.attachConnection(stamp, identity)).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    const nextStamp = { connectionEpoch: 2, identityEpoch: 3 }
    await provider.attachConnection(nextStamp, loggedIn)
    await provider.beforeRegister(nextStamp, loggedIn)
    provider.markOnline(nextStamp)
    provider.detachConnection(registeredStamp)
    expect(provider.status().phase).toBe('online')
    await expect(provider.sign(request())).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(calls.filter(call => call.endpoint === '/channel/session')).toHaveLength(3)
  })

  it('polls only after registration and never overlaps slow polls', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<unknown>()
    let holdPoll = false
    const { provider, init, calls } = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : endpoint === '/channel/poll' && holdPoll ? gate.promise : { ok: true, requests: [] })
    await init()
    await provider.attachConnection(stamp, identity)
    await vi.advanceTimersByTimeAsync(30000)
    expect(calls.filter(call => call.endpoint === '/channel/poll')).toHaveLength(0)
    await provider.beforeRegister(registeredStamp, loggedIn)
    holdPoll = true
    provider.markOnline(registeredStamp)
    await vi.advanceTimersByTimeAsync(15000)
    expect(calls.filter(call => call.endpoint === '/channel/poll')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls.filter(call => call.endpoint === '/channel/poll')).toHaveLength(2)
    gate.resolve({ ok: true, requests: [] })
    await vi.advanceTimersByTimeAsync(0)
    await provider.close()
    await vi.advanceTimersByTimeAsync(60000)
    expect(calls.filter(call => call.endpoint === '/channel/poll')).toHaveLength(2)
  })

  it('keeps the same connection across temporary health and poll connection failures, resetting the count on success', async () => {
    vi.useFakeTimers()
    let failedEndpoint = ''
    const { init, provider, calls, reportError, sendChannel } = fixture(endpoint => {
      if (endpoint === failedEndpoint) {
        if (endpoint === '/healthz') return new Response('', { status: 503 })
        throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { syscall: 'connect', code: 'ECONNREFUSED' }) })
      }
      if (endpoint === '/healthz') return health
      return { ok: true, requests: endpoint === '/channel/poll' && failedEndpoint === 'restored' ? [event(22)] : [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    for (const endpoint of ['/healthz', '/channel/poll']) {
      failedEndpoint = endpoint
      const start = calls.length
      await vi.advanceTimersByTimeAsync(limits.pollIntervalMs * (limits.pollFailureLimit - 1))
      expect(provider.status()).toMatchObject({ phase: 'online', recoveryRequired: false, lastError: { code: 'HTTP_UNAVAILABLE' } })
      expect(calls.slice(start).filter(c => c.endpoint === '/channel/poll')).toHaveLength(endpoint === '/healthz' ? 0 : limits.pollFailureLimit - 1)
      failedEndpoint = 'restored'
      await vi.advanceTimersByTimeAsync(limits.pollIntervalMs)
      expect(provider.status().lastError).toBeUndefined()
    }
    expect(sendChannel).toHaveBeenCalledOnce()
    expect(calls.filter(c => c.endpoint === '/channel/complete')).toHaveLength(1)
    expect(calls.filter(c => c.endpoint === '/channel/session')).toHaveLength(1)
    expect(reportError).not.toHaveBeenCalled()
  })

  it('does not interrupt a pending callback at the probe failure limit', async () => {
    vi.useFakeTimers()
    let offline = false
    const gate = Promise.withResolvers<Buffer>()
    const { init, provider, calls, sendChannel, reportError } = fixture(endpoint => {
      if (endpoint === '/healthz') return offline ? new Response('', { status: 503 }) : health
      return endpoint === '/sign' ? signed([event(23)]) : { ok: true, requests: [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    offline = true
    await vi.advanceTimersByTimeAsync(limits.pollIntervalMs * limits.pollFailureLimit - 1000)
    sendChannel.mockReturnValueOnce(gate.promise)
    await provider.sign(request({ purpose: 'business' }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(provider.status()).toMatchObject({ phase: 'online', channelPending: 1, recoveryRequired: false })
    offline = false
    gate.resolve(Buffer.from('reply'))
    await vi.advanceTimersByTimeAsync(limits.pollIntervalMs)
    expect(calls.filter(c => c.endpoint === '/channel/complete')).toHaveLength(1)
    expect(provider.status()).toMatchObject({ phase: 'online', channelPending: 0, recoveryRequired: false })
    expect(provider.status().lastError).toBeUndefined()
    expect(reportError).not.toHaveBeenCalled()
  })

  it.each([401, 502])('does not retry an online poll that returned HTTP %s', async status => {
    vi.useFakeTimers()
    let online = false
    const { init, provider, calls, reportError } = fixture(endpoint => {
      if (online && endpoint === '/channel/poll') return new Response('', { status })
      return endpoint === '/healthz' ? health : { ok: true, requests: [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    online = true
    await vi.advanceTimersByTimeAsync(limits.pollIntervalMs * 2)
    expect(provider.status()).toMatchObject({ phase: 'recovery-required', lastError: { details: { endpoint: '/channel/poll', httpStatus: status } } })
    expect(calls.filter(c => c.endpoint === '/channel/poll')).toHaveLength(2)
    expect(reportError).toHaveBeenCalledOnce()
  })

  it('suspends after consecutive offline probes and waits for a healthy signer before resuming', async () => {
    vi.useFakeTimers()
    let offline = false
    const { init, provider, calls, reportError, root } = fixture(endpoint => {
      if (offline) throw new TypeError('fetch failed')
      return endpoint === '/healthz' ? health : { ok: true, requests: [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    offline = true
    const start = calls.length
    await vi.advanceTimersByTimeAsync(limits.pollIntervalMs * limits.pollFailureLimit)
    expect(provider.status()).toMatchObject({ phase: 'suspended', recoveryRequired: false, lastError: { code: 'HTTP_UNAVAILABLE' } })
    expect(reportError).toHaveBeenCalledOnce()
    expect(readdirSync(root)).toHaveLength(2)
    await expect(provider.attachConnection({ connectionEpoch: 2, identityEpoch: 2 }, loggedIn)).rejects.toMatchObject({ code: 'HTTP_UNAVAILABLE' })
    expect(calls.slice(start).map(c => c.endpoint)).toEqual(Array(limits.pollFailureLimit + 1).fill('/healthz'))
    offline = false
    const next = { connectionEpoch: 3, identityEpoch: 3 }
    await provider.attachConnection(next, loggedIn)
    await provider.beforeRegister(next, loggedIn)
    provider.markOnline(next)
    expect(provider.status()).toMatchObject({ phase: 'online', recoveryRequired: false })
    expect(provider.status().lastError).toBeUndefined()
    await provider.close()
    expect(readdirSync(root)).toEqual([])
  })

  it('retires an in-flight read-only check on QQ disconnect without dispatching stale work', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<unknown>()
    let holding = false
    const { provider, calls, init } = fixture(endpoint => holding ? gate.promise : endpoint === '/healthz' ? health : { ok: true, requests: [] })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    holding = true
    await vi.advanceTimersByTimeAsync(15000)
    expect(calls.at(-1)?.endpoint).toBe('/healthz')
    const late = expect(provider.sign(request({ purpose: 'business' }))).rejects.toBeInstanceOf(Error)
    provider.detachConnection(stamp)
    expect(provider.status()).toMatchObject({ phase: 'suspended', recoveryRequired: false })
    holding = false
    const next = { connectionEpoch: 2, identityEpoch: 2 }
    await provider.attachConnection(next, loggedIn)
    await provider.beforeRegister(next, loggedIn)
    provider.markOnline(next)
    gate.resolve(health)
    await vi.advanceTimersByTimeAsync(1)
    await late
    expect(calls.filter(c => c.endpoint === '/channel/poll')).toHaveLength(2)
    expect(calls.some(c => c.endpoint === '/sign')).toBe(false)
    expect(provider.status().phase).toBe('online')
  })

  it('keeps recovery protection if the reply to an online poll was lost after dispatch', async () => {
    vi.useFakeTimers()
    let drop = false
    const { provider, calls, init } = fixture(endpoint => {
      if (drop && endpoint === '/channel/poll') throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET', syscall: 'read' }) })
      return endpoint === '/healthz' ? health : { ok: true, requests: [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    drop = true
    await vi.advanceTimersByTimeAsync(60000)
    expect(provider.status()).toMatchObject({ phase: 'recovery-required', recoveryRequired: true })
    await expect(provider.attachConnection({ connectionEpoch: 2, identityEpoch: 2 }, loggedIn)).rejects.toMatchObject({ retry: 'operator-recovery' })
    expect(calls.filter(c => c.endpoint === '/channel/poll')).toHaveLength(2)
  })

  it.each([false, true])('waits for the old socket’s poll, late callbacks present: %s', async hasCallbacks => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<unknown>()
    let delayed = false
    const { provider, init, calls, sendChannel } = fixture(endpoint => {
      if (delayed && endpoint === '/channel/poll') return gate.promise
      return endpoint === '/healthz' ? health : { ok: true, requests: [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    delayed = true
    await vi.advanceTimersByTimeAsync(15000)
    expect(calls.at(-1)?.endpoint).toBe('/channel/poll')
    provider.detachConnection(stamp)
    const next = { connectionEpoch: 2, identityEpoch: 2 }
    await expect(provider.attachConnection(next, loggedIn)).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    gate.resolve({ ok: true, requests: hasCallbacks ? [event(21)] : [] })
    await vi.advanceTimersByTimeAsync(1)
    expect(sendChannel).not.toHaveBeenCalled()
    expect(calls.filter(c => c.endpoint === '/channel/poll')).toHaveLength(2)
    if (hasCallbacks) {
      expect(provider.status().recoveryRequired).toBe(true)
      await expect(provider.attachConnection(next, loggedIn)).rejects.toMatchObject({ retry: 'operator-recovery' })
    } else {
      expect(provider.status()).toMatchObject({ phase: 'suspended', recoveryRequired: false })
      await provider.attachConnection(next, loggedIn)
    }
  })

  it('never uses a late business signature, but allows reconnect after a complete empty batch', async () => {
    const gate = Promise.withResolvers<unknown>()
    const { provider, init, calls } = fixture(endpoint => endpoint === '/healthz' ? health
      : endpoint === '/sign' ? gate.promise : { ok: true, requests: [] })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    const late = expect(provider.sign(request({ purpose: 'business' }))).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await vi.waitFor(() => expect(calls.at(-1)?.endpoint).toBe('/sign'))
    provider.detachConnection(stamp)
    gate.resolve(signed())
    await late
    expect(provider.status()).toMatchObject({ phase: 'suspended', recoveryRequired: false })
    await provider.attachConnection({ connectionEpoch: 2, identityEpoch: 2 }, loggedIn)
    expect(calls.filter(c => c.endpoint === '/sign')).toHaveLength(1)
  })

  it('protects the device when the old poll never replies after the QQ socket closes', async () => {
    vi.useFakeTimers()
    let delayed = false
    const { provider, init, root } = fixture(endpoint => {
      if (delayed && endpoint === '/channel/poll') return new Promise(() => {})
      return endpoint === '/healthz' ? health : { ok: true, requests: [] }
    })
    await init()
    await provider.attachConnection(stamp, loggedIn)
    await provider.beforeRegister(stamp, loggedIn)
    provider.markOnline(stamp)
    delayed = true
    await vi.advanceTimersByTimeAsync(15000)
    provider.detachConnection(stamp)
    await vi.advanceTimersByTimeAsync(10001)
    expect(provider.status()).toMatchObject({ phase: 'recovery-required', recoveryRequired: true })
    await provider.close()
    expect(readdirSync(root)).toEqual([expect.stringMatching(/\.recovery\.json$/)])
  })

  it('completes a failed channel once and refuses registration without leaking error text', async () => {
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session' ? { ok: true, requests: [event(1, establishCommand)] } : { ok: true, requests: [] })
    state.sendChannel.mockRejectedValueOnce(new Error('fixture-secret from QQ'))
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    await expect(state.provider.beforeRegister(registeredStamp, loggedIn)).rejects.toMatchObject({ retry: 'operator-recovery' })
    expect(state.calls.filter(call => call.endpoint === '/channel/complete')).toHaveLength(1)
    expect(state.calls.find(call => call.endpoint === '/channel/complete')!.body).toMatchObject({ ok: false, error: 'CHANNEL_FAILED', data: '' })
    expect(JSON.stringify(state.provider.status())).not.toContain('fixture-secret')
    expect(() => state.provider.markOnline(registeredStamp)).toThrow()
  })

  it('keeps status snapshots independent and handles context cancellation', async () => {
    const state = fixture(endpoint => endpoint === '/healthz' ? health : new Response('not JSON', { status: 500 }))
    await state.init()
    await expect(state.provider.attachConnection(stamp, identity)).rejects.toThrow()
    const status = state.provider.status()
    Object.assign(status.lastError!, { message: 'mutated externally' })
    expect(state.provider.status().lastError?.message).not.toBe('mutated externally')
    state.controller.abort()
    expect(state.provider.status().phase).toBe('closed')
  })

  it('retains a recovery marker when closing with an unfinished callback', async () => {
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session' ? { ok: true, requests: [event(1, establishCommand)] } : { ok: true, requests: [] })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    await state.provider.close()
    expect(state.provider.status()).toMatchObject({ phase: 'closed', recoveryRequired: true })
    expect(readdirSync(state.root)).toHaveLength(1)
    expect(state.calls.some(call => call.endpoint === '/channel/close')).toBe(false)
  })

  it('settles unsent prelogin callbacks exactly once before normal shutdown and can reuse the same device', async () => {
    const state = fixture((endpoint, body) => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/channel/session') return { ok: true, requests: [event(1, establishCommand), event(2)] }
      return { ok: true, requests: body.id === 1 ? [event(2), event(3, establishCommand)] : [] }
    })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    expect(state.provider.status().channelPending).toBe(2)
    await Promise.all([state.provider.prepareShutdown(), state.provider.prepareShutdown()])
    state.provider.detachConnection(stamp)
    await state.provider.close()
    expect(state.provider.status()).toMatchObject({ phase: 'closed', recoveryRequired: false, channelPending: 0 })
    expect(state.sendChannel).not.toHaveBeenCalled()
    const completions = state.calls.filter(call => call.endpoint === '/channel/complete')
    expect(completions.map(call => call.body.id).sort()).toEqual([1, 2, 3])
    for (const call of completions) expect(call.body).toMatchObject({ ok: false, data: '', error: 'CHANNEL_FAILED' })
    expect(state.calls.some(call => call.endpoint === '/channel/close')).toBe(false)
    expect(readdirSync(state.root)).toEqual([])
    const next = fixture(undefined, state.root)
    await next.init()
    await next.provider.attachConnection(stamp, identity)
    expect(next.provider.status().phase).toBe('prelogin')
  })

  it('blocks new requests while settling a late HTTP result and its prelogin callbacks', async () => {
    const gate = Promise.withResolvers<unknown>()
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? gate.promise : { ok: true, requests: [] })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    const inflight = state.provider.sign(request())
    await vi.waitFor(() => expect(state.calls.at(-1)?.endpoint).toBe('/sign'))
    const done = state.provider.prepareShutdown()
    await expect(state.provider.sign(request())).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await expect(state.provider.beforeRegister(registeredStamp, loggedIn)).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    gate.resolve(signed([event(4, establishCommand)]))
    await inflight
    await done
    state.provider.detachConnection(stamp)
    await state.provider.close()
    expect(state.calls.filter(c => c.endpoint === '/channel/complete')).toHaveLength(1)
    expect(state.sendChannel).not.toHaveBeenCalled()
    expect(readdirSync(state.root)).toEqual([])
  })

  it('finishes an already dispatched channel with its actual reply during shutdown', async () => {
    const gate = Promise.withResolvers<Buffer>()
    const state = fixture(endpoint => endpoint === '/healthz' ? health : { ok: true, requests: endpoint === '/channel/session' ? [event(11)] : [] })
    state.sendChannel.mockReturnValueOnce(gate.promise)
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    await vi.waitFor(() => expect(state.sendChannel).toHaveBeenCalledOnce())
    const done = state.provider.prepareShutdown()
    gate.resolve(Buffer.from('response'))
    await done
    state.provider.detachConnection(stamp)
    await state.provider.close()
    const completed = state.calls.filter(c => c.endpoint === '/channel/complete')
    expect(completed).toHaveLength(1)
    expect(completed[0].body).toMatchObject({ id: 11, ok: true, data: Buffer.from('response').toString('hex') })
    expect(readdirSync(state.root)).toEqual([])
  })

  it('preserves recovery on an uncertain cancellation response without retrying', async () => {
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session'
      ? { ok: true, requests: [event(5, establishCommand)] } : new Response('failure', { status: 503 }))
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    await state.provider.prepareShutdown()
    state.provider.detachConnection(stamp)
    await state.provider.close()
    expect(state.provider.status().recoveryRequired).toBe(true)
    expect(state.calls.filter(c => c.endpoint === '/channel/complete')).toHaveLength(1)
    expect(readdirSync(state.root)).toEqual([expect.stringMatching(/\.recovery\.json$/)])
    const next = fixture(undefined, state.root)
    await next.init()
    await expect(next.provider.attachConnection(stamp, identity)).rejects.toMatchObject({ code: 'RECOVERY_RECORD_PRESENT' })
  })

  it('bounds shutdown even when the signer never replies, keeping the marker', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<unknown>()
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session'
      ? { ok: true, requests: [event(9, establishCommand)] } : gate.promise)
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    const done = state.provider.prepareShutdown()
    await vi.advanceTimersByTimeAsync(2100)
    await done
    await state.provider.close()
    gate.resolve({ ok: true, requests: [] })
    await vi.advanceTimersByTimeAsync(1)
    expect(state.provider.status().recoveryRequired).toBe(true)
    expect(readdirSync(state.root)).toHaveLength(1)
    expect(state.calls.filter(c => c.endpoint === '/channel/complete')).toHaveLength(1)
  })

  it('refuses another live owner even with a different API key', async () => {
    const first = fixture()
    await first.init()
    await first.provider.attachConnection(stamp, identity)
    const other = createQSignProvider({ ...config, apiKey: 'another-key' }, { stateDirectory: first.root, fetch: first.fetcher })
    providers.push(other)
    await other.init({ signal: new AbortController().signal, sendChannel: first.sendChannel, reportError: () => {} })
    await expect(other.attachConnection(stamp, identity)).rejects.toMatchObject({ code: 'DEVICE_IN_USE' })
    expect(first.calls.filter(call => call.endpoint === '/channel/session')).toHaveLength(1)
    expect(first.provider.status().phase).toBe('prelogin')
  })

  it('bounds the registration barrier when the QQ callback hangs', async () => {
    vi.useFakeTimers()
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session' ? { ok: true, requests: [event(1, establishCommand)] } : { ok: true, requests: [] })
    state.sendChannel.mockImplementation(() => new Promise(() => {}))
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    const rejected = expect(state.provider.beforeRegister(registeredStamp, loggedIn)).rejects.toMatchObject({ retry: 'operator-recovery' })
    await vi.advanceTimersByTimeAsync(30001)
    await rejected
    expect(state.provider.status().recoveryRequired).toBe(true)
    expect(state.calls.filter(call => call.endpoint === '/channel/complete')).toHaveLength(1)
  })

  it('does not retry a lost completion response or mark the provider online', async () => {
    const state = fixture(endpoint => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/channel/session') return { ok: true, requests: [event(1, establishCommand)] }
      if (endpoint === '/channel/complete') throw new Error('connection lost fixture-secret')
      return { ok: true, requests: [] }
    })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    await expect(state.provider.beforeRegister(registeredStamp, loggedIn)).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    expect(state.calls.filter(call => call.endpoint === '/channel/complete')).toHaveLength(1)
    expect(state.provider.status().phase).toBe('recovery-required')
    expect(JSON.stringify(state.provider.status())).not.toContain('fixture-secret')
  })

  it('leaves a missing worker during completion to managed recovery without replaying the callback', async () => {
    const state = fixture(endpoint => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/channel/session') return { ok: true, requests: [event(1, establishCommand)] }
      if (endpoint === '/channel/complete') return Response.json({ error: 'session not found' }, { status: 404 })
      return { ok: true, requests: [] }
    })
    await state.init()
    await state.provider.attachConnection(stamp, identity)
    await expect(state.provider.beforeRegister(registeredStamp, loggedIn)).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    expect(state.provider.status()).toMatchObject({
      phase: 'recovery-required', lastError: { details: { endpoint: '/channel/complete', httpStatus: 404 } },
    })
    expect(state.calls.map(c => c.endpoint)).toEqual(['/healthz', '/channel/session', '/channel/complete'])
    expect(state.sendChannel).toHaveBeenCalledOnce()
  })

  it('refuses direct account changes and stale identity transitions', async () => {
    const state = fixture()
    await state.init()
    await state.provider.attachConnection(stamp, loggedIn)
    await expect(state.provider.beforeRegister(registeredStamp, { ...loggedIn, uin: '54321' })).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await expect(state.provider.beforeRegister({ ...stamp, identityEpoch: 0 }, loggedIn)).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(state.calls.filter(call => call.endpoint === '/channel/session')).toHaveLength(1)
  })

  it('blocks sign and registration until initial identity synchronization finishes', async () => {
    const gate = Promise.withResolvers<unknown>()
    const state = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session' ? gate.promise : signed())
    await state.init()
    const attaching = state.provider.attachConnection(stamp, identity)
    await expect(state.provider.sign(request())).rejects.toMatchObject({ code: 'STALE_CONTEXT', retry: 'safe-before-dispatch' })
    await expect(state.provider.beforeRegister(registeredStamp, loggedIn)).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(state.calls.some(call => call.endpoint === '/sign')).toBe(false)
    gate.resolve({ ok: true, requests: [] })
    await attaching
    await state.provider.sign(request())
    expect(state.calls.filter(call => call.endpoint === '/sign')).toHaveLength(1)
  })

  it('rejects late initialization after close and does not acquire device ownership', async () => {
    const gate = Promise.withResolvers<unknown>()
    const state = fixture(() => gate.promise)
    const initialized = expect(state.init()).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await vi.waitFor(() => expect(state.fetcher).toHaveBeenCalledTimes(1))
    await state.provider.close()
    gate.resolve(health)
    await initialized
    expect(state.provider.status().phase).toBe('closed')
    expect(readdirSync(state.root)).toEqual([])
  })
})
