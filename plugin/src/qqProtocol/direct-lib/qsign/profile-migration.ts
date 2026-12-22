import type { ResolvedQSignProfile } from './profile-adapters'
import {
  RECOVERY_STAGES, isProfileBinding as checkBinding, validateLegacyManaged as checkLegacy,
  validateManagedV2 as checkManaged, validateTransaction as checkTx, transactionIdentity as checkIdentity,
  migrateManaged as migrateManagedValue, migrateTransaction as migrateTransactionValue,
  inspectProfileSwitch as inspectSwitchValue,
} from './state-validation.js'
import type {
  ProfileBinding, ManagedRecordV2, LegacyManagedRecord, RecoveryTransactionV2, LegacyTransaction,
  RecoveryStage, AccountMemory, TransactionIdentity,
} from './state-validation.js'
export { RECOVERY_STAGES }
export type { ProfileBinding, ManagedRecordV2, LegacyManagedRecord, RecoveryTransactionV2, LegacyTransaction, RecoveryStage, AccountMemory, TransactionIdentity }
export const PROFILE_SWITCH = 'profile-switch'
export const bindingOf = (profile: ResolvedQSignProfile): ProfileBinding => Object.freeze({
  profileFingerprint: profile.profileFingerprint, runtime: profile.runtime,
  adapter: 'qsign-linux', adapterVersion: 1,
})
export const transactionIdentity = checkIdentity
export const isProfileBinding = checkBinding
export const validateLegacyManaged = checkLegacy
export const validateManagedV2 = checkManaged
export const validateTransaction = checkTx
export const migrateManaged = migrateManagedValue as (legacy: LegacyManagedRecord, target: ProfileBinding) => ManagedRecordV2
export const migrateTransaction = migrateTransactionValue as (legacy: LegacyTransaction, target: ProfileBinding) => RecoveryTransactionV2
export interface SwitchInspection {
  readonly allowed: boolean
  readonly dirty: boolean
  readonly reason?: string
  readonly oldRuntime?: string
  readonly newRuntime: string
  readonly stage?: string
  readonly inconsistent?: boolean
}
export const inspectProfileSwitch = inspectSwitchValue as (input: {
  managed?: ManagedRecordV2 | LegacyManagedRecord
  transaction?: LegacyTransaction | RecoveryTransactionV2
  lockPresent: boolean
  recoveryPresent: boolean
  target: ProfileBinding
  previous?: ProfileBinding
}) => SwitchInspection
