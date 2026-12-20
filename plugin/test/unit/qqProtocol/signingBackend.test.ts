import { describe, expect, it, vi } from 'vitest'
import { createNativeSignBackend } from '../../../src/qqProtocol/direct-lib/signing/native-backend'
import { createSigningRuntime } from '../../../src/qqProtocol/direct-lib/signing/runtime'
import type {
  NativeSignSetupOptions,
  SignBackend,
  SignResult,
} from '../../../src/qqProtocol/direct-lib/signing/types'

function setupOptions(authToken = 'fixture-token'): NativeSignSetupOptions {
  return {
    botVersion: 'fixture',
    authToken,
    machineGuid: Buffer.alloc(16, 0x11),
    sendPacket: vi.fn(async () => Buffer.from('reply')),
  }
}

function signRequest() {
  return {
    cmd: 'wtlogin.login',
    src: Buffer.from('request'),
    seq: 123,
    guid: Buffer.alloc(16, 0x22),
    qua: 'fixture-qua',
    uin: 10001,
    protocolToken12B: 'token-123456',
  }
}

function signResult(): SignResult {
  return { sign: Buffer.from('signature'), token: Buffer.alloc(0), extra: Buffer.from('extra') }
}

describe('Native backend adapter', () => {
  it('starts without calling injected operations and forwards setup and signing inputs unchanged', async () => {
    const operations = { init: vi.fn(async () => {}), sign: vi.fn(async () => signResult()) }
    const backend = createNativeSignBackend(operations)
    expect(backend.status().phase).toBe('idle')
    expect(operations.init).not.toHaveBeenCalled()
    expect(operations.sign).not.toHaveBeenCalled()
    expect(backend.tokenOwnership).toBe('client-native')

    const options = setupOptions()
    const request = signRequest()
    await backend.init(options)
    const result = await backend.sign(request)
    expect(operations.init).toHaveBeenCalledExactlyOnceWith(options)
    expect(operations.init.mock.calls[0][0]).toBe(options)
    expect(operations.sign).toHaveBeenCalledExactlyOnceWith(request)
    expect(result?.token).toHaveLength(0)
    expect(backend.status().phase).toBe('ready')
  })

  it('propagates initialization failures without exposing credentials in status, then accepts a retry', async () => {
    const failure = new Error('fixture-token rejected')
    const init = vi.fn<SignBackend<'native'>['init']>().mockRejectedValueOnce(failure).mockResolvedValue(undefined)
    const backend = createNativeSignBackend({ init, sign: async () => signResult() })
    await expect(backend.init(setupOptions())).rejects.toBe(failure)
    expect(backend.status().phase).toBe('error')
    expect(JSON.stringify(backend.status())).not.toContain('fixture-token')
    await backend.init(setupOptions('replacement-token'))
    expect(backend.status().phase).toBe('ready')
    expect(backend.status().lastError).toBeUndefined()
  })

  it('preserves null signing failures and returns independent status snapshots', async () => {
    const sign = vi.fn<SignBackend<'native'>['sign']>().mockResolvedValueOnce(null).mockResolvedValue(signResult())
    const backend = createNativeSignBackend({ init: async () => {}, sign })
    await backend.init(setupOptions())
    await expect(backend.sign(signRequest())).resolves.toBeNull()
    const status = backend.status()
    expect(status.lastError?.code).toBe('SIGN_FAILED')
    Object.assign(status.lastError!, { message: 'changed externally' })
    expect(backend.status().lastError?.message).toBe('Native signing request failed')
    await backend.sign(signRequest())
    expect(backend.status().lastError).toBeUndefined()
  })
})

describe('signing runtime lifecycle', () => {
  it('coalesces the same pending initialization and serializes different setup inputs', async () => {
    const pending = Promise.withResolvers<void>()
    const init = vi.fn<SignBackend<'native'>['init']>()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue(undefined)
    const runtime = createSigningRuntime(createNativeSignBackend({ init, sign: async () => signResult() }))
    const firstOptions = setupOptions()
    const secondOptions = setupOptions('replacement-token')
    const first = runtime.init(firstOptions)
    expect(runtime.init(firstOptions)).toBe(first)
    const second = runtime.init(secondOptions)
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1))
    pending.resolve()
    await Promise.all([first, second])
    expect(init.mock.calls.map(([options]) => options.authToken)).toEqual(['fixture-token', 'replacement-token'])
  })

  it('does not poison queued initialization after an earlier failure', async () => {
    const failure = new Error('initialization failed')
    const init = vi.fn<SignBackend<'native'>['init']>().mockRejectedValueOnce(failure).mockResolvedValue(undefined)
    const runtime = createSigningRuntime(createNativeSignBackend({ init, sign: async () => signResult() }))
    const first = runtime.init(setupOptions())
    const second = runtime.init(setupOptions('replacement-token'))
    await expect(first).rejects.toBe(failure)
    await expect(second).resolves.toBeUndefined()
    expect(runtime.status().phase).toBe('ready')
  })

  it('permits signing to reenter during initialization without waiting for its own init promise', async () => {
    const expected = signResult()
    const sign = vi.fn(async () => expected)
    const runtime = createSigningRuntime(createNativeSignBackend({
      init: async () => {
        await expect(runtime.sign(signRequest())).resolves.toBe(expected)
      },
      sign,
    }))
    await runtime.init(setupOptions())
    expect(sign).toHaveBeenCalledTimes(1)
  })

  it('rejects a late signing result after close and closes the backend only once', async () => {
    const pending = Promise.withResolvers<SignResult | null>()
    const backend = createNativeSignBackend({ init: async () => {}, sign: () => pending.promise })
    const close = vi.spyOn(backend, 'close')
    const runtime = createSigningRuntime(backend)
    await runtime.init(setupOptions())
    const signing = runtime.sign(signRequest())
    const rejected = expect(signing).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    const closing = runtime.close()
    expect(runtime.close()).toBe(closing)
    pending.resolve(signResult())
    await rejected
    await closing
    expect(close).toHaveBeenCalledTimes(1)
    expect(runtime.status().phase).toBe('closed')
    await expect(runtime.init(setupOptions())).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await expect(runtime.sign(signRequest())).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
  })

  it('cancels queued initialization when close begins while allowing the active native call to finish', async () => {
    const pending = Promise.withResolvers<void>()
    const init = vi.fn<SignBackend<'native'>['init']>().mockImplementation(() => pending.promise)
    const runtime = createSigningRuntime(createNativeSignBackend({ init, sign: async () => signResult() }))
    const first = runtime.init(setupOptions())
    const firstRejected = expect(first).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1))
    const second = runtime.init(setupOptions('replacement-token'))
    const secondRejected = expect(second).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    const closing = runtime.close()
    pending.resolve()
    await Promise.all([firstRejected, secondRejected, closing])
    expect(init).toHaveBeenCalledTimes(1)
  })

  it('keeps the provider pinned across module reload and refuses another backend without fallback', async () => {
    const native = createSigningRuntime(createNativeSignBackend({ init: async () => {}, sign: async () => signResult() }))
    await native.init(setupOptions())
    await native.close()
    vi.resetModules()
    const reloaded = await import('../../../src/qqProtocol/direct-lib/signing/runtime')
    const qsign: SignBackend<'qsign'> = {
      kind: 'qsign',
      tokenOwnership: 'remote-sdk',
      init: vi.fn(async () => {}),
      sign: vi.fn(async () => signResult()),
      close: vi.fn(async () => {}),
      status: () => ({ provider: 'qsign', phase: 'idle', channelPending: 0, restartRequired: false, recoveryRequired: false }),
    }
    const runtime = reloaded.createSigningRuntime(qsign)
    await expect(runtime.init({
      signal: new AbortController().signal,
      sendChannel: async () => Buffer.alloc(0),
      reportError: () => {},
    })).rejects.toMatchObject({ code: 'RESTART_REQUIRED' })
    expect(qsign.init).not.toHaveBeenCalled()
    expect(qsign.sign).not.toHaveBeenCalled()
  })
})
