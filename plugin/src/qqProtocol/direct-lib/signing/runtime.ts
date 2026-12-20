import { SigningError } from './types'
import type {
  BackendInitInput,
  BackendSignInput,
  ProviderKind,
  SignBackend,
  SignResult,
  SigningStatus,
} from './types'

const selectionKey = Symbol.for('@luckylillia/plugin-nt-protocol/signing-provider')
const processRegistry = globalThis as typeof globalThis & {
  [selectionKey]?: { provider: ProviderKind }
}

export interface SigningRuntime<Kind extends ProviderKind> {
  readonly kind: Kind
  init(input: BackendInitInput<Kind>): Promise<void>
  sign(input: BackendSignInput<Kind>): Promise<SignResult | null>
  status(): SigningStatus
  close(): Promise<void>
}

export function createSigningRuntime<Kind extends ProviderKind>(backend: SignBackend<Kind>): SigningRuntime<Kind> {
  let closed = false
  let closeInflight: Promise<void> | undefined
  let initTail = Promise.resolve()
  const initializations = new Map<BackendInitInput<Kind>, Promise<void>>()

  const assertActive = () => {
    if (closed) throw new SigningError('STALE_CONTEXT', 'Signing runtime is closed', 'new-attempt')
    const selection = processRegistry[selectionKey]
    if (selection && selection.provider !== backend.kind) {
      throw new SigningError('RESTART_REQUIRED', 'Changing the signing provider requires a process restart', 'new-attempt')
    }
  }

  return {
    kind: backend.kind,
    init(input) {
      try {
        assertActive()
      } catch (error) {
        return Promise.reject(error)
      }
      processRegistry[selectionKey] ??= { provider: backend.kind }
      const pending = initializations.get(input)
      if (pending) return pending
      const initialization = initTail.then(async () => {
        assertActive()
        await backend.init(input)
        assertActive()
      })
      initializations.set(input, initialization)
      initTail = initialization.then(() => {}, () => {})
      const remove = () => { initializations.delete(input) }
      void initialization.then(remove, remove)
      return initialization
    },
    async sign(input) {
      assertActive()
      const result = await backend.sign(input)
      assertActive()
      return result
    },
    status() {
      const status = backend.status()
      return {
        ...status,
        ...(closed ? { phase: 'closed' as const } : {}),
        ...(status.lastError ? { lastError: { ...status.lastError } } : {}),
      }
    },
    close() {
      if (!closeInflight) {
        closed = true
        closeInflight = initTail.then(() => backend.close())
      }
      return closeInflight
    },
  }
}
