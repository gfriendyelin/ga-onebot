import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { QSignConfig } from './config'
import { createQSignHttpClient } from './http-client'
import { SigningError, type SigningRecovery } from '../signing/types'
import { DEFAULT_PROFILE_DOCUMENT, profileRuntime } from './profile-document'
import { DEFAULT_PROFILE_FINGERPRINT } from './profile-identity'
import { resolveProfileDocument } from './profile-node'
import {
  inspectProfileSwitch,
  migrateManaged,
  migrateTransaction,
  validateLegacyManaged,
  validateManagedV2,
  validateTransaction,
  transactionIdentity,
  type AccountMemory,
  type LegacyManagedRecord,
  type LegacyTransaction,
  type ManagedRecordV2,
  type ProfileBinding,
  type RecoveryStage,
  type RecoveryTransactionV2,
  type SwitchInspection,
} from './profile-migration'

export { inspectDeviceSession } from './session-manager'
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

const error = (message: string) => new SigningError('LOCAL_STATE_ERROR', message, 'operator-recovery')
const uuid = /^[0-9a-f-]{36}$/
function parse(raw: string) {
  try { return JSON.parse(raw) } catch { throw error('Invalid QSign recovery metadata JSON') }
}
function stateError(cause: unknown) {
  if (cause instanceof SigningError) return cause
  return error(cause instanceof Error ? cause.message : 'Invalid QSign recovery metadata')
}
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

interface MigrationJournal {
  schemaVersion: 1
  id: string
  target: ProfileBinding
  files: Partial<Record<'managed' | 'transaction', { sourceDigest: string; targetDigest: string; content: string; backup: string }>>
  completed?: boolean
}

/** All mutations require the inherited kernel lock. No remote request is replayed here. */
export class QSignRecovery {
  private device?: string
  private key = ''
  private ownerInstanceId?: string
  private managed?: ManagedRecordV2
  private transaction?: RecoveryTransactionV2
  private legacy: { managed?: LegacyManagedRecord; transaction?: LegacyTransaction } = {}
  private managedFlag = false
  private enabled = false
  /** 仅表示设备归属合法且持有进程锁；与是否自动推进恢复事务无关。 */
  private bindingOwner = false
  private switch?: SwitchInspection
  private running?: Promise<void>
  private readonly binding: ProfileBinding
  private view: SigningRecovery = { stage: 'unmanaged', attempt: 0, managed: false, canAdopt: false, canRetry: false }
  constructor(private readonly config: QSignConfig, private readonly options: {
    directory: string; installationFile: string; guard?: () => boolean; fetch?: typeof fetch
  }) {
    this.binding = QSignRecovery.bindingFrom(config)
  }

  /** B5.5 的旧记录只可能属于默认预设，迁移时先绑定默认 profile，再由干净切换提交目标绑定。 */
  private static readonly legacyBinding: ProfileBinding = Object.freeze({
    profileFingerprint: DEFAULT_PROFILE_FINGERPRINT,
    runtime: profileRuntime(DEFAULT_PROFILE_DOCUMENT),
    adapter: 'qsign-linux',
    adapterVersion: 1,
  })

  /** 生效快照的版本绑定；未带 profile 的旧调用只接受默认 runtime。 */
  private static bindingFrom(config: QSignConfig): ProfileBinding {
    if (config.profile) {
      return Object.freeze({
        profileFingerprint: config.profile.profileFingerprint,
        runtime: config.profile.runtime,
        adapter: config.profile.adapter,
        adapterVersion: config.profile.adapterVersion,
      })
    }
    if (config.runtime === QSignRecovery.legacyBinding.runtime) return QSignRecovery.legacyBinding
    throw new SigningError('UNSUPPORTED_PROFILE', 'QSign recovery requires a resolved profile for this runtime', 'new-attempt')
  }

  private guard() { return (this.options.guard ?? hasInstanceGuard)() }
  private file(suffix: string) { return path.join(this.options.directory, this.key + suffix) }
  private journalPath() { return path.join(this.options.directory, '.profile-migration.json') }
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
  private durableText(file: string, text: string) {
    const next = file + '.next'
    // A crash before rename can leave a complete or partial staging file.
    if (existsSync(next)) { this.read(next); unlinkSync(next) }
    const fd = openSync(next, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    try { writeFileSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(next, file)
    if (process.platform !== 'win32') {
      const dir = openSync(path.dirname(file), constants.O_RDONLY | constants.O_DIRECTORY)
      try { fsyncSync(dir) } finally { closeSync(dir) }
    }
  }
  private durable(file: string, value: unknown) {
    this.durableText(file, JSON.stringify(value) + '\n')
  }
  private installation(create = false): string | undefined {
    let raw = this.read(this.options.installationFile)
    if (!raw && create) {
      this.durable(this.options.installationFile, { schemaVersion: 1, id: randomUUID() })
      raw = this.read(this.options.installationFile)
    }
    if (!raw) return undefined
    const value = parse(raw)
    if (value.schemaVersion !== 1 || typeof value.id !== 'string' || !uuid.test(value.id)) throw error('Invalid GA instance registration')
    return value.id
  }

  // ---- 记录装载与版本绑定 ----

  private loadRecords() {
    this.managed = undefined
    this.transaction = undefined
    this.legacy = {}
    const registration = this.read(this.file('.managed.json'))
    if (registration !== undefined) {
      const value = parse(registration)
      if (value?.schemaVersion === 2) {
        const managed = validateManagedV2(value)
        this.managed = managed
        this.ownerInstanceId = managed.instanceId
      } else {
        const legacy = validateLegacyManaged(value)
        this.legacy.managed = legacy
        this.ownerInstanceId = legacy.instanceId
      }
    } else this.ownerInstanceId = undefined
    const raw = this.read(this.file('.transaction.json'))
    if (raw !== undefined) {
      const value = validateTransaction(parse(raw))
      if (value.schemaVersion === 2) this.transaction = value
      else this.legacy.transaction = value
    }
  }

  /** B5.5 数据迁移：持锁、可恢复、保留账号与事务状态；失败时保留原文件并阻止后续远端操作。 */
  private ensureMigrated() {
    const legacyManaged = this.legacy.managed
    const legacyTransaction = this.legacy.transaction
    const journalRaw = this.read(this.journalPath())
    if (!legacyManaged && !legacyTransaction && journalRaw === undefined) return
    if (!this.guard()) throw error('QSign 数据迁移需要有效的实例进程锁，已暂停且未修改任何文件')

    const managedFile = this.file('.managed.json')
    const transactionFile = this.file('.transaction.json')
    let journal: MigrationJournal
    const legacyBinding = QSignRecovery.legacyBinding
    if (journalRaw !== undefined) {
      journal = parse(journalRaw) as MigrationJournal
      if (journal?.schemaVersion !== 1 || !uuid.test(String(journal.id)) ||
        journal.target?.profileFingerprint !== legacyBinding.profileFingerprint ||
        journal.target?.runtime !== legacyBinding.runtime || journal.target?.adapter !== legacyBinding.adapter ||
        journal.target?.adapterVersion !== legacyBinding.adapterVersion || !journal.files || typeof journal.files !== 'object') {
        throw error('QSign 迁移记录与默认预设绑定不一致，已暂停')
      }
    } else {
      journal = { schemaVersion: 1, id: randomUUID(), target: legacyBinding, files: {} }
      const archive = path.join(this.options.directory, 'archive', 'profile-migration', journal.id)
      this.directory(archive)
      for (const [kind, content, file] of [
        ['managed', legacyManaged ? this.read(managedFile) : undefined, managedFile],
        ['transaction', legacyTransaction ? this.read(transactionFile) : undefined, transactionFile],
      ] as const) {
        if (content === undefined) continue
        const backup = path.join(archive, path.basename(file) + '.pre-b56.backup.json')
        this.durableText(backup, content)
        journal.files[kind] = { sourceDigest: digest(content), targetDigest: '', content: '', backup }
      }
      if (legacyManaged) {
        const entry = journal.files.managed!
        entry.content = JSON.stringify(migrateManaged(legacyManaged, legacyBinding), null, 2) + '\n'
        entry.targetDigest = digest(entry.content)
      }
      if (legacyTransaction) {
        const entry = journal.files.transaction!
        entry.content = JSON.stringify(migrateTransaction(legacyTransaction, legacyBinding), null, 2) + '\n'
        entry.targetDigest = digest(entry.content)
      }
      this.durable(this.journalPath(), journal)
    }
    // Validate every target before touching a source file. A torn journal must
    // preserve the original records and wait for operator repair.
    for (const [kind, entry] of Object.entries(journal.files)) {
      if (!entry || typeof entry !== 'object' || typeof entry.content !== 'string' ||
        !/^[0-9a-f]{64}$/.test(String(entry.sourceDigest)) ||
        !/^[0-9a-f]{64}$/.test(String(entry.targetDigest)) ||
        digest(entry.content) !== entry.targetDigest) {
        throw error('QSign 迁移记录内容摘要不一致，已暂停且保留原文件')
      }
      try {
        const parsed = parse(entry.content)
        if (kind === 'managed') validateManagedV2(parsed)
        else if (kind === 'transaction') validateTransaction(parsed)
        else throw new Error('unknown migration file')
      } catch {
        throw error('QSign 迁移目标内容无效，已暂停且保留原文件')
      }
    }

    for (const [kind, file] of [['managed', managedFile], ['transaction', transactionFile]] as const) {
      const entry = journal.files[kind]
      if (!entry) continue
      const current = this.read(file)
      if (current !== undefined && digest(current) === entry.targetDigest) continue
      if (current === undefined || digest(current) !== entry.sourceDigest) {
        throw error('QSign 迁移期间检测到未知的文件变化，已暂停且保留原文件')
      }
      this.durableText(file, entry.content)
    }
    for (const [kind, file] of [['managed', managedFile], ['transaction', transactionFile]] as const) {
      const entry = journal.files[kind]
      if (!entry) continue
      const current = this.read(file)
      if (current === undefined || digest(current) !== entry.targetDigest) throw error('QSign 迁移提交失败，已保留迁移记录')
    }
    this.durable(this.journalPath(), { ...journal, completed: true })
    unlinkSync(this.journalPath())
    this.loadRecords()
  }

  /** 真正应用配置时按值保存完整文档；预览和只读检查不会创建快照。 */
  private archiveProfile() {
    const document = this.config.profile?.document
    if (!document || !this.guard()) return
    const directory = path.join(this.options.directory, 'profiles')
    this.directory(directory)
    const file = path.join(directory, this.binding.profileFingerprint + '.json')
    const content = JSON.stringify(document, null, 2) + '\n'
    const current = this.read(file)
    if (current !== undefined) {
      // 快照按完整协议指纹命名；id 等展示字段不同但协议内容等价时仍属同一快照，不按原文摘要判冲突。
      let existing
      try { existing = resolveProfileDocument(parse(current)) } catch { throw error('同名版本快照无法解析，拒绝覆盖') }
      if (existing.profileFingerprint !== this.binding.profileFingerprint) throw error('同名版本快照内容冲突，拒绝覆盖')
      return
    }
    this.durableText(file, content)
  }

  /** 所有归属记录写入共用同一套写前校验，超限或结构非法时保留原文件。 */
  private writeManaged(next: ManagedRecordV2) {
    let valid: ManagedRecordV2
    try { valid = validateManagedV2(next) } catch (cause) { throw error(cause instanceof Error ? cause.message : 'Invalid QSign device registration') }
    if (JSON.stringify(valid).length > 8192) throw error('QSign 账号记忆超过大小上限，已拒绝写入')
    this.durable(this.file('.managed.json'), valid)
    this.managed = valid
  }

  private commitBinding() {
    if (!this.managed || this.managed.activeProfile.profileFingerprint === this.binding.profileFingerprint) {
      this.archiveProfile()
      return
    }
    const accounts: Record<string, AccountMemory> = { ...this.managed.accounts }
    accounts[this.binding.profileFingerprint] ??= { runtime: this.binding.runtime, resumeAllowed: true }
    this.writeManaged({ ...this.managed, activeProfile: this.binding, accounts })
    this.archiveProfile()
  }

  /** 干净切换后，旧版本的终态事务归档，不能继续显示为新版本的恢复结果。 */
  private archiveRecoveredTransaction() {
    const file = this.file('.transaction.json')
    const raw = this.read(file)
    if (raw === undefined) { this.transaction = undefined; return }
    let value
    try { value = validateTransaction(parse(raw)) } catch (cause) { throw stateError(cause) }
    if (value.stage !== 'recovered' ||
      ('profileFingerprint' in value && value.profileFingerprint === this.binding.profileFingerprint)) return
    const archive = path.join(this.options.directory, 'archive', this.key, value.id, 'recovered')
    this.directory(archive)
    this.durableText(path.join(archive, 'transaction.json'), raw)
    unlinkSync(file)
    this.transaction = undefined
  }

  private leftovers() {
    return {
      lockPresent: !!lstatSync(this.file('.lock'), { throwIfNoEntry: false }),
      recoveryPresent: !!lstatSync(this.file('.recovery.json'), { throwIfNoEntry: false }),
    }
  }

  private refreshSwitch() {
    const { lockPresent, recoveryPresent } = this.leftovers()
    this.switch = this.enabled ? inspectProfileSwitch({
      managed: this.managed,
      transaction: this.transaction ?? this.legacy.transaction,
      lockPresent,
      recoveryPresent,
      target: this.binding,
    }) : undefined
  }

  private refreshView() {
    const stage = !this.enabled
      ? 'disabled'
      : this.switch && !this.switch.allowed
        ? 'paused'
        : this.transaction?.stage ?? (this.managedFlag ? 'ready' : 'unmanaged')
    this.view = {
      stage,
      attempt: this.transaction?.attempt ?? 0,
      managed: this.managedFlag,
      canAdopt: this.enabled && !this.managedFlag,
      canRetry: this.enabled && this.managedFlag && !this.running && this.switch?.allowed !== false,
      ...(this.transaction ? { startedAt: this.transaction.startedAt, updatedAt: this.transaction.updatedAt, ...(this.transaction.lastError ? { lastError: this.transaction.lastError } : {}) } : {}),
      ...(this.switch && !this.switch.allowed && !this.transaction?.lastError ? { lastError: 'PROFILE_MISMATCH' } : {}),
      ...(this.managed?.activeProfile ? { activeProfile: { profileFingerprint: this.managed.activeProfile.profileFingerprint, runtime: this.managed.activeProfile.runtime } } : {}),
      targetProfile: { profileFingerprint: this.binding.profileFingerprint, runtime: this.binding.runtime },
      ...(this.switch && !this.switch.allowed ? { profileMismatch: { oldRuntime: this.switch.oldRuntime, newRuntime: this.switch.newRuntime, stage: this.switch.stage } } : {}),
    }
  }

  select(device: string) {
    if (!/^[0-9a-f]{32}$/.test(device)) throw error('Invalid recovery device')
    if (this.running && this.device !== device) throw error('Recovery is already running for another device')
    // A failed load for a second device must not retain rights from the first one.
    this.managed = undefined
    this.transaction = undefined
    this.legacy = {}
    this.ownerInstanceId = undefined
    this.bindingOwner = false
    this.managedFlag = false
    this.switch = undefined
    this.view = { stage: 'unmanaged', attempt: 0, managed: false, canAdopt: false, canRetry: false }
    this.device = device
    this.key = createHash('sha256').update(this.config.baseUrl + '\0' + device).digest('hex')
    const guarded = this.guard()
    this.enabled = !!this.config.autoRecover && guarded
    this.bindingOwner = false
    if (guarded) {
      const st = lstatSync(this.options.directory, { throwIfNoEntry: false })
      if (st && (!st.isDirectory() || st.isSymbolicLink())) throw error('QSign recovery directory must not be a link')
    }
    // 归属核对是只读的：即使关闭自动恢复，也必须知道当前运行版本是否拥有该设备。
    const installation = guarded ? this.installation() : undefined
    try {
      this.loadRecords()
    } catch (cause) { throw stateError(cause) }
    this.bindingOwner = !!installation && this.ownerInstanceId === installation
    const owned = this.bindingOwner
    // 迁移必须以本实例已取得该设备归属为前提；只有未完成迁移日志时，即使数据文件已是 schema 2 也要先完成核对。
    const journalPresent = !!lstatSync(this.journalPath(), { throwIfNoEntry: false })
    if (owned && (journalPresent || this.legacy.managed || this.legacy.transaction)) {
      try { this.ensureMigrated() } catch (cause) { throw stateError(cause) }
    }
    this.managedFlag = this.bindingOwner
    // A restarted process cannot tell whether a dispatched close finished. 没有有效锁或归属时保持只读。
    const currentTransaction = (this as unknown as { transaction?: RecoveryTransactionV2 }).transaction
    if (owned && currentTransaction && currentTransaction.stage === 'closing') {
      const uncertainTransaction = { ...currentTransaction, stage: 'uncertain' as const }
      this.transaction = uncertainTransaction
      this.durable(this.file('.transaction.json'), uncertainTransaction)
    }
    this.refreshSwitch()
    this.refreshView()
  }

  status(): SigningRecovery { return { ...this.view } }

  selectStoredDevice() {
    if (!this.config.autoRecover || !this.guard()) return
    const file = path.join(path.dirname(this.options.directory), 'machine_guid.bin')
    const st = lstatSync(file, { throwIfNoEntry: false })
    if (st?.isFile() && !st.isSymbolicLink() && st.size === 16) this.select(readFileSync(file).toString('hex'))
  }

  private account(): AccountMemory | undefined {
    return this.managed?.accounts[this.binding.profileFingerprint]
  }

  canResumeAccount() {
    if (!this.managedFlag || !this.guard() || !this.device || this.switch?.allowed === false) return false
    return this.account()?.resumeAllowed !== false
  }

  matchesDevice(guid: string) { return this.canResumeAccount() && guid === this.device }

  selectedAccount(): string | undefined {
    if (!this.canResumeAccount()) return undefined
    const account = this.account()?.lastUin
    return typeof account === 'string' && /^[1-9][0-9]{0,9}$/.test(account) && Number(account) <= 0xffffffff ? account : undefined
  }

  rememberAccount(uin?: string) {
    if (!this.managedFlag || !this.guard() || !this.device || !this.managed) return
    if (this.switch?.allowed === false) throw error('当前设备仍绑定旧版本配置，请先切回旧配置完成收尾')
    if (uin !== undefined && (!/^[1-9][0-9]{0,9}$/.test(uin) || Number(uin) > 0xffffffff)) throw error('Invalid recovery account')
    const accounts: Record<string, AccountMemory> = {
      ...this.managed.accounts,
      [this.binding.profileFingerprint]: {
        runtime: this.binding.runtime,
        resumeAllowed: uin !== undefined,
        ...(uin ? { lastUin: uin } : {}),
      },
    }
    this.writeManaged({ ...this.managed, activeProfile: this.binding, accounts })
  }

  closingClient() { if (this.managedFlag && this.guard()) this.view = { ...this.view, stage: 'closing-client' } }

  registerFresh() {
    if (!this.device || !this.guard() || !this.installation()) return
    if (this.read(this.file('.managed.json')) === undefined && this.read(this.file('.lock')) === undefined && this.read(this.file('.recovery.json')) === undefined && this.read(this.file('.transaction.json')) === undefined && this.read(this.journalPath()) === undefined) {
      this.directory(this.options.directory)
      this.archiveProfile()
      this.writeManaged({
        schemaVersion: 2,
        instanceId: this.installation()!,
        activeProfile: this.binding,
        accounts: { [this.binding.profileFingerprint]: { runtime: this.binding.runtime, resumeAllowed: true } },
      })
      this.select(this.device)
    }
  }

  adopt() {
    if (!this.device || !this.config.autoRecover || !this.guard() || this.running) throw error('QSign device cannot be adopted without the instance lock')
    // 接管一个已停止的旧副本不等于允许改变旧事务的版本归属。
    // 旧事务或物理标记尚存时，必须先按旧版本完成收尾，不能在写入新绑定后再检查。
    const transaction = this.transaction ?? this.legacy.transaction
    const active = this.managed?.activeProfile ?? (this.legacy.managed ? QSignRecovery.legacyBinding : undefined)
    const { lockPresent, recoveryPresent } = this.leftovers()
    const unfinished = !!transaction && transaction.stage !== 'recovered'
    const identity = transactionIdentity(transaction, this.binding)
    const activeMatches = !active || (active.profileFingerprint === this.binding.profileFingerprint && active.runtime === this.binding.runtime)
    const terminalHistory = !unfinished && !!transaction
    // Terminal history never authorizes a switch. Existing active ownership and the
    // current target must agree before any marker can be adopted.
    const markersOwnedByTarget = activeMatches && (identity === 'owned' || identity === 'unknown' || terminalHistory)
    if (lstatSync(this.journalPath(), { throwIfNoEntry: false }) && !this.bindingOwner) {
      throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign 迁移记录尚未核对，暂不能接管设备', 'operator-recovery', { operation: 'adopt' })
    }
    if ((unfinished || lockPresent || recoveryPresent) && !markersOwnedByTarget) {
      throw new SigningError('REMOTE_STATE_UNCERTAIN', '当前设备上有其他版本未结束的恢复状态，请先切回该版本完成收尾后再接管', 'operator-recovery', { operation: 'adopt' })
    }
    this.directory(this.options.directory)
    this.archiveProfile()
    const accounts: Record<string, AccountMemory> = this.managed?.accounts ?? {
      [this.binding.profileFingerprint]: {
        runtime: this.binding.runtime,
        resumeAllowed: this.legacy.managed?.resumeAllowed !== false,
        ...(this.legacy.managed?.lastUin ? { lastUin: this.legacy.managed.lastUin } : {}),
      },
    }
    this.writeManaged({
      schemaVersion: 2,
      instanceId: this.installation(true)!,
      activeProfile: this.binding,
      accounts,
    })
    this.select(this.device)
  }

  canAutoRetry(code?: string) {
    return this.config.autoRecover && this.guard() && this.managedFlag && this.switch?.allowed !== false &&
      !['uncertain', 'paused'].includes(this.view.stage) &&
      !['AUTH_REJECTED', 'LOCAL_STATE_ERROR', 'CONFIG_INVALID', 'UNSUPPORTED_PROFILE', 'RESTART_REQUIRED'].includes(code ?? '') &&
      (this.view.stage === 'recovered' || (this.transaction?.attempt ?? 0) < 3)
  }

  retry() {
    if (!this.guard() || !this.managedFlag || this.running) throw error('QSign recovery cannot be retried now')
    if (this.switch?.allowed === false) throw new SigningError('REMOTE_STATE_UNCERTAIN', this.switch.reason ?? '请先切回旧配置完成收尾', 'operator-recovery')
    // Explicit user request, including acknowledgement of an uncertain close.
    if (this.transaction) { this.transaction = undefined; this.update('prepared', undefined, 1) }
    else this.view = { ...this.view, stage: 'ready', lastError: undefined }
  }

  private update(stage: RecoveryStage, lastError?: string, attempt = this.transaction?.attempt ?? 1) {
    if (!this.guard()) throw error('QSign recovery lost the instance lock')
    const stamp = Date.now()
    this.transaction = {
      schemaVersion: 2, id: this.transaction?.id ?? randomUUID(), attempt, stage,
      startedAt: this.transaction?.startedAt ?? stamp, updatedAt: stamp,
      profileFingerprint: this.binding.profileFingerprint, runtime: this.binding.runtime,
      ...(lastError ? { lastError } : {}),
    }
    this.view = { ...this.view, stage, attempt, startedAt: this.transaction.startedAt, updatedAt: stamp, lastError }
    try { this.durable(this.file('.transaction.json'), this.transaction) }
    catch { this.view = { ...this.view, stage: 'paused', lastError: 'LOCAL_STATE_ERROR' }; throw error('QSign recovery transaction could not be persisted') }
  }

  async prepare(signal?: AbortSignal) {
    if (!this.device || !this.guard()) return
    if (this.transaction && this.transaction.stage !== 'recovered' && !this.bindingOwner) {
      throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign 恢复事务不属于当前实例，已暂停自动接管', 'operator-recovery', { operation: 'prepare' })
    }
    if (!this.config.autoRecover || !this.managedFlag) {
      // 关闭自动恢复只禁止“推进恢复”，不禁止在干净切换时维护版本登记。
      if (this.bindingOwner && !this.running) {
        const { lockPresent, recoveryPresent } = this.leftovers()
        const inspection = inspectProfileSwitch({
          managed: this.managed,
          transaction: this.transaction ?? this.legacy.transaction,
          lockPresent,
          recoveryPresent,
          target: this.binding,
        })
        if (!inspection.allowed) {
          this.view = { ...this.view, stage: 'paused', lastError: 'PROFILE_MISMATCH' }
          throw new SigningError('REMOTE_STATE_UNCERTAIN', inspection.reason ?? '当前设备存在其他版本未结束的恢复状态', 'operator-recovery', { operation: 'profile-switch' })
        }
        // 旧格式或残留迁移日志必须先完成一致性处理，不能绕过检查直接写新绑定。
        const journalPresent = !!lstatSync(this.journalPath(), { throwIfNoEntry: false })
        if (journalPresent || this.legacy.managed || this.legacy.transaction) {
          if (this.binding.profileFingerprint === QSignRecovery.legacyBinding.profileFingerprint &&
            (!this.transaction?.stage || this.transaction?.stage === 'recovered')) {
            try { this.ensureMigrated() } catch (cause) { throw stateError(cause) }
            this.refreshSwitch()
            this.refreshView()
          } else {
            throw error('QSign 本地元数据迁移尚未完成，已拒绝切换版本绑定')
          }
        }
        if (!lockPresent && !recoveryPresent && (!this.transaction || this.transaction.stage === 'recovered')) {
          this.archiveProfile()
          this.archiveRecoveredTransaction()
          this.commitBinding()
          this.refreshView()
        }
      }
      return
    }
    if (this.running) return this.running
    // 迁移未完成时禁止发出任何会改变远端状态的请求。
    try { this.ensureMigrated() } catch (cause) { throw stateError(cause) }
    this.refreshSwitch()
    if (this.switch?.allowed === false) {
      this.view = { ...this.view, stage: 'paused', lastError: 'PROFILE_MISMATCH' }
      throw new SigningError('REMOTE_STATE_UNCERTAIN', this.switch.reason ?? '当前设备存在其他版本未结束的恢复状态', 'operator-recovery', { operation: 'profile-switch' })
    }
    const leftovers = this.read(this.file('.lock')) !== undefined || this.read(this.file('.recovery.json')) !== undefined
    if (!leftovers && (!this.transaction || this.transaction.stage === 'recovered')) {
      this.archiveProfile()
      this.archiveRecoveredTransaction()
      this.commitBinding()
      this.refreshView()
      return
    }
    if (!leftovers && this.transaction && ['initializing', 'awaiting-login', 'verifying'].includes(this.transaction.stage)) {
      this.commitBinding()
      this.refreshView()
      return
    }
    if (this.transaction?.stage === 'recovered') this.transaction = undefined
    if (this.view.stage === 'uncertain') throw new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign close outcome is uncertain. Confirm the old request has ended before retrying recovery', 'operator-recovery')
    if (this.view.stage === 'paused' || ((this.transaction?.attempt ?? 0) >= 3 && this.transaction?.stage !== 'closed')) throw new SigningError('RECOVERY_PAUSED', 'QSign recovery paused after repeated failures', 'operator-recovery')
    // Check the destination snapshot before any close request or marker cleanup.
    this.archiveProfile()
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
      // 旧标记已收尾、切换前检查通过后才更新设备绑定。
      this.commitBinding()
      this.update('initializing')
    } catch (cause) {
      const code = cause instanceof SigningError ? cause.code : 'LOCAL_STATE_ERROR'
      if (this.transaction?.stage === 'closed' && code !== 'DEVICE_IN_USE') {
        this.view = { ...this.view, stage: 'closed', lastError: code }
      } else if (this.transaction) {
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
    if (!this.managedFlag || !this.bindingOwner || !this.guard() || this.switch?.allowed === false) return
    if (!this.transaction) {
      if (['AUTH_REJECTED', 'LOCAL_STATE_ERROR'].includes(code ?? '')) this.view = { ...this.view, stage: 'paused', lastError: code }
      return
    }
    if (['uncertain', 'paused', 'recovered'].includes(this.view.stage)) return
    if (['AUTH_REJECTED', 'LOCAL_STATE_ERROR'].includes(code ?? '') || this.transaction.attempt >= 3) this.update('paused', code)
  }
}
