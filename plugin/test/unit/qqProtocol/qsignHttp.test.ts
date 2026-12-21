import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { normalizeQSignConfig, QSIGN_RUNTIME, limits } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { createQSignHttpClient } from '../../../src/qqProtocol/direct-lib/qsign/http-client'
import { reportCommand } from '../../../src/qqProtocol/direct-lib/qsign/types'

const config = { baseUrl: 'http://127.0.0.1:18080', apiKey: 'fixture-secret', runtime: QSIGN_RUNTIME }
const identity = { machineId: '11'.repeat(16), uin: '0', qimei: '' as const }
const signed = (events: unknown[] = []) => ({ value: { sign: 'aabb', token: '', extra: 'cc' }, channel_requests: events })
const response = (body: unknown, status = 200) => Response.json(body, { status })
const clients: ReturnType<typeof createQSignHttpClient>[] = []
function client(fetcher: typeof fetch, extra: { requestTimeoutMs?: number } = {}, now?: () => number) {
  const instance = createQSignHttpClient({ ...config, ...extra }, { fetch: fetcher, now })
  clients.push(instance)
  return instance
}
afterEach(() => { for (const instance of clients.splice(0)) instance.close(); vi.useRealTimers() })

describe('QSign configuration', () => {
  it('canonicalizes the root URL and preserves a deliberately empty API key', () => {
    expect(normalizeQSignConfig({ ...config, baseUrl: 'HTTP://LOCALHOST:80/', apiKey: '' })).toMatchObject({ baseUrl: 'http://localhost', apiKey: '', requestTimeoutMs: 10000 })
  })

  it.each([
    'file:///tmp/qsign', 'http://user:pass@localhost', 'http://localhost/sign', 'http://localhost/a/..',
    'http://localhost?', 'http://localhost#', 'http://localhost/?key=secret', ' http://localhost',
    'http://local\nhost', 'http://localhost\\sign',
    'http://@localhost',
  ])('rejects unsafe or non-root service URL %s', baseUrl => {
    expect(() => normalizeQSignConfig({ ...config, baseUrl })).toThrow()
  })

  it.each([{ apiKey: 'a b' }, { apiKey: 'a\nb' }, { apiKey: 'x'.repeat(513) }, { apiKey: null }, { requestTimeoutMs: null }, { requestTimeoutMs: 999 }, { requestTimeoutMs: 60001 }, { requestTimeoutMs: 1000.5 }, { runtime: 'linux-other' }])('rejects invalid config without including its values in errors', change => {
    let failure: unknown
    try { normalizeQSignConfig({ ...config, ...change }) } catch (error) { failure = error }
    expect(failure).toMatchObject({ name: 'SigningError' })
    expect(String(failure)).not.toContain('fixture-secret')
    expect(String(failure)).not.toContain('a\nb')
  })
})

describe('QSign HTTP contracts', () => {
  it('uses the exact wire payload, accepts empty token and never follows redirects', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response(signed()))
    const http = client(fetcher)
    const result = await http.sign(identity, 'wtlogin.login', 123, Buffer.from('0102', 'hex'), performance.now() + 10000)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe(config.baseUrl + '/sign')
    expect(init).toMatchObject({ redirect: 'manual', headers: { Authorization: 'Bearer fixture-secret' } })
    expect(JSON.parse(init!.body as string)).toEqual({ machine_id: identity.machineId, uin: '0', qimei: '', cmd: 'wtlogin.login', seq: 123, src: '0102' })
    expect(result.result).toEqual({ sign: Buffer.from('aabb', 'hex'), token: Buffer.alloc(0), extra: Buffer.from('cc', 'hex') })
  })

  it.each([
    { value: { sign: 'a', token: '', extra: '' }, channel_requests: [] },
    { value: { sign: 'zz', token: '', extra: '' }, channel_requests: [] },
    { value: { sign: 'aa', extra: '' }, channel_requests: [] },
    { value: { sign: '', token: '', extra: '' }, channel_requests: [] },
    signed([{ id: 9007199254740992, cmd: reportCommand, data: '00' }]),
    signed([{ id: 0, cmd: reportCommand, data: '00' }]),
    signed([{ id: 1, cmd: reportCommand, data: 'a' }]),
    { value: { sign: 'aa', token: '', extra: '' } },
  ])('rejects malformed consumed responses without retrying', async payload => {
    const fetcher = vi.fn<typeof fetch>(async () => response(payload))
    await expect(client(fetcher).sign(identity, 'cmd', 1, Buffer.alloc(0), performance.now() + 10000)).rejects.toMatchObject({ retry: 'operator-recovery' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([302, 404, 500])('treats dispatched POST status %s as uncertain', async status => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ error: 'fixture-secret' }, status))
    const error = await client(fetcher).poll(identity).catch(error => error)
    expect(error).toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN', retry: 'operator-recovery' })
    expect(String(error)).not.toContain('fixture-secret')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('reports authentication rejection without exposing the response body or API key', async () => {
    const http = client(vi.fn(async () => response({ error: 'fixture-secret' }, 403)))
    await expect(http.poll(identity)).rejects.toMatchObject({ code: 'AUTH_REJECTED', details: { endpoint: '/channel/poll', httpStatus: 403 } })
  })

  it.each(['{bad json', '[1,2]', '{"ok":false,"requests":[]}', '{"ok":true,"requests":null}'])('rejects malformed POST JSON as consumed state', async text => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(text))
    await expect(client(fetcher).poll(identity)).rejects.toMatchObject({ retry: 'operator-recovery' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('treats a malformed health response as a new-attempt error without remote state changes', async () => {
    await expect(client(vi.fn(async () => new Response('[]'))).health()).rejects.toMatchObject({ code: 'RESPONSE_INVALID', retry: 'new-attempt' })
  })

  it.each(['qsec-wrapper-node-windows', 'unknown'])('refuses unsupported service engine %s', async engine => {
    await expect(client(vi.fn(async () => response({ ok: true, engine, channel_supported: true }))).health()).rejects.toMatchObject({ code: 'UNSUPPORTED_PROFILE' })
  })

  it('preserves completion labels, safe numeric IDs and callback waits', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ ok: true, requests: [] }))
    const http = client(fetcher)
    const event = { id: 9007199254740991, command: 'trpc.o3.ecdh_access.EcdhAccess.SsoEstablishShareKey', body: Buffer.alloc(0) }
    await http.complete(identity, event, Buffer.from('aabb', 'hex'), performance.now() + 10000)
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({ machine_id: identity.machineId, id: 9007199254740991, ok: true, cmd: event.command, data: 'aabb', wait_ms: 100 })
    await http.complete(identity, event, null, performance.now() + 10000)
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({ machine_id: identity.machineId, id: 9007199254740991, ok: false, error: 'CHANNEL_FAILED', data: '', wait_ms: 20 })
  })

  it('serializes operations and prioritizes completion over business sign and poll', async () => {
    const gate = Promise.withResolvers<Response>()
    const paths: string[] = []
    const fetcher = vi.fn<typeof fetch>(async url => {
      const endpoint = new URL(String(url)).pathname
      paths.push(endpoint)
      if (paths.length === 1) return gate.promise
      return response(endpoint === '/sign' ? signed() : { ok: true, requests: [] })
    })
    const http = client(fetcher)
    const first = http.sign(identity, 'first', 1, Buffer.alloc(0), performance.now() + 10000)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    const poll = http.poll(identity)
    const business = http.sign(identity, 'second', 2, Buffer.alloc(0), performance.now() + 10000)
    const complete = http.complete(identity, { id: 1, command: reportCommand, body: Buffer.alloc(0) }, Buffer.from('aa', 'hex'), performance.now() + 10000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    gate.resolve(response(signed()))
    await Promise.all([first, poll, business, complete])
    expect(paths).toEqual(['/sign', '/channel/complete', '/sign', '/channel/poll'])
  })

  it('bounds a dispatched request even if fetch ignores cancellation', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>(() => new Promise(() => {}))
    const http = client(fetcher, { requestTimeoutMs: 1000 }, () => Date.now())
    const rejected = expect(http.poll(identity)).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    await vi.advanceTimersByTimeAsync(1001)
    await rejected
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([
    { code: 'ENETUNREACH', syscall: 'connect' },
    { code: 'EAI_AGAIN', syscall: 'getaddrinfo' },
    { code: 'UND_ERR_CONNECT_TIMEOUT' },
  ])('recognizes a failed connection before any request bytes ($code)', async cause => {
    const fetcher = vi.fn(async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error(), cause) }) })
    await expect(client(fetcher).poll(identity)).rejects.toMatchObject({ code: 'HTTP_UNAVAILABLE', retry: 'safe-before-dispatch' })
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('does not downgrade a connect-like error while reading a response body', async () => {
    const body = new ReadableStream({ start(c) { c.error(Object.assign(new Error(), { syscall: 'connect', code: 'ECONNREFUSED' })) } })
    await expect(client(vi.fn(async () => new Response(body))).poll(identity)).rejects.toMatchObject({ retry: 'operator-recovery' })
  })

  it('expires queued work before dispatch and does not poison the active request', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<Response>()
    const fetcher = vi.fn<typeof fetch>(() => gate.promise)
    const http = client(fetcher, {}, () => Date.now())
    const active = http.poll(identity)
    await vi.advanceTimersByTimeAsync(0)
    const expired = expect(http.poll(identity, Date.now() + 20)).rejects.toMatchObject({ code: 'DEADLINE_EXCEEDED', retry: 'safe-before-dispatch' })
    await vi.advanceTimersByTimeAsync(21)
    await expired
    expect(fetcher).toHaveBeenCalledTimes(1)
    gate.resolve(response({ ok: true, requests: [] }))
    await active
  })

  it('rejects oversized streaming JSON independently of content-length and cancels the reader', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(limits.jsonBytes + 1)) }, cancel })
    await expect(client(vi.fn(async () => new Response(stream))).poll(identity)).rejects.toMatchObject({ retry: 'operator-recovery' })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('bounds a stalled response body and cancels its stream', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ cancel })
    const http = client(vi.fn(async () => new Response(stream)), { requestTimeoutMs: 1000 }, () => Date.now())
    const rejected = expect(http.poll(identity)).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    await vi.advanceTimersByTimeAsync(1001)
    await rejected
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('caps the HTTP queue and rejects excess work without dispatch', async () => {
    const fetcher = vi.fn<typeof fetch>(() => new Promise(() => {}))
    const http = client(fetcher)
    const active = http.poll(identity).catch(error => error)
    const queued = Array.from({ length: limits.httpQueued }, () => http.poll(identity).catch(error => error))
    await expect(http.poll(identity)).rejects.toMatchObject({ code: 'HTTP_UNAVAILABLE', retry: 'safe-before-dispatch' })
    http.close()
    await Promise.all([active, ...queued])
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('works over a real loopback HTTP connection with bearer auth and JSON bytes', async () => {
    const received: { authorization?: string; body?: unknown } = {}
    const server = createServer(async (request, reply) => {
      received.authorization = request.headers.authorization
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      received.body = JSON.parse(Buffer.concat(chunks).toString())
      reply.setHeader('Content-Type', 'application/json')
      reply.end(JSON.stringify(signed()))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address() as { port: number }
      const http = createQSignHttpClient({ ...config, baseUrl: `http://127.0.0.1:${address.port}` })
      clients.push(http)
      await http.sign(identity, 'wtlogin.login', 42, Buffer.from('ab', 'hex'), performance.now() + 10000)
      expect(received).toMatchObject({ authorization: 'Bearer fixture-secret', body: { cmd: 'wtlogin.login', seq: 42, src: 'ab' } })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })
})
