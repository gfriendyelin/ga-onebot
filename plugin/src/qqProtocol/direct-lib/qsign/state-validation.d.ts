export declare const RECOVERY_STAGES: readonly [
  'prepared', 'closing', 'closed', 'initializing', 'awaiting-login', 'verifying', 'uncertain', 'paused', 'recovered',
]
export type RecoveryStage = typeof RECOVERY_STAGES[number]
export interface ProfileBinding {
  readonly profileFingerprint: string
  readonly runtime: string
  readonly adapter: 'qsign-linux'
  readonly adapterVersion: 1
}
export interface AccountMemory {
  runtime: string
  resumeAllowed: boolean
  lastUin?: string
}
export interface ManagedRecordV2 {
  schemaVersion: 2
  instanceId: string
  activeProfile: ProfileBinding
  accounts: Record<string, AccountMemory>
}
export interface LegacyManagedRecord {
  schemaVersion: 1
  instanceId: string
  resumeAllowed?: boolean
  lastUin?: string
}
export interface RecoveryTransactionV2 {
  schemaVersion: 2
  id: string
  attempt: number
  stage: RecoveryStage
  startedAt: number
  updatedAt: number
  lastError?: string
  profileFingerprint: string
  runtime: string
}
export interface LegacyTransaction {
  schemaVersion: 1
  id: string
  attempt: number
  stage: RecoveryStage
  startedAt: number
  updatedAt: number
  lastError?: string
}
export function isProfileBinding(value: unknown): value is ProfileBinding
export function validateLegacyManaged(value: unknown): LegacyManagedRecord
export function validateManagedV2(value: unknown): ManagedRecordV2
export type TransactionIdentity = 'owned' | 'foreign' | 'unknown'
export function transactionIdentity(
  transaction: LegacyTransaction | RecoveryTransactionV2 | undefined,
  target: ProfileBinding,
): TransactionIdentity
export function validateTransaction(value: unknown): LegacyTransaction | RecoveryTransactionV2
export function sameProfile(left: ProfileBinding | undefined, right: ProfileBinding | undefined): boolean
export const LEGACY_BINDING: ProfileBinding
export function migrateManaged(legacy: LegacyManagedRecord, target: ProfileBinding): ManagedRecordV2
export function migrateTransaction(legacy: LegacyTransaction, target: ProfileBinding): RecoveryTransactionV2
export interface SwitchInspection {
  readonly allowed: boolean
  readonly dirty: boolean
  readonly reason?: string
  readonly oldRuntime?: string
  readonly newRuntime: string
  readonly stage?: RecoveryStage
  readonly inconsistent?: boolean
}
export function inspectProfileSwitch(input: {
  managed?: ManagedRecordV2 | LegacyManagedRecord
  transaction?: LegacyTransaction | RecoveryTransactionV2
  lockPresent: boolean
  recoveryPresent: boolean
  target: ProfileBinding
  previous?: ProfileBinding
}): SwitchInspection
