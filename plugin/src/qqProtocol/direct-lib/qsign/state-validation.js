// QSign 恢复记录的共享只读校验：Docker 初始化与插件使用同一份规则。
// 保持无副作用，任何非法字段都抛错，调用方必须中止切换。
import { DEFAULT_PROFILE_DOCUMENT, profileRuntime } from './profile-document.js'
import { DEFAULT_PROFILE_FINGERPRINT } from './profile-identity.js'

export const RECOVERY_STAGES = ['prepared', 'closing', 'closed', 'initializing', 'awaiting-login', 'verifying', 'uncertain', 'paused', 'recovered']

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const isUUID = value => typeof value === 'string' && UUID.test(value)
export const LEGACY_BINDING = Object.freeze({
  profileFingerprint: DEFAULT_PROFILE_FINGERPRINT,
  runtime: profileRuntime(DEFAULT_PROFILE_DOCUMENT),
  adapter: DEFAULT_PROFILE_DOCUMENT.adapter,
  adapterVersion: DEFAULT_PROFILE_DOCUMENT.adapterVersion,
})

export function validateInstallation(value) {
  if (value?.schemaVersion !== 1 || !isUUID(value.id)) invalid('Invalid GA instance registration')
  return value.id
}
const UIN = /^[1-9][0-9]{0,9}$/
const RUNTIME = /^linux-((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))-([1-9][0-9]*)$/
function validRuntime(value) {
  const parts = typeof value === 'string' && value.length <= 49 && RUNTIME.exec(value)
  return !!parts && parts[1].length <= 32 && Number(parts[2]) <= 0xffffffff
}
const FINGERPRINT = /^[0-9a-f]{64}$/
const ERROR_CODE = /^[A-Z_]{1,40}$/

function invalid(message) { throw new Error(message) }

export function isProfileBinding(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const binding = value
  return typeof binding.profileFingerprint === 'string' && FINGERPRINT.test(binding.profileFingerprint) &&
    validRuntime(binding.runtime) &&
    binding.adapter === 'qsign-linux' && binding.adapterVersion === 1
}

export function validateLegacyManaged(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Invalid QSign device registration')
  const record = value
  if (record.schemaVersion !== 1 || typeof record.instanceId !== 'string' || !UUID.test(record.instanceId)) invalid('Invalid QSign device registration')
  if (record.resumeAllowed !== undefined && typeof record.resumeAllowed !== 'boolean') invalid('Invalid QSign device registration')
  if (record.lastUin !== undefined && (typeof record.lastUin !== 'string' || !UIN.test(record.lastUin) || Number(record.lastUin) > 0xffffffff)) {
    invalid('Invalid QSign device registration')
  }
  return record
}

function validateAccounts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Invalid QSign account memory')
  const accounts = value
  const keys = Object.keys(accounts)
  if (keys.length > 16) invalid('Too many QSign profile account records')
  const out = {}
  for (const key of keys) {
    if (!FINGERPRINT.test(key)) invalid('Invalid QSign account memory')
    const entry = accounts[key]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid('Invalid QSign account memory')
    if (!validRuntime(entry.runtime)) invalid('Invalid QSign account memory')
    if (typeof entry.resumeAllowed !== 'boolean') invalid('Invalid QSign account memory')
    if (entry.lastUin !== undefined && (typeof entry.lastUin !== 'string' || !UIN.test(entry.lastUin) || Number(entry.lastUin) > 0xffffffff)) {
      invalid('Invalid QSign account memory')
    }
    out[key] = {
      runtime: entry.runtime,
      resumeAllowed: entry.resumeAllowed,
      ...(entry.lastUin !== undefined ? { lastUin: entry.lastUin } : {}),
    }
  }
  return out
}

export function validateManagedV2(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Invalid QSign device registration')
  const record = value
  const instanceId = record.instanceId
  const activeProfile = record.activeProfile
  if (record.schemaVersion !== 2 || typeof instanceId !== 'string' || !UUID.test(instanceId)) invalid('Invalid QSign device registration')
  if (!isProfileBinding(activeProfile)) invalid('Invalid QSign device profile binding')
  return {
    schemaVersion: 2,
    instanceId,
    activeProfile,
    accounts: validateAccounts(record.accounts),
  }
}

/**
 * 事务版本身份：无事务为 unknown；旧格式只属于默认预设；
 * 新版事务必须指纹与 runtime 同时一致，防止自相矛盾的记录被放行。
 */
export function transactionIdentity(transaction, target) {
  if (!transaction) return 'unknown'
  if (transaction.schemaVersion === 2) {
    return transaction.profileFingerprint === target.profileFingerprint && transaction.runtime === target.runtime
      ? 'owned' : 'foreign'
  }
  return sameProfile(target, LEGACY_BINDING) ? 'owned' : 'foreign'
}

export function validateTransaction(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Invalid QSign recovery transaction')
  const tx = value
  if (typeof tx.id !== 'string' || !UUID.test(tx.id)) invalid('Invalid QSign recovery transaction')
  if (!Number.isInteger(tx.attempt) || tx.attempt < 1 || tx.attempt > 3) invalid('Invalid QSign recovery transaction')
  if (!RECOVERY_STAGES.includes(tx.stage)) invalid('Invalid QSign recovery transaction')
  if (!Number.isSafeInteger(tx.startedAt) || tx.startedAt < 0 || !Number.isSafeInteger(tx.updatedAt) || tx.updatedAt < tx.startedAt) invalid('Invalid QSign recovery transaction')
  if (tx.lastError !== undefined && (typeof tx.lastError !== 'string' || !ERROR_CODE.test(tx.lastError))) invalid('Invalid QSign recovery transaction')
  if (tx.schemaVersion === 1) {
    if (tx.profileFingerprint !== undefined || tx.runtime !== undefined) invalid('Invalid legacy QSign transaction')
    return tx
  }
  if (tx.schemaVersion !== 2) invalid('Invalid QSign recovery transaction')
  if (typeof tx.profileFingerprint !== 'string' || !FINGERPRINT.test(tx.profileFingerprint)) invalid('Invalid QSign recovery transaction')
  if (!validRuntime(tx.runtime)) invalid('Invalid QSign recovery transaction')
  return tx
}

export function sameProfile(left, right) {
  return isProfileBinding(left) && isProfileBinding(right) &&
    left.profileFingerprint === right.profileFingerprint && left.runtime === right.runtime &&
    left.adapter === right.adapter && left.adapterVersion === right.adapterVersion
}

export function migrateManaged(legacy, target) {
  validateLegacyManaged(legacy)
  if (!sameProfile(target, LEGACY_BINDING)) invalid('旧归属记录只能迁移到默认预设')
  return {
    schemaVersion: 2,
    instanceId: legacy.instanceId,
    activeProfile: LEGACY_BINDING,
    accounts: {
      [DEFAULT_PROFILE_FINGERPRINT]: {
        runtime: LEGACY_BINDING.runtime,
        resumeAllowed: legacy.resumeAllowed !== false,
        ...(legacy.lastUin ? { lastUin: legacy.lastUin } : {}),
      },
    },
  }
}

export function migrateTransaction(legacy, target) {
  if (validateTransaction(legacy).schemaVersion !== 1 || !sameProfile(target, LEGACY_BINDING)) invalid('旧恢复事务只能迁移到默认预设')
  return {
    schemaVersion: 2,
    id: legacy.id, attempt: legacy.attempt, stage: legacy.stage,
    startedAt: legacy.startedAt, updatedAt: legacy.updatedAt,
    ...(legacy.lastError ? { lastError: legacy.lastError } : {}),
    profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: LEGACY_BINDING.runtime,
  }
}

/** 终态历史只参与一致性校验。它不能代表活动标记的归属，也不能授权接管。 */
export function inspectProfileSwitch({ managed, transaction, lockPresent, recoveryPresent, target, previous }) {
  const active = managed?.schemaVersion === 1 ? LEGACY_BINDING : managed?.activeProfile
  const tx = transaction?.schemaVersion === 1 ? LEGACY_BINDING : transaction
  const pending = !!transaction && transaction.stage !== 'recovered'
  const dirty = lockPresent || recoveryPresent || pending
  const activeMatches = sameProfile(active, target)
  const oldRuntime = !activeMatches && active ? active.runtime : tx?.runtime
  const blocked = (reason, inconsistent = false) => ({
    allowed: false, dirty, oldRuntime, newRuntime: target.runtime, stage: transaction?.stage, reason, inconsistent,
  })

  // 对同一指纹出现的所有已知 runtime 逐一交叉核对，包含账号记忆和历史事务。
  const known = new Map()
  const conflict = (fingerprint, runtime) => {
    if (known.has(fingerprint)) return known.get(fingerprint) !== runtime
    known.set(fingerprint, runtime)
    return false
  }
  for (const binding of [LEGACY_BINDING, target, previous, active]) {
    if (binding && (!isProfileBinding(binding) || conflict(binding.profileFingerprint, binding.runtime))) {
      return blocked('版本指纹、runtime 或适配器互相矛盾，请核对旧版本登记', true)
    }
  }
  for (const [key, value] of Object.entries(managed?.accounts ?? {})) {
    if (conflict(key, value.runtime)) return blocked('账号记录的 runtime 与版本指纹冲突，请核对原文件', true)
  }
  if (tx && conflict(tx.profileFingerprint, tx.runtime)) return blocked('恢复事务的 runtime 与版本指纹冲突，请核对原文件', true)
  if (pending && (!active || transactionIdentity(transaction, active) !== 'owned')) {
    return blocked('旧版本未结束的恢复事务与设备登记不符，请先核对归属并完成收尾', true)
  }
  if (dirty && !activeMatches) {
    // 无登记的 B5.4 标记只允许在默认版本下由用户显式接管，绝不自动建立归属。
    if (!active && !pending && sameProfile(target, LEGACY_BINDING)) return { allowed: true, dirty, newRuntime: target.runtime }
    const detail = transaction?.stage ? `（阶段 ${transaction.stage}）` : ''
    return blocked(`旧版本 ${oldRuntime ?? '未登记'} 仍有未结束状态${detail}，请先切回旧配置完成收尾后再使用 ${target.runtime}`)
  }
  return { allowed: true, dirty, newRuntime: target.runtime }
}
