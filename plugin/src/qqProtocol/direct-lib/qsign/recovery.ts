import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { QSignConfig } from './config'
import { createQSignHttpClient } from './http-client'
import { SigningError, type SigningRecovery } from '../signing/types'

export function hasInstanceGuard(): boolean {
  try {
    if (process.platform !== 'linux' || process.env.GA_INSTANCE_LOCK_FD !== '3' || !process.env.LLBOT_DATA_DIR) return false
    const file = lstatSync(path.join(process.env.LLBOT_DATA_DIR, '.ga-instance.lock'))
    if (!file.isFile() || file.nlink !== 1 || file.isSymbolicLink()) return false
    const held = (owner: string) => {
      const fd = owner === 'self' ? fstatSync(3) : statSync(`/proc/${owner}/fd/3`)
      return fd.isFile() && fd.nlink === 1 && fd.dev === file.dev && fd.ino === file.ino &&
        /\bFLOCK\s+ADVISORY\s+WRITE\b/.test(readFileSync(`/proc/${owner}/fdinfo/3`, 'utf8'))
    }
    try { if (held('self')) return true } catch {}
    // LLBot starts instance workers with an IPC descriptor in fd 3. Verify
    // the launcher's still-running ancestor instead of trusting an env flag.
    const owner = process.env.GA_INSTANCE_LOCK_OWNER_PID ?? ''
    if (!/^[1-9][0-9]{0,9}$/.test(owner)) return false
    let cursor = process.pid
    for (let depth = 0; cursor > 0 && depth < 64; depth++) {
      if (String(cursor) === owner) return held(owner)
      const parent = readFileSync(`/proc/${cursor}/status`, 'utf8').match(/^PPid:\s+(\d+)$/m)
      if (!parent || Number(parent[1]) === cursor) return false
      cursor = Number(parent[1])
    }
    return false
  } catch { return false }
}

type Stage = 'prepared' | 'closing' | 'closed' | 'initializing' | 'awaiting-login' | 'verifying' | 'uncertain' | 'paused' | 'recovered'
interface Transaction { schemaVersion: 1; id: string; attempt: number; stage: Stage; startedAt: number; updatedAt: number; lastError?: string }
const ids = /^[0-9a-f-]{36}$/
const error = (message: string) => new SigningError('LOCAL_STATE_ERROR', message, 'operator-recovery')
function parse(raw: string) {
  try { return JSON.parse(raw) } catch { throw error('Invalid QSign recovery metadata JSON') }
}

/** All mutations require the inherited kernel lock. No remote request is replayed here. */
export class QSignRecovery {
  private device?: string
  private key = ''
  private transaction?: Transaction
  private running?: Promise<void>
  private view: SigningRecovery = { stage: 'unmanaged', attempt: 0, managed: false, canAdopt: false, canRetry: false }
  constructor(private readonly config: QSignConfig, private readonly options: {
    directory: string; installationFile: string; guard?: () => boolean; fetch?: typeof fetch
  }) {}

  private guard() { return (this.options.guard ?? hasInstanceGuard)() }
  private file(suffix: string) { return path.join(this.options.directory, this.key + suffix) }
  private directory(dir: string) {
    const relative = path.relative(this.options.directory, dir)
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw error('Invalid QSign archive directory')
    let current = this.options.directory
    for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
      current = path.join(current, part)
      const st = lstatSync(current, { throwIfNoEntry: false })
      if (!st) mkdirSync(current, { recursive: current === this.options.directory, mode: 0o700 })
      else if (!st.isDirectory() || st.isSymbolicLink()) throw error('QSign recovery directory must not be a link')
    }
  }
  private read(file: string): string | undefined {
    try {
      const st = lstatSync(file, { throwIfNoEntry: false })
      if (!st) return undefined
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 65536) throw error('Invalid QSign recovery metadata')
      return readFileSync(file, 'utf8')
    } catch (cause) {
      if (cause instanceof SigningError) throw cause
      const raw = (cause as NodeJS.ErrnoException)?.code ?? ''
      const code = ['EACCES', 'EPERM', 'EIO', 'EROFS', 'ENOSPC', 'EDQUOT', 'ENOTDIR'].includes(raw) ? raw : 'IO_ERROR'
      throw new SigningError('LOCAL_STATE_ERROR', `QSign recovery metadata read failed (${code})`, 'operator-recovery', { operation: 'read-recovery-metadata', systemCode: code })
    }
  }
  private durable(file: string, value: unknown) {
    const next = file + '.next'
    // A crash before rename can leave a complete or partial staging file.
    if (existsSync(next)) { this.read(next); unlinkSync(next) }
    const fd = openSync(next, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    try { writeFileSync(fd, JSON.stringify(value) + '\n'); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(next, file)
    if (process.platform !== 'win32') {
      const dir = openSync(path.dirname(file), constants.O_RDONLY | constants.O_DIRECTORY)
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
  }
  private installation(create = false): string | undefined {
    let raw = this.read(this.options.installationFile)
    if (!raw && create) {
      this.durable(this.options.installationFile, { schemaVersion: 1, id: randomUUID() })
      raw = this.read(this.options.installationFile)
    }
    if (!raw) return undefined
    const value = parse(raw)
    if (value.schemaVersion !== 1 || typeof value.id !== 'string' || !ids.test(value.id)) throw error('Invalid GA instance registration')
    return value.id
  }
  select(device: string) {
    if (!/^[0-9a-f]{32}$/.test(device)) throw error('Invalid recovery device')
    if (this.running && this.device !== device) throw error('Recovery is already running for another device')
    this.device = device
    this.key = createHash('sha256').update(this.config.baseUrl + '\0' + device).digest('hex')
    const enabled = !!this.config.autoRecover && this.guard()
    if (enabled) {
      const st = lstatSync(this.options.directory, { throwIfNoEntry: false })
      if (st && (!st.isDirectory() || st.isSymbolicLink())) throw error('QSign recovery directory must not be a link')
    }
    const registration = enabled ? this.read(this.file('.managed.json')) : undefined
    const installation = enabled ? this.installation() : undefined
    const owner = registration ? parse(registration) : undefined
    if (owner && (owner.schemaVersion !== 1 || typeof owner.instanceId !== 'string')) throw error('Invalid QSign device registration')
    const managed = !!installation && owner?.instanceId === installation
    const raw = enabled ? this.read(this.file('.transaction.json')) : undefined
    this.transaction = raw ? parse(raw) : undefined
    const tx = this.transaction
    if (tx && (tx.schemaVersion !== 1 || !ids.test(tx.id) || !Number.isInteger(tx.attempt) || tx.attempt < 1 || tx.attempt > 3 ||
      !['prepared', 'closing', 'closed', 'initializing', 'awaiting-login', 'verifying', 'uncertain', 'paused', 'recovered'].includes(tx.stage) ||
      (tx.lastError !== undefined && !/^[A-Z_]{1,40}$/.test(tx.lastError)))) throw error('Invalid QSign recovery transaction')
    // A restarted process cannot tell whether a dispatched close finished.
    if (tx?.stage === 'closing') { tx.stage = 'uncertain'; this.durable(this.file('.transaction.json'), tx) }
    this.view = { stage: !enabled ? 'disabled' : tx?.stage ?? (managed ? 'ready' : 'unmanaged'), attempt: tx?.attempt ?? 0,
      managed, canAdopt: enabled && !managed, canRetry: enabled && managed && !this.running,
      ...(tx ? { startedAt: tx.startedAt, updatedAt: tx.updatedAt, lastError: tx.lastError } : {}) }
  }
  status(): SigningRecovery { return { ...this.view } }
  selectStoredDevice() {
    if (!this.config.autoRecover || !this.guard()) return
    const file = path.join(path.dirname(this.options.directory), 'machine_guid.bin')
    const st = lstatSync(file, { throwIfNoEntry: false })
    if (st?.isFile() && !st.isSymbolicLink() && st.size === 16) this.select(readFileSync(file).toString('hex'))
  }
  canResumeAccount() {
    if (!this.view.managed || !this.guard() || !this.device) return false
    const raw = this.read(this.file('.managed.json'))
    return !!raw && parse(raw).resumeAllowed !== false
  }
  matchesDevice(guid: string) { return this.canResumeAccount() && guid === this.device }
  selectedAccount(): string | undefined {
    if (!this.canResumeAccount()) return undefined
    const account = parse(this.read(this.file('.managed.json'))!).lastUin
    return typeof account === 'string' && /^[1-9][0-9]{0,9}$/.test(account) && Number(account) <= 0xffffffff ? account : undefined
  }
  rememberAccount(uin?: string) {
    if (!this.view.managed || !this.guard() || !this.device) return
    if (uin !== undefined && (!/^[1-9][0-9]{0,9}$/.test(uin) || Number(uin) > 0xffffffff)) throw error('Invalid recovery account')
    this.durable(this.file('.managed.json'), { schemaVersion: 1, instanceId: this.installation(), resumeAllowed: uin !== undefined, ...(uin ? { lastUin: uin } : {}) })
  }
  closingClient() { if (this.view.managed && this.guard()) this.view = { ...this.view, stage: 'closing-client' } }
  registerFresh() {
    if (!this.device || !this.config.autoRecover || !this.guard() || !this.installation()) return
    if (!this.read(this.file('.managed.json')) && !this.read(this.file('.lock')) && !this.read(this.file('.recovery.json'))) {
      this.directory(this.options.directory)
      this.durable(this.file('.managed.json'), { schemaVersion: 1, instanceId: this.installation() })
      this.select(this.device)
    }
  }
  adopt() {
    if (!this.device || !this.config.autoRecover || !this.guard() || this.running) throw error('QSign device cannot be adopted without the instance lock')
    this.directory(this.options.directory)
    this.durable(this.file('.managed.json'), { schemaVersion: 1, instanceId: this.installation(true) })
    this.select(this.device)
  }
  canAutoRetry(code?: string) {
    return this.config.autoRecover && this.guard() && this.view.managed &&
      !['uncertain', 'paused'].includes(this.view.stage) &&
      !['AUTH_REJECTED', 'LOCAL_STATE_ERROR', 'CONFIG_INVALID', 'UNSUPPORTED_PROFILE', 'RESTART_REQUIRED'].includes(code ?? '') &&
      (this.view.stage === 'recovered' || (this.transaction?.attempt ?? 0) < 3)
  }
  retry() {
    if (!this.guard() || !this.view.managed || this.running) throw error('QSign recovery cannot be retried now')
    // Explicit user request, including acknowledgement of an uncertain close.
    if (this.transaction) { this.transaction = undefined; this.update('prepared', undefined, 1) }
    else this.view = { ...this.view, stage: 'ready', lastError: undefined }
  }
  private update(stage: Stage, lastError?: string, attempt = this.transaction?.attempt ?? 1) {
    if (!this.guard()) throw error('QSign recovery lost the instance lock')
    const stamp = Date.now()
    this.transaction = { schemaVersion: 1, id: this.transaction?.id ?? randomUUID(), attempt, stage,
      startedAt: this.transaction?.startedAt ?? stamp, updatedAt: stamp, ...(lastError ? { lastError } : {}) }
    this.view = { ...this.view, stage, attempt, startedAt: this.transaction.startedAt, updatedAt: stamp, lastError }
    try { this.durable(this.file('.transaction.json'), this.transaction) }
    catch { this.view = { ...this.view, stage: 'paused', lastError: 'LOCAL_STATE_ERROR' }; throw error('QSign recovery transaction could not be persisted') }
  }
  async prepare(signal?: AbortSignal) {
    if (!this.device || !this.guard() || !this.view.managed || !this.config.autoRecover) return
    if (this.running) return this.running
    const leftovers = this.read(this.file('.lock')) !== undefined || this.read(this.file('.recovery.json')) !== undefined
    if (!leftovers && (!this.transaction || this.transaction.stage === 'recovered')) return
    if (!leftovers && this.transaction && ['initializing', 'awaiting-login', 'verifying'].includes(this.transaction.stage)) return
    if (this.transaction?.stage === 'recovered') this.transaction = undefined
    if (this.view.stage === 'uncertain') throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign close outcome is uncertain. Confirm the old request has ended before retrying recovery', 'operator-recovery')
    if (this.view.stage === 'paused' || (this.transaction?.attempt ?? 0) >= 3) throw new SigningError('RECOVERY_PAUSED', 'QSign recovery paused after repeated failures', 'operator-recovery')
    this.running = this.perform(signal).finally(() => { this.running = undefined })
    return this.running
  }
  private async perform(signal?: AbortSignal) {
    const http = createQSignHttpClient(this.config, { fetch: this.options.fetch })
    try {
      this.view = { ...this.view, stage: 'waiting-network' }
      await http.health(signal)
      if (signal?.aborted) throw new SigningError('STALE_CONTEXT', 'QSign recovery cancelled', 'new-attempt')
      const resumeClosed = this.transaction?.stage === 'closed'
      if (!resumeClosed) {
        const attempt = this.transaction ? this.transaction.stage === 'prepared' ? this.transaction.attempt : this.transaction.attempt + 1 : 1
        this.update('prepared', undefined, attempt)
        const archive = path.join(this.options.directory, 'archive', this.key, this.transaction!.id, String(attempt))
        this.directory(archive)
        for (const suffix of ['.lock', '.recovery.json']) {
          const record = this.read(this.file(suffix))
          if (record !== undefined) this.durable(path.join(archive, suffix.slice(1) + '.backup.json'), { record })
        }
        this.update('closing')
        await http.closeSession(this.device!, signal)
        this.update('closed')
      }
      // Durable transaction remains throughout replacement and initialization.
      const archive = path.join(this.options.directory, 'archive', this.key, this.transaction!.id, String(this.transaction!.attempt))
      for (const suffix of ['.lock', '.recovery.json']) {
        const current = this.read(this.file(suffix))
        if (current !== undefined) {
          const raw = this.read(path.join(archive, suffix.slice(1) + '.backup.json'))
          if (!raw || parse(raw).record !== current) throw new SigningError('DEVICE_IN_USE', 'QSign records changed during recovery', 'operator-recovery')
          unlinkSync(this.file(suffix))
        }
      }
      this.update('initializing')
    } catch (cause) {
      const code = cause instanceof SigningError ? cause.code : 'LOCAL_STATE_ERROR'
      if (this.transaction) {
        const uncertain = this.transaction.stage === 'closing' && !['AUTH_REJECTED', 'HTTP_UNAVAILABLE'].includes(code)
        this.update(uncertain ? 'uncertain' : ['AUTH_REJECTED', 'LOCAL_STATE_ERROR', 'DEVICE_IN_USE'].includes(code) ? 'paused' : 'prepared', code)
      } else this.view = { ...this.view, stage: ['AUTH_REJECTED', 'LOCAL_STATE_ERROR'].includes(code) ? 'paused' : 'waiting-network', lastError: code }
      throw cause instanceof SigningError ? cause : error('QSign recovery metadata could not be persisted')
    } finally { http.close() }
  }
  awaitingLogin() { if (this.transaction && this.view.stage === 'initializing') this.update('awaiting-login') }
  verifying() { if (this.transaction && this.view.stage !== 'recovered') this.update('verifying') }
  complete() { if (this.transaction && this.view.stage === 'verifying') this.update('recovered') }
  failed(code?: string) {
    if (!this.transaction) {
      if (['AUTH_REJECTED', 'LOCAL_STATE_ERROR'].includes(code ?? '')) this.view = { ...this.view, stage: 'paused', lastError: code }
      return
    }
    if (['uncertain', 'paused', 'recovered'].includes(this.view.stage)) return
    if (['AUTH_REJECTED', 'LOCAL_STATE_ERROR'].includes(code ?? '') || this.transaction.attempt >= 3) this.update('paused', code)
  }
}
