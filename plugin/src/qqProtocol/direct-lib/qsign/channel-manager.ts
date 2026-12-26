import { createHash } from 'node:crypto'
import { SigningError } from '../signing/types'
import type { ChannelSendRequest, ConnectionStamp } from '../signing/types'
import { limits } from './config'
import { bounded, monotonicNow } from './deadline'
import { keyCommands, reportCommand } from './types'
import type { ChannelEvent } from './types'

interface RecordEntry {
  event: ChannelEvent
  state: 'deferred' | 'queued' | 'active'
  deadline: number
}

export function createChannelManager(options: {
  stamp: ConnectionStamp
  authenticated: boolean
  send: (request: ChannelSendRequest) => Promise<Buffer>
  complete: (event: ChannelEvent, response: Buffer | null, deadline: number, signal: AbortSignal) => Promise<ChannelEvent[]>
  fail: (error: SigningError) => void
  now?: () => number
}) {
  const now = options.now ?? monotonicNow
  const records = new Map<number, RecordEntry>()
  // In arrival order: all pending IDs plus the most recent completed IDs.
  const fingerprints = new Map<number, string>()
  let retiredThrough = 0
  const waiters = new Set<() => void>()
  const controller = new AbortController()
  let authenticated = options.authenticated
  let active = 0
  let settling = false
  let stopped = false
  let fatal: SigningError | undefined
  let barrierDeadline = Infinity
  const notify = () => { for (const waiter of [...waiters]) waiter() }
  const stop = (error: SigningError) => {
    if (stopped) return
    stopped = true
    fatal = error
    controller.abort()
    notify()
  }
  const fail = (error: SigningError) => { stop(error); options.fail(error) }
  const guard = () => {
    if (stopped) throw fatal ?? new SigningError('STALE_CONTEXT', 'QSign channel is closed', 'new-attempt')
  }

  function enqueue(events: readonly ChannelEvent[]) {
    guard()
    const batch = new Map<number, { event: ChannelEvent; fingerprint: string }>()
    const deferred = !settling && !authenticated && events.some(event => keyCommands.has(event.command))
    for (const event of events) {
      const fingerprint = createHash('sha256').update(event.command).update('\0').update(event.body).digest('hex')
      const existing = batch.get(event.id)?.fingerprint ?? fingerprints.get(event.id)
      if (existing !== undefined) {
        if (existing !== fingerprint) throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign channel identifier conflict', 'operator-recovery')
        continue
      }
      // Public IDs increase within a QSign server process. An ID older than
      // the retained history can no longer be checked for a safe duplicate.
      if (event.id <= retiredThrough) throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign channel identifier outside replay window', 'operator-recovery')
      batch.set(event.id, { event, fingerprint })
    }
    if (records.size + batch.size > limits.channelPending) {
      throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign channel capacity exceeded', 'operator-recovery')
    }
    for (const [id, { event, fingerprint }] of batch) {
      records.set(id, { event: { ...event, body: Buffer.from(event.body) }, state: deferred ? 'deferred' : 'queued', deadline: deferred ? Infinity : Math.min(now() + limits.channelTimeoutMs, barrierDeadline) })
      fingerprints.set(id, fingerprint)
    }
    queueMicrotask(pump)
  }

  function rememberCompletion(id: number) {
    records.delete(id)
    if (fingerprints.size - records.size <= limits.channelHistory) return
    // Replies can finish out of order. Never evict a pending fingerprint.
    for (const oldest of fingerprints.keys()) {
      if (records.has(oldest)) continue
      fingerprints.delete(oldest)
      retiredThrough = Math.max(retiredThrough, oldest)
      break
    }
  }

  async function execute(record: RecordEntry) {
    const event = record.event
    let response: Buffer | null = null
    let failed = false
    let failureCode = 'INVALID_RESPONSE'
    const deadline = Math.min(record.deadline, barrierDeadline)
    try {
      const known = keyCommands.has(event.command) || event.command === reportCommand
      if (!known) { failed = true; failureCode = 'UNSUPPORTED_COMMAND' }
      // Only unsent pre-login work can be cancelled. In-flight sends keep their real result.
      else if (!(settling && !authenticated)) {
        try {
          response = await bounded(signal => options.send({
            command: event.command, body: Buffer.from(event.body),
            protocol: authenticated ? 12 : 13, encryption: authenticated ? 'd2' : 'empty',
            stamp: options.stamp, deadlineAt: deadline, signal,
          }), deadline, [controller.signal], now)
          if (!Buffer.isBuffer(response) || response.length > limits.bodyBytes) { response = null; failed = true }
        } catch (error) {
          failed = true; response = null
          const ssoCode = error instanceof Error ? error.message.match(/retCode=(-?\d{1,10})/)?.[1] : undefined
          failureCode = error instanceof SigningError ? error.code : ssoCode ? `SSO_${ssoCode}` :
            error instanceof Error && error.message === 'QSign channel requires QQ session credentials' ? 'MISSING_SESSION' : 'SEND_FAILED'
        }
      }
      guard()
      const completionDeadline = failed ? Math.min(now() + limits.channelTimeoutMs, barrierDeadline) : deadline
      const next = await options.complete(event, response, completionDeadline, controller.signal)
      guard()
      rememberCompletion(event.id)
      if (failed) throw new SigningError('CHANNEL_FAILED', `QSign channel exchange failed (${known ? event.command : 'unknown-command'}/${failureCode})`, 'operator-recovery', { operation: failureCode })
      enqueue(next)
    } catch (error) {
      if (!stopped) fail(error instanceof SigningError ? error : new SigningError('CHANNEL_FAILED', 'QSign channel exchange failed', 'operator-recovery'))
    } finally {
      active--
      notify()
      pump()
    }
  }

  function pump() {
    if (stopped) return
    for (const record of records.values()) {
      if (active >= limits.channelActive) break
      if (record.state !== 'queued') continue
      record.state = 'active'
      active++
      void execute(record)
    }
    notify()
  }

  return {
    get pending() { return records.size },
    get deferred() { return [...records.values()].filter(record => record.state === 'deferred').length },
    enqueue,
    prepareShutdown(deadline: number) {
      guard()
      settling = true
      barrierDeadline = Math.min(barrierDeadline, deadline)
      for (const record of records.values()) {
        if (record.state === 'deferred') {
          record.state = 'queued'
          record.deadline = barrierDeadline
        }
      }
      queueMicrotask(pump)
    },
    authenticate(deadline: number) {
      guard()
      authenticated = true
      barrierDeadline = Math.min(barrierDeadline, deadline)
      for (const record of records.values()) {
        if (record.state === 'deferred') { record.state = 'queued'; record.deadline = Math.min(now() + limits.channelTimeoutMs, deadline) }
      }
      queueMicrotask(pump)
    },
    registered() { barrierDeadline = Infinity },
    async drain(deadline: number) {
      try {
        await bounded(signal => new Promise<void>((resolve, reject) => {
          const finish = () => {
            if (!stopped && records.size && !signal.aborted) return
            waiters.delete(finish)
            signal.removeEventListener('abort', finish)
            if (fatal) reject(fatal)
            else if (signal.aborted) reject(new SigningError('DEADLINE_EXCEEDED', 'QSign channel barrier exceeded', 'operator-recovery'))
            else resolve()
          }
          waiters.add(finish)
          signal.addEventListener('abort', finish, { once: true })
          finish()
        }), deadline, [controller.signal], now)
      } catch (error) {
        if (!stopped) fail(new SigningError('DEADLINE_EXCEEDED', 'QSign channel barrier exceeded', 'operator-recovery'))
        throw fatal ?? error
      }
    },
    close() { stop(new SigningError('STALE_CONTEXT', 'QSign channel is closed', 'new-attempt')) },
  }
}

export type ChannelManager = ReturnType<typeof createChannelManager>
