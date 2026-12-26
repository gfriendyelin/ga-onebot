import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChannelManager } from '../../../src/qqProtocol/direct-lib/qsign/channel-manager'
import { establishCommand, reportCommand } from '../../../src/qqProtocol/direct-lib/qsign/types'
import { limits } from '../../../src/qqProtocol/direct-lib/qsign/config'
import type { ChannelSendRequest } from '../../../src/qqProtocol/direct-lib/signing/types'

const stamp = { connectionEpoch: 1, identityEpoch: 1 }
const event = (id: number, command = reportCommand) => ({ id, command, body: Buffer.from([id % 256]) })
const managers: ReturnType<typeof createChannelManager>[] = []
function manager(authenticated = false) {
  const send = vi.fn<(request: ChannelSendRequest) => Promise<Buffer>>(async () => Buffer.from('reply'))
  const complete = vi.fn<Parameters<typeof createChannelManager>[0]['complete']>(async () => [])
  const fail = vi.fn()
  const instance = createChannelManager({ stamp, authenticated, send, complete, fail, now: () => Date.now() })
  managers.push(instance)
  return { instance, send, complete, fail }
}
afterEach(() => { for (const instance of managers.splice(0)) instance.close(); vi.useRealTimers() })

describe('QSign channel scheduler', () => {
  it('defers an entire unauthenticated batch containing a key exchange, then releases it with D2', async () => {
    const { instance, send, complete } = manager()
    instance.enqueue([event(1, establishCommand), event(2)])
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(instance.pending).toBe(2)
    instance.authenticate(Date.now() + 10000)
    await instance.drain(Date.now() + 10000)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls.every(([request]) => request.protocol === 12 && request.encryption === 'd2')).toBe(true)
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it('sends an independent prelogin report using protocol13 and empty encryption', async () => {
    const { instance, send } = manager()
    instance.enqueue([event(1)])
    await instance.drain(Date.now() + 10000)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ protocol: 13, encryption: 'empty', stamp }))
  })

  it('deduplicates active and completed IDs while rejecting changed content atomically', async () => {
    const { instance, send, complete } = manager(true)
    const gate = Promise.withResolvers<Buffer>()
    send.mockImplementationOnce(() => gate.promise)
    instance.enqueue([event(1), event(1)])
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    instance.enqueue([event(1)])
    expect(() => instance.enqueue([event(2), { ...event(1), body: Buffer.from('different') }])).toThrow('identifier conflict')
    expect(instance.pending).toBe(1)
    gate.resolve(Buffer.from('reply'))
    await instance.drain(Date.now() + 10000)
    instance.enqueue([event(1)])
    await instance.drain(Date.now() + 10000)
    expect(send).toHaveBeenCalledTimes(1)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('limits active exchanges to four and progresses callback-generated events', async () => {
    const { instance, send, complete } = manager(true)
    const gate = Promise.withResolvers<Buffer>()
    send.mockImplementation(() => gate.promise)
    complete.mockImplementationOnce(async () => [event(7)])
    instance.enqueue(Array.from({ length: 6 }, (_, index) => event(index + 1)))
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4))
    gate.resolve(Buffer.from('reply'))
    await instance.drain(Date.now() + 10000)
    expect(send).toHaveBeenCalledTimes(7)
    expect(complete).toHaveBeenCalledTimes(7)
  })

  it('does not forward an unknown command to QQ and reports failure only once', async () => {
    const { instance, send, complete, fail } = manager(true)
    instance.enqueue([event(1, 'trpc.unknown.Command')])
    await expect(instance.drain(Date.now() + 10000)).rejects.toMatchObject({ code: 'CHANNEL_FAILED' })
    expect(send).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 1 }), null, expect.any(Number), expect.any(AbortSignal))
    expect(fail).toHaveBeenCalledTimes(1)
  })

  it('completes QQ failures once and does not send returned events after failure', async () => {
    const { instance, send, complete, fail } = manager(true)
    send.mockRejectedValueOnce(new Error('sensitive QQ error'))
    complete.mockImplementationOnce(async () => [event(2)])
    instance.enqueue([event(1)])
    await expect(instance.drain(Date.now() + 10000)).rejects.toMatchObject({ code: 'CHANNEL_FAILED', message: expect.stringContaining('QSign channel exchange failed'), details: { operation: 'SEND_FAILED' } })
    expect(send).toHaveBeenCalledTimes(1)
    expect(complete).toHaveBeenCalledTimes(1)
    expect(fail).toHaveBeenCalledTimes(1)
  })

  it('bounds a hung QQ exchange and performs one failure callback', async () => {
    vi.useFakeTimers()
    const { instance, send, complete } = manager(true)
    send.mockImplementation(() => new Promise(() => {}))
    instance.enqueue([event(1)])
    const rejected = expect(instance.drain(Date.now() + 30000)).rejects.toMatchObject({ code: 'CHANNEL_FAILED' })
    await vi.advanceTimersByTimeAsync(limits.channelTimeoutMs + 1)
    await rejected
    expect(complete).toHaveBeenCalledTimes(1)
    expect(complete.mock.calls[0][1]).toBeNull()
  })

  it('drops a late QQ response after close without completing a stale event', async () => {
    const { instance, send, complete } = manager(true)
    const gate = Promise.withResolvers<Buffer>()
    send.mockImplementation(() => gate.promise)
    instance.enqueue([event(1)])
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    instance.close()
    gate.resolve(Buffer.from('late'))
    await expect(instance.drain(Date.now() + 10000)).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(complete).not.toHaveBeenCalled()
  })

  it('rejects overflow atomically and counts only distinct pending IDs', () => {
    const { instance } = manager()
    const batch = Array.from({ length: limits.channelPending }, (_, index) => event(index + 1, establishCommand))
    const extra = event(batch.length + 1)
    expect(() => instance.enqueue([...batch, extra])).toThrow('capacity')
    expect(instance.pending).toBe(0)
    instance.enqueue(batch)
    instance.enqueue(batch)
    expect(() => instance.enqueue([extra])).toThrow('capacity')
    expect(instance.pending).toBe(limits.channelPending)
    expect(instance.deferred).toBe(limits.channelPending)
  })

  it('releases capacity before accepting callbacks from a full queue', async () => {
    const { instance, send, complete } = manager(true)
    complete.mockImplementationOnce(async () => [event(1), event(limits.channelPending + 1)])
    instance.enqueue(Array.from({ length: limits.channelPending }, (_, index) => event(index + 1)))
    await instance.drain(Date.now() + 10000)
    expect(send).toHaveBeenCalledTimes(limits.channelPending + 1)
    expect(instance.pending).toBe(0)
  })

  it('keeps processing after 5,000 completions and deduplicates the full recent history', async () => {
    const { instance, send, complete, fail } = manager(true)
    const count = limits.channelHistory + 1024
    for (let offset = 0; offset < count; offset += limits.channelPending) {
      const length = Math.min(limits.channelPending, count - offset)
      instance.enqueue(Array.from({ length }, (_, index) => event(offset + index + 1)))
      await instance.drain(Date.now() + 10000)
      expect(instance.pending).toBe(0)
    }
    const oldest = count - limits.channelHistory + 1
    instance.enqueue([event(oldest), event(count)])
    expect(() => instance.enqueue([event(count + 1), event(oldest, establishCommand)])).toThrow('identifier conflict')
    expect(() => instance.enqueue([event(count + 1), event(oldest - 1)])).toThrow('outside replay window')
    expect(() => instance.enqueue([event(1)])).toThrow('outside replay window')
    expect(instance.pending).toBe(0)
    expect(send).toHaveBeenCalledTimes(count)
    expect(complete).toHaveBeenCalledTimes(count)
    expect(fail).not.toHaveBeenCalled()
  })

  it('retains an older active ID while newer callbacks roll the history', async () => {
    const { instance, send, complete } = manager(true)
    const gate = Promise.withResolvers<Buffer>()
    send.mockImplementationOnce(() => gate.promise)
    const last = limits.channelHistory + 2
    complete.mockImplementation(async ({ id }) => id > 1 && id < last ? [event(id + 1)] : [])
    instance.enqueue([event(1), event(2)])
    await vi.waitFor(() => expect(instance.pending).toBe(1))
    instance.enqueue([event(1)])
    expect(() => instance.enqueue([event(1, establishCommand)])).toThrow('identifier conflict')
    expect(() => instance.enqueue([event(2)])).toThrow('outside replay window')
    gate.resolve(Buffer.from('reply'))
    await instance.drain(Date.now() + 10000)
    expect(() => instance.enqueue([event(1)])).toThrow('outside replay window')
    expect(send).toHaveBeenCalledTimes(last)
  })
})
