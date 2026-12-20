import type {
  NativeSignRequest,
  NativeSignSetupOptions,
  SignBackend,
  SignResult,
  SigningPhase,
  SigningStatus,
} from './types'

export interface NativeSignOperations {
  init(options: NativeSignSetupOptions): Promise<void>
  sign(request: NativeSignRequest): Promise<SignResult | null>
}

export function createNativeSignBackend(operations: NativeSignOperations): SignBackend<'native'> {
  let phase: SigningPhase = 'idle'
  let lastError: SigningStatus['lastError']

  return {
    kind: 'native',
    tokenOwnership: 'client-native',
    async init(options) {
      phase = 'preparing'
      try {
        await operations.init(options)
        phase = 'ready'
        lastError = undefined
      } catch (error) {
        phase = 'error'
        lastError = { code: 'SIGN_FAILED', message: 'Native signing initialization failed' }
        throw error
      }
    },
    async sign(request) {
      try {
        const result = await operations.sign(request)
        lastError = result ? undefined : { code: 'SIGN_FAILED', message: 'Native signing request failed' }
        return result
      } catch (error) {
        lastError = { code: 'SIGN_FAILED', message: 'Native signing request failed' }
        throw error
      }
    },
    status() {
      return {
        provider: 'native',
        phase,
        channelPending: 0,
        restartRequired: false,
        recoveryRequired: false,
        ...(lastError ? { lastError: { ...lastError } } : {}),
      }
    },
    async close() {
      phase = 'closed'
    },
  }
}
