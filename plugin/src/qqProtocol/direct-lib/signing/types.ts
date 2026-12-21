import type { RelayPacket, SignLog } from '../../../native/sign-types'

export type ProviderKind = 'native' | 'qsign'
export type RuntimeId = 'linux-3.2.36-55173'

export interface SignResult {
  sign: Buffer
  token: Buffer
  extra: Buffer
}

export interface NativeSignSetupOptions {
  botVersion: string
  authToken: string
  machineGuid: Buffer
  uin?: number
  cdn?: string
  sendPacket: (packet: RelayPacket) => Promise<Buffer>
  logger?: (log: SignLog) => void
  onRefused?: (detail: string) => void
}

export interface NativeSignRequest {
  cmd: string
  src: Buffer
  seq: number
  guid?: Buffer
  qua?: string
  uin?: number
  protocolToken12B?: string
}

export interface ConnectionStamp {
  readonly connectionEpoch: number
  readonly identityEpoch: number
}

export interface QSignRequest {
  readonly purpose: 'login' | 'channel' | 'registration' | 'business'
  readonly command: string
  readonly sequence: number
  readonly body: Buffer
  readonly guid: Buffer
  readonly qua: string
  readonly uin: string
  readonly stamp: ConnectionStamp
  readonly deadlineAt: number
}

export interface RemoteIdentity {
  readonly machineId: string
  readonly uin: string
  readonly qimei: ''
}

export interface ChannelSendRequest {
  readonly signal: AbortSignal
  readonly command: string
  readonly body: Buffer
  readonly protocol: 12 | 13
  readonly encryption: 'empty' | 'd2'
  readonly stamp: ConnectionStamp
  readonly deadlineAt: number
}

export type SigningErrorCode =
  | 'CONFIG_INVALID'
  | 'UNSUPPORTED_PROFILE'
  | 'AUTH_REJECTED'
  | 'DEVICE_IN_USE'
  | 'RECOVERY_RECORD_PRESENT'
  | 'LOCAL_STATE_ERROR'
  | 'RECOVERY_PAUSED'
  | 'HTTP_UNAVAILABLE'
  | 'RESPONSE_INVALID'
  | 'SIGN_FAILED'
  | 'CHANNEL_FAILED'
  | 'DEADLINE_EXCEEDED'
  | 'STALE_CONTEXT'
  | 'RESTART_REQUIRED'
  | 'REMOTE_STATE_UNCERTAIN'

export type SigningRetry = 'safe-before-dispatch' | 'new-attempt' | 'operator-recovery'

export interface SigningErrorDetails {
  readonly endpoint?: string
  readonly httpStatus?: number
  readonly operation?: string
  readonly systemCode?: string
}

export interface SigningDiagnostics {
  readonly apiKeyConfigured: boolean
  readonly deviceKnown: boolean
  readonly leaseHeld: boolean
  readonly lockPresent?: boolean
  readonly recoveryRecordPresent?: boolean
  readonly directoryPresent?: boolean
  readonly filesystemError?: SigningErrorDetails
}

export interface SigningRecovery {
  readonly stage: 'disabled' | 'unmanaged' | 'ready' | 'closing-client' | 'waiting-network' | 'prepared' | 'closing' | 'closed' | 'initializing' | 'awaiting-login' | 'verifying' | 'uncertain' | 'paused' | 'recovered'
  readonly attempt: number
  readonly managed: boolean
  readonly canAdopt: boolean
  readonly canRetry: boolean
  readonly startedAt?: number
  readonly updatedAt?: number
  readonly lastError?: string
}

export class SigningError extends Error {
  constructor(
    readonly code: SigningErrorCode,
    message: string,
    readonly retry: SigningRetry,
    readonly details?: Readonly<SigningErrorDetails>,
  ) {
    super(message)
    this.name = 'SigningError'
  }
}

export type SigningPhase =
  | 'idle'
  | 'preparing'
  | 'ready'
  | 'waiting-connection'
  | 'prelogin'
  | 'authenticating'
  | 'channel-preparing'
  | 'registering'
  | 'online'
  | 'suspended'
  | 'error'
  | 'recovery-required'
  | 'closed'

export interface SigningStatus {
  readonly provider: ProviderKind
  readonly phase: SigningPhase
  readonly runtime?: RuntimeId
  readonly channelPending: number
  readonly channelDeferred?: number
  readonly httpBusy?: boolean
  readonly restartRequired: boolean
  readonly recoveryRequired: boolean
  readonly lastError?: Readonly<{ code: SigningErrorCode; message: string; details?: Readonly<SigningErrorDetails> }>
  readonly diagnostics?: SigningDiagnostics
  readonly recovery?: SigningRecovery
}

export interface BackendContext {
  readonly signal: AbortSignal
  readonly sendChannel: (request: ChannelSendRequest) => Promise<Buffer>
  readonly reportError: (error: SigningError) => void
}

interface BackendInputs {
  native: { init: NativeSignSetupOptions; sign: NativeSignRequest }
  qsign: { init: BackendContext; sign: QSignRequest }
}

export type BackendInitInput<Kind extends ProviderKind> = BackendInputs[Kind]['init']
export type BackendSignInput<Kind extends ProviderKind> = BackendInputs[Kind]['sign']

export interface SignBackend<Kind extends ProviderKind> {
  readonly kind: Kind
  readonly tokenOwnership: Kind extends 'native' ? 'client-native' : 'remote-sdk'
  init(input: BackendInitInput<Kind>): Promise<void>
  sign(input: BackendSignInput<Kind>): Promise<SignResult | null>
  status(): SigningStatus
  close(): Promise<void>
}

export interface QSignProvider extends SignBackend<'qsign'> {
  /** Planned plugin stop only. Keep the current socket and device lease until it settles. */
  prepareShutdown(): Promise<void>
  attachConnection(stamp: ConnectionStamp, identity: RemoteIdentity): Promise<void>
  beforeRegister(stamp: ConnectionStamp, identity: RemoteIdentity): Promise<void>
  markOnline(stamp: ConnectionStamp): void
  detachConnection(stamp: ConnectionStamp): void
}
