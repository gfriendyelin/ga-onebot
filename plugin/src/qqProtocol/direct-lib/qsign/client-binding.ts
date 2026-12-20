import { createQSignProvider } from './provider'
import { monotonicNow } from './deadline'
import type { QSignConfig } from './config'
import { SigningError, type ChannelSendRequest, type ConnectionStamp, type QSignRequest } from '../signing/types'

export class QSignClientBinding {
  private readonly controller = new AbortController()
  private readonly provider
  private stamp: ConnectionStamp = { connectionEpoch: 0, identityEpoch: 0 }
  private attached = false
  private initialized = false
  private initializing?: Promise<void>
  private remoteUin = '0'
  private machineId = ''
  private registering?: Promise<void>
  private transitionStamp?: ConnectionStamp

  constructor(config: QSignConfig, options: { stateDirectory: string; fetch?: typeof fetch; send: (request: ChannelSendRequest) => Promise<Buffer>; fail: (error: SigningError) => void }) {
    this.provider = createQSignProvider(config, options)
    this.context = { signal: this.controller.signal, sendChannel: options.send, reportError: options.fail }
  }
  private readonly context
  get status() { return this.provider.status() }
  get currentStamp() { return { ...this.stamp } }
  private stale(): never { throw new SigningError('STALE_CONTEXT', 'QSign连接已变化或操作已取消', 'new-attempt') }
  assert(stamp: ConnectionStamp, deadline = Infinity, signal?: AbortSignal) {
    if (this.controller.signal.aborted || signal?.aborted || !this.attached || stamp.connectionEpoch !== this.stamp.connectionEpoch || (stamp.identityEpoch !== this.stamp.identityEpoch && stamp.identityEpoch !== this.transitionStamp?.identityEpoch)) this.stale()
    if (monotonicNow() >= deadline) throw new SigningError('DEADLINE_EXCEEDED', 'QSign发送已超时', 'safe-before-dispatch')
    if (['closed', 'error', 'recovery-required'].includes(this.status.phase)) this.stale()
  }
  init(): Promise<void> {
    if (this.initialized) return Promise.resolve()
    return this.initializing ??= this.provider.init(this.context).then(() => { this.initialized = true }).finally(() => { this.initializing = undefined })
  }
  async attach(guid: Buffer, uin: string) {
    await this.init()
    this.stamp = { connectionEpoch: this.stamp.connectionEpoch + 1, identityEpoch: this.stamp.identityEpoch + 1 }
    this.remoteUin = uin
    this.machineId = guid.toString('hex')
    this.attached = true
    try { await this.provider.attachConnection(this.stamp, { machineId: this.machineId, uin, qimei: '' }) }
    catch (error) { this.attached = false; throw error }
  }
  detach() {
    const attached = this.attached
    this.attached = false
    if (attached && this.transitionStamp) this.provider.detachConnection(this.transitionStamp)
    if (attached) this.provider.detachConnection(this.stamp)
    this.registering = undefined
  }
  beforeRegister(uin: string): Promise<void> {
    if (this.registering) return this.registering
    this.assert(this.stamp)
    const target = { connectionEpoch: this.stamp.connectionEpoch, identityEpoch: this.stamp.identityEpoch + (uin === this.remoteUin ? 0 : 1) }
    const old = this.stamp
    this.transitionStamp = target
    const promise = this.provider.beforeRegister(target, { machineId: this.machineId, uin, qimei: '' }).then(() => {
      this.assert(old)
      this.stamp = target
      this.remoteUin = uin
    })
    this.registering = promise.finally(() => { this.registering = undefined; this.transitionStamp = undefined })
    return this.registering
  }
  sign(request: Omit<QSignRequest, 'uin' | 'stamp'>, stamp = this.stamp) {
    this.assert(stamp, request.deadlineAt)
    return this.provider.sign({ ...request, stamp, uin: this.remoteUin })
  }
  markOnline() { this.assert(this.stamp); this.provider.markOnline(this.stamp) }
  prepareShutdown() { return this.provider.prepareShutdown() }
  async close() { this.attached = false; this.controller.abort(); await this.provider.close() }
}
