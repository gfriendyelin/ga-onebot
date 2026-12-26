import path from 'node:path'
import { SigningError } from '../signing/types'
import type { BackendContext, ConnectionStamp, QSignProvider, QSignRequest, RemoteIdentity, SigningPhase, SigningStatus } from '../signing/types'
import { limits, normalizeQSignConfig } from './config'
import { bounded, monotonicNow } from './deadline'
import { createQSignHttpClient, QSignOfflineError } from './http-client'
import type { QSignHttpClient } from './http-client'
import { createChannelManager } from './channel-manager'
import type { ChannelManager } from './channel-manager'
import { acquireDeviceSession, inspectDeviceSession } from './session-manager'
import type { DeviceSession } from './session-manager'
import { sameStamp, validCommand, validateIdentity, validateStamp, validUin } from './types'
import type { ChannelEvent } from './types'

export function createQSignProvider(input: unknown, options: { stateDirectory: string; fetch?: typeof fetch; now?: () => number }): QSignProvider {
  const config = normalizeQSignConfig(input)
  if (!path.isAbsolute(options.stateDirectory)) throw new SigningError('CONFIG_INVALID', 'QSign state directory must be absolute', 'new-attempt')
  const now = options.now ?? monotonicNow
  let phase: SigningPhase = 'idle'
  let context: BackendContext | undefined
  let http: QSignHttpClient | undefined
  let channel: ChannelManager | undefined
  let lease: DeviceSession | undefined
  let machineId: string | undefined
  let current: { stamp: ConnectionStamp; identity: RemoteIdentity } | undefined
  let previous: ConnectionStamp | undefined
  let transition: { key: string; promise: Promise<void> } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pollCheck: AbortController | undefined
  let initInflight: Promise<void> | undefined
  let shutdown: Promise<void> | undefined
  let closing: Promise<void> | undefined
  let attaching = false
  let recoveryRequired = false
  let sessionEstablished = false
  let lastError: SigningStatus['lastError']

  const cancelPoll = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    pollCheck?.abort()
    pollCheck = undefined
  }
  // Retire this connection's queue, including unsent jobs. Keep the device
  // lease until a new epoch attaches or the user stops the plugin.
  const suspend = (error?: QSignOfflineError) => {
    current = undefined
    phase = 'suspended'
    attaching = false
    cancelPoll()
    channel?.close()
    http?.close()
    if (error) {
      lastError = { code: error.code, message: error.message, ...(error.details ? { details: { ...error.details } } : {}) }
      try { context?.reportError(error) } catch {}
    }
  }
  const failure = (error: SigningError) => {
    if (phase === 'closed') return
    if (recoveryRequired && phase === 'recovery-required') return
    if (error instanceof QSignOfflineError && current && !http?.activePost && !channel?.pending && !recoveryRequired) {
      suspend(error)
      return
    }
    recoveryRequired ||= error.retry === 'operator-recovery' || !!http?.activePost || !!channel?.pending ||
      (error.code === 'AUTH_REJECTED' && sessionEstablished)
    lastError = { code: error.code, message: error.message, ...(error.details ? { details: { ...error.details } } : {}) }
    phase = recoveryRequired ? 'recovery-required' : 'error'
    cancelPoll()
    channel?.close()
    http?.close()
    try { context?.reportError(error) } catch {}
  }
  const assertReady = () => {
    if (!context || !http || recoveryRequired || ['idle', 'preparing', 'closed', 'error', 'recovery-required'].includes(phase)) {
      throw new SigningError(recoveryRequired ? 'REMOTE_STATE_UNCERTAIN' : 'STALE_CONTEXT', 'QSign provider is unavailable', recoveryRequired ? 'operator-recovery' : 'new-attempt')
    }
  }
  const assertCurrent = (stamp: ConnectionStamp) => {
    assertReady()
    if (!current || phase === 'suspended' || !sameStamp(current.stamp, stamp)) throw new SigningError('STALE_CONTEXT', 'QSign connection context is stale', 'new-attempt')
    return current
  }
  // One online POST may outlive its QQ socket. Its original HTTP deadline
  // still applies. Never forward a late result or callbacks to another socket.
  const settleDetached = (owner: NonNullable<typeof current>, events: ChannelEvent[]) => {
    if (phase !== 'suspended' || current !== owner) return false
    if (events.length) throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign callbacks arrived after disconnect', 'operator-recovery')
    suspend()
    return true
  }
  const accept = (events: ChannelEvent[], owner: NonNullable<typeof current>) => {
    if (current !== owner || phase === 'closed') throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign events arrived for an inactive context', 'operator-recovery')
    channel!.enqueue(events)
  }
  const makeChannel = (owner: NonNullable<typeof current>, authenticated: boolean) => createChannelManager({
    stamp: owner.stamp, authenticated, now,
    send: request => {
      assertCurrent(owner.stamp)
      return context!.sendChannel(request)
    },
    complete: async (event, response, deadline, signal) => {
      assertCurrent(owner.stamp)
      const events = await http!.complete(owner.identity, event, response, deadline, signal)
      assertCurrent(owner.stamp)
      return events
    },
    fail: failure,
  })
  const probe = async (signal: AbortSignal) => {
    try { await http!.health(signal) }
    catch (error) {
      if (error instanceof SigningError && (error.code === 'HTTP_UNAVAILABLE' || error.code === 'DEADLINE_EXCEEDED')) {
        throw new QSignOfflineError('/healthz')
      }
      throw error
    }
  }
  const schedulePoll = (failures = 0) => {
    if (shutdown || phase !== 'online' || timer) return
    timer = setTimeout(async () => {
      timer = undefined
      const owner = current!
      let nextFailures = 0
      // POLL drains the remote queue. Check connectivity with a read-only
      // request first, so an outage normally interrupts a GET, not a POST.
      const check = pollCheck = new AbortController()
      try {
        await probe(check.signal)
        if (current !== owner || shutdown || check.signal.aborted) return
        pollCheck = undefined
        const events = await http!.poll(owner.identity, undefined, context!.signal)
        if (settleDetached(owner, events)) return
        assertCurrent(owner.stamp)
        accept(events, owner)
        lastError = undefined
      } catch (error) {
        if (current === owner && !check.signal.aborted) {
          // Only skip a round if no POLL could have consumed remote work.
          // Never interrupt another POST or a callback for a missed poll.
          if (!shutdown && phase === 'online' && error instanceof SigningError && error.retry === 'safe-before-dispatch' &&
            (error.code === 'HTTP_UNAVAILABLE' || error.code === 'DEADLINE_EXCEEDED')) {
            nextFailures = failures + 1
            if (nextFailures < limits.pollFailureLimit || http!.activePost || channel!.pending) {
              lastError = { code: error.code, message: error.message }
              return
            }
          }
          failure(error instanceof SigningError ? error : new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign poll failed', 'operator-recovery'))
        }
      } finally {
        if (pollCheck === check) pollCheck = undefined
        if (current === owner) schedulePoll(nextFailures)
      }
    }, limits.pollIntervalMs)
    timer.unref?.()
  }
  const closeOnce = async () => {
    if (phase === 'closed') return
    const dirty = recoveryRequired || Boolean(http?.activePost || channel?.pending || transition || (current && phase === 'suspended'))
    recoveryRequired ||= dirty
    phase = 'closed'
    cancelPoll()
    context?.signal.removeEventListener('abort', onAbort)
    channel?.close()
    http?.close()
    current = undefined
    try { await lease?.release(!dirty) } catch (error) {
      recoveryRequired = true
      const message = error instanceof SigningError ? error.message : 'QSign local ownership cleanup requires operator recovery'
      lastError = { code: error instanceof SigningError ? error.code : 'REMOTE_STATE_UNCERTAIN', message, ...(error instanceof SigningError && error.details ? { details: { ...error.details } } : {}) }
      // The host logger may already have been disposed. Never log raw fs errors or paths.
      console.warn('[QSign]', message)
    }
    lease = undefined
  }
  // The client aborts its context before awaiting close(). Both paths must wait
  // for the same release even though the phase changes to closed immediately.
  const close = () => closing ??= closeOnce()
  const onAbort = () => { void close() }
  const stopping = () => new SigningError('STALE_CONTEXT', 'QSign provider is stopping', 'safe-before-dispatch')

  // An abrupt loss still takes the usual conservative detach/close path. Only a
  // deliberate stop with a known, stable identity gets a short settlement window.
  const settle = async () => {
    cancelPoll()
    if (!current || !http || !channel || !context || attaching || transition || recoveryRequired ||
      (phase !== 'prelogin' && phase !== 'online')) return
    const deadline = now() + 2000
    try {
      channel.prepareShutdown(deadline)
      // A POST already in flight can return more work. Let the channel return
      // its replies on the same connection before releasing device ownership.
      await http.drain(deadline, context.signal)
      await channel.drain(deadline)
      await http.drain(deadline, context.signal)
    } catch {
      failure(new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign shutdown did not complete', 'operator-recovery'))
    }
  }

  return {
    kind: 'qsign',
    tokenOwnership: 'remote-sdk',
    init(backendContext) {
      if (shutdown) return Promise.reject(stopping())
      if (initInflight) return context === backendContext ? initInflight : Promise.reject(new SigningError('STALE_CONTEXT', 'QSign provider has another initialization owner', 'new-attempt'))
      if (phase !== 'idle' && !(phase === 'error' && !lease && !recoveryRequired)) {
        return Promise.reject(new SigningError('STALE_CONTEXT', 'QSign provider was already initialized', 'new-attempt'))
      }
      if (backendContext.signal.aborted) return Promise.reject(new SigningError('STALE_CONTEXT', 'QSign operation was cancelled', 'new-attempt'))
      context?.signal.removeEventListener('abort', onAbort)
      context = backendContext
      phase = 'preparing'
      http = createQSignHttpClient(config, options)
      context.signal.addEventListener('abort', onAbort, { once: true })
      const initializing = http.health(context.signal).then(() => {
        if (phase !== 'preparing') throw new SigningError('STALE_CONTEXT', 'QSign initialization was cancelled', 'new-attempt')
        lastError = undefined
        phase = 'waiting-connection'
      }).catch(error => { failure(error); throw error })
      initInflight = initializing
      void initializing.then(() => { initInflight = undefined }, () => { initInflight = undefined })
      return initializing
    },
    async attachConnection(stampInput, identityInput) {
      if (shutdown) throw stopping()
      assertReady()
      if (transition || current || !['waiting-connection', 'suspended'].includes(phase)) throw new SigningError('STALE_CONTEXT', 'QSign connection is already attached', 'new-attempt')
      const stamp = validateStamp(stampInput)
      const identity = validateIdentity(identityInput)
      if (previous && (stamp.connectionEpoch <= previous.connectionEpoch || stamp.identityEpoch <= previous.identityEpoch)) throw new SigningError('STALE_CONTEXT', 'QSign connection epoch must advance', 'new-attempt')
      if (machineId && identity.machineId !== machineId) throw new SigningError('RESTART_REQUIRED', 'Changing the QSign device requires a process restart', 'new-attempt')
      const resuming = phase === 'suspended'
      const owner = { stamp, identity }
      machineId = identity.machineId
      current = owner
      try {
        lease ??= acquireDeviceSession(options.stateDirectory, config.baseUrl, identity.machineId)
        previous = stamp
        channel = makeChannel(owner, identity.uin !== '0')
        attaching = true
        phase = 'authenticating'
        if (resuming) {
          http = createQSignHttpClient(config, options)
          await probe(context!.signal)
          assertCurrent(stamp)
        }
        const events = await http!.session(identity, now() + config.requestTimeoutMs, context!.signal)
        sessionEstablished = true
        assertCurrent(stamp)
        accept(events, owner)
        phase = identity.uin === '0' ? 'prelogin' : 'authenticating'
      } catch (error) {
        if (current === owner) {
          const rejectedFirstSession = error instanceof SigningError && error.code === 'AUTH_REJECTED' &&
            !sessionEstablished && !resuming && !recoveryRequired && !http?.activePost &&
            !channel?.pending && !transition && !!lease
          failure(error as SigningError)
          // The first session was explicitly rejected, before any callbacks or
          // accepted session. Await the owned release before a new client starts.
          if (rejectedFirstSession) {
            try { await lease!.release(true); lease = undefined }
            catch (cleanupError) { failure(cleanupError as SigningError) }
          }
        }
        throw error
      } finally { if (current === owner) attaching = false }
    },
    async sign(request: QSignRequest) {
      if (shutdown && request.purpose !== 'channel') throw stopping()
      const owner = assertCurrent(request.stamp)
      if (attaching) throw new SigningError('STALE_CONTEXT', 'QSign connection synchronization is in progress', 'safe-before-dispatch')
      if (!validCommand(request.command) || !validUin(request.uin) || !Number.isInteger(request.sequence) || request.sequence < 0 || request.sequence > 0x7fffffff || !Buffer.isBuffer(request.body) || request.body.length > limits.bodyBytes || !Buffer.isBuffer(request.guid) || request.guid.toString('hex') !== owner.identity.machineId || typeof request.qua !== 'string' || !request.qua.length || !Number.isFinite(request.deadlineAt)) {
        throw new SigningError('CONFIG_INVALID', 'Invalid QSign signing request', 'safe-before-dispatch')
      }
      const allowed = request.purpose === 'channel'
        || request.purpose === 'business' && phase === 'online'
        || request.purpose === 'registration' && phase === 'registering'
        || request.purpose === 'login' && ['prelogin', 'authenticating'].includes(phase)
      if (!allowed) throw new SigningError('STALE_CONTEXT', 'QSign request is not allowed in this phase', 'safe-before-dispatch')
      const body = Buffer.from(request.body)
      try {
        const response = await http!.sign(owner.identity, request.command, request.sequence, body, request.deadlineAt, context!.signal, request.purpose === 'channel')
        if (settleDetached(owner, response.events)) throw new SigningError('STALE_CONTEXT', 'QQ disconnected while signing', 'new-attempt')
        assertCurrent(owner.stamp)
        accept(response.events, owner)
        return response.result
      } catch (error) {
        const signingError = error as SigningError
        if (current === owner && (signingError instanceof QSignOfflineError || signingError.retry !== 'safe-before-dispatch')) failure(signingError)
        throw error
      }
    },
    beforeRegister(stampInput, identityInput) {
      if (shutdown) return Promise.reject(stopping())
      let stamp: ConnectionStamp
      let identity: RemoteIdentity
      try {
        assertReady()
        stamp = validateStamp(stampInput)
        identity = validateIdentity(identityInput)
      } catch (error) { return Promise.reject(error) }
      const owner = current
      if (attaching || !owner || !['prelogin', 'authenticating', 'channel-preparing', 'registering', 'online'].includes(phase) || identity.uin === '0' || identity.machineId !== owner.identity.machineId || stamp.connectionEpoch !== owner.stamp.connectionEpoch || stamp.identityEpoch < owner.stamp.identityEpoch || (identity.uin !== owner.identity.uin && stamp.identityEpoch === owner.stamp.identityEpoch) || (owner.identity.uin !== '0' && identity.uin !== owner.identity.uin)) {
        return Promise.reject(new SigningError('STALE_CONTEXT', 'Invalid QSign registration context', 'new-attempt'))
      }
      const key = `${stamp.connectionEpoch}:${stamp.identityEpoch}:${identity.uin}`
      if (transition) return transition.key === key ? transition.promise : Promise.reject(new SigningError('STALE_CONTEXT', 'Another QSign identity transition is active', 'new-attempt'))
      if (['registering', 'online'].includes(phase) && sameStamp(stamp, owner.stamp) && identity.uin === owner.identity.uin) return Promise.resolve()
      if (phase === 'online') return Promise.reject(new SigningError('RESTART_REQUIRED', 'Changing an online QSign identity requires a new connection', 'new-attempt'))
      phase = 'channel-preparing'
      const deadline = now() + limits.registerTimeoutMs
      const preparing = bounded(async () => {
        await http!.drain(deadline, context!.signal)
        assertCurrent(owner.stamp)
        channel!.authenticate(deadline)
        await channel!.drain(deadline)
        await http!.drain(deadline, context!.signal)
        assertCurrent(owner.stamp)
        let target = owner
        if (!sameStamp(stamp, owner.stamp) || identity.uin !== owner.identity.uin) {
          channel!.close()
          target = { stamp, identity }
          current = target
          previous = stamp
          channel = makeChannel(target, true)
          channel.authenticate(deadline)
          accept(await http!.session(identity, deadline, context!.signal), target)
        }
        await channel!.drain(deadline)
        assertCurrent(target.stamp)
        accept(await http!.poll(target.identity, deadline, context!.signal), target)
        await channel!.drain(deadline)
        await http!.drain(deadline, context!.signal)
        assertCurrent(target.stamp)
        phase = 'registering'
      }, deadline, [context!.signal], now).catch(error => {
        const structured = error instanceof QSignOfflineError || (error instanceof SigningError && error.retry === 'operator-recovery') ? error : new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign registration barrier did not complete', 'operator-recovery')
        failure(structured)
        throw structured
      })
      transition = { key, promise: preparing }
      const finish = () => { transition = undefined }
      void preparing.then(finish, finish)
      return preparing
    },
    markOnline(stamp) {
      if (shutdown) throw stopping()
      assertCurrent(stamp)
      if (phase !== 'registering') throw new SigningError('STALE_CONTEXT', 'QSign registration has not completed', 'new-attempt')
      phase = 'online'
      lastError = undefined
      channel!.registered()
      schedulePoll()
    },
    prepareShutdown() { return shutdown ??= settle() },
    detachConnection(stamp) {
      if (!current || !sameStamp(current.stamp, stamp) || phase === 'closed' || phase === 'error' || phase === 'suspended' || recoveryRequired) return
      if (phase === 'online' && !shutdown && http!.activePost && !http!.queued && !channel!.pending && !transition) {
        // Retain current until the POST resolves. attachConnection refuses a
        // new owner during this interval, so no request is ever replayed.
        cancelPoll()
        phase = 'suspended'
        return
      }
      if (http!.activePost || channel!.pending || transition) {
        const reason = http!.activePost ?? (channel!.pending ? 'channel callback' : 'registration')
        failure(new SigningError('REMOTE_STATE_UNCERTAIN', `QSign disconnected during ${reason}`, 'operator-recovery'))
      } else {
        suspend()
      }
    },
    status() {
      return {
        provider: 'qsign', phase, runtime: config.runtime, channelPending: channel?.pending ?? 0,
        channelDeferred: channel?.deferred ?? 0, httpBusy: http?.busy ?? false,
        restartRequired: false, recoveryRequired, ...(lastError ? { lastError: { ...lastError } } : {}),
        diagnostics: { apiKeyConfigured: !!config.apiKey, leaseHeld: !!lease, ...inspectDeviceSession(options.stateDirectory, config.baseUrl, machineId) },
      }
    },
    close,
  }
}
