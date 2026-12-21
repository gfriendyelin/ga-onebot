import { SigningError } from '../signing/types'
import type { RemoteIdentity } from '../signing/types'
import { limits, normalizeQSignConfig } from './config'
import { bounded, monotonicNow } from './deadline'
import { decodeBatch, decodeSign, establishCommand, invalidResponse, object } from './types'
import type { ChannelEvent } from './types'

interface Job {
  priority: number
  order: number
  start(): Promise<void>
}

/** Only a failed connection or read-only preflight. Never replay a dispatched POST. */
export class QSignOfflineError extends SigningError {
  constructor(endpoint: string) {
    super('HTTP_UNAVAILABLE', `QSign unavailable before dispatch (${endpoint})`, 'safe-before-dispatch')
  }
}

// Node fetch wraps socket errors in TypeError.cause. A reset, a read timeout
// or an unknown transport error does not prove the server received nothing.
function connectionFailed(error: unknown): boolean {
  if (error instanceof AggregateError) return error.errors.length > 0 && error.errors.every(connectionFailed)
  if (!(error instanceof Error)) return false
  const { code, syscall } = error as NodeJS.ErrnoException
  if (code === 'UND_ERR_CONNECT_TIMEOUT') return true
  if (syscall === 'getaddrinfo') return code === 'ENOTFOUND' || code === 'EAI_AGAIN'
  return syscall === 'connect' && ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL'].includes(code ?? '')
}

export function createQSignHttpClient(input: unknown, options: { fetch?: typeof fetch; now?: () => number } = {}) {
  const config = normalizeQSignConfig(input)
  const fetcher = options.fetch ?? globalThis.fetch
  const now = options.now ?? monotonicNow
  const shutdown = new AbortController()
  const queue: Job[] = []
  const idle = new Set<() => void>()
  let active = false
  let activePost: string | undefined
  let order = 0
  let preferred = 0
  let closed = false

  const pump = () => {
    if (active) return
    if (!queue.length) {
      for (const resolve of idle) resolve()
      idle.clear()
      return
    }
    queue.sort((a, b) => preferred >= 8 ? a.order - b.order : a.priority - b.priority || a.order - b.order)
    preferred = preferred >= 8 ? 0 : preferred + 1
    const job = queue.shift()!
    active = true
    const advance = () => { active = false; pump() }
    void job.start().then(advance, advance)
  }

  function request<T>(endpoint: string, body: Record<string, unknown> | undefined, decode: (value: unknown) => T, priority: number, deadlineAt = now() + config.requestTimeoutMs, signal?: AbortSignal): Promise<T> {
    if (closed) return Promise.reject(new SigningError('STALE_CONTEXT', 'QSign HTTP client is closed', 'new-attempt'))
    if (queue.length >= limits.httpQueued) return Promise.reject(new SigningError('HTTP_UNAVAILABLE', 'QSign HTTP queue is full', 'safe-before-dispatch'))
    const encoded = body === undefined ? undefined : JSON.stringify(body)
    if (encoded && Buffer.byteLength(encoded) > limits.jsonBytes) return Promise.reject(new SigningError('CONFIG_INVALID', 'QSign request is too large', 'safe-before-dispatch'))
    const deadline = Math.min(deadlineAt, now() + config.requestTimeoutMs)
    let dispatched = false
    let receivedHeaders = false
    let allowed = true
    let release: (() => void) | undefined
    const turn = new Promise<void>(resolve => { release = resolve })
    const job: Job = { priority, order: order++, start: async () => { release!(); await finished } }
    const finished = bounded(async operationSignal => {
      await turn
      if (!allowed || operationSignal.aborted) throw new SigningError('STALE_CONTEXT', 'QSign operation was cancelled', 'new-attempt')
      dispatched = true
      if (body !== undefined) activePost = endpoint
      const response = await fetcher(config.baseUrl + endpoint, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'manual',
        signal: operationSignal,
        headers: { ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}), ...(encoded ? { 'Content-Type': 'application/json' } : {}) },
        body: encoded,
      })
      receivedHeaders = true
      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => {})
        throw new SigningError('AUTH_REJECTED', `QSign authentication was rejected (${endpoint}, HTTP ${response.status})`, 'new-attempt', { endpoint, httpStatus: response.status })
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        throw new SigningError(body === undefined ? 'HTTP_UNAVAILABLE' : 'REMOTE_STATE_UNCERTAIN', `QSign HTTP operation failed (${endpoint}, HTTP ${response.status})`, body === undefined ? 'new-attempt' : 'operator-recovery', { endpoint, httpStatus: response.status })
      }
      if (!response.body) return invalidResponse()
      const reader = response.body.getReader()
      const cancelReader = () => { void reader.cancel().catch(() => {}) }
      operationSignal.addEventListener('abort', cancelReader, { once: true })
      const chunks: Uint8Array[] = []
      let length = 0
      try {
        while (true) {
          const item = await reader.read()
          if (item.done) break
          length += item.value.byteLength
          if (length > limits.jsonBytes) return invalidResponse()
          chunks.push(item.value)
        }
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length))
        return decode(JSON.parse(text))
      } finally {
        operationSignal.removeEventListener('abort', cancelReader)
        void reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    }, deadline, [shutdown.signal, ...(signal ? [signal] : [])], now).catch(error => {
      if (error instanceof SigningError && error.code === 'AUTH_REJECTED') throw error
      if (dispatched && body !== undefined) {
        if (!receivedHeaders && connectionFailed(error instanceof TypeError ? error.cause : error)) {
          throw new QSignOfflineError(endpoint)
        }
        if (error instanceof SigningError && error.retry === 'operator-recovery') throw error
        throw new SigningError('REMOTE_STATE_UNCERTAIN', `QSign POST outcome is uncertain (${endpoint})`, 'operator-recovery', { endpoint })
      }
      if (body === undefined && error instanceof SigningError && error.retry === 'operator-recovery') throw new SigningError('RESPONSE_INVALID', 'Invalid QSign health response', 'new-attempt')
      if (error instanceof SigningError) throw error
      throw new SigningError(dispatched ? 'HTTP_UNAVAILABLE' : 'CONFIG_INVALID', 'QSign HTTP operation failed', dispatched ? 'new-attempt' : 'safe-before-dispatch')
    })
    const cleanup = () => {
      if (dispatched && body !== undefined) activePost = undefined
      allowed = false
      const index = queue.indexOf(job)
      if (index >= 0) queue.splice(index, 1)
      release!()
    }
    void finished.then(cleanup, cleanup)
    queue.push(job)
    pump()
    return finished
  }

  return {
    get busy() { return active || queue.length > 0 },
    get activePost() { return activePost },
    get queued() { return queue.length },
    closeSession: (machineId: string, signal?: AbortSignal) => {
      if (!/^[0-9a-f]{32}$/.test(machineId) || /^0+$/.test(machineId)) return Promise.reject(new SigningError('CONFIG_INVALID', 'Invalid QSign recovery identity', 'new-attempt'))
      return request('/channel/close', { machine_id: machineId }, value => {
        if (object(value).ok !== true) return invalidResponse()
      }, 0, undefined, signal)
    },
    health: (signal?: AbortSignal) => request('/healthz', undefined, value => {
      const health = object(value)
      if (health.ok !== true || health.engine !== 'qsec-wrapper-node-linux' || health.channel_supported !== true) {
        throw new SigningError('UNSUPPORTED_PROFILE', 'QSign service does not support the Linux channel runtime', 'new-attempt')
      }
    }, 1, undefined, signal),
    session: (identity: RemoteIdentity, deadline?: number, signal?: AbortSignal) => request('/channel/session', { machine_id: identity.machineId, uin: identity.uin, qimei: identity.qimei, wait_ms: 100 }, decodeBatch, 1, deadline, signal),
    sign: (identity: RemoteIdentity, command: string, sequence: number, body: Buffer, deadline: number, signal?: AbortSignal, channel = false) => request('/sign', { machine_id: identity.machineId, uin: identity.uin, qimei: identity.qimei, cmd: command, seq: sequence, src: body.toString('hex') }, decodeSign, channel ? 1 : 2, deadline, signal),
    complete: (identity: RemoteIdentity, event: ChannelEvent, response: Buffer | null, deadline: number, signal?: AbortSignal) => request('/channel/complete', {
      machine_id: identity.machineId, id: event.id, ok: response !== null,
      ...(response === null ? { error: 'CHANNEL_FAILED' } : { cmd: event.command }),
      data: response?.toString('hex') ?? '', wait_ms: response !== null && event.command === establishCommand ? 100 : 20,
    }, decodeBatch, 0, deadline, signal),
    poll: (identity: RemoteIdentity, deadline?: number, signal?: AbortSignal) => request('/channel/poll', { machine_id: identity.machineId, wait_ms: 0 }, decodeBatch, 3, deadline, signal),
    drain: (deadline: number, signal?: AbortSignal) => bounded(async operationSignal => {
      if (!active && !queue.length) return
      await new Promise<void>(resolve => {
        const finish = () => { idle.delete(finish); operationSignal.removeEventListener('abort', finish); resolve() }
        idle.add(finish)
        operationSignal.addEventListener('abort', finish, { once: true })
      })
    }, deadline, [shutdown.signal, ...(signal ? [signal] : [])], now),
    close() { if (!closed) { closed = true; shutdown.abort() } },
  }
}

export type QSignHttpClient = ReturnType<typeof createQSignHttpClient>
