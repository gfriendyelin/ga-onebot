import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({
  loadMachineGuidSync: () => Buffer.alloc(16, 0x11),
}))

vi.mock('../../../src/qqProtocol/direct-lib/sign', async original => ({
  ...await original<object>(),
  setupSign: vi.fn(async () => {}),
}))

import { DirectProtocolClient } from '../../../src/qqProtocol/direct-lib/client'
import { setupSign } from '../../../src/qqProtocol/direct-lib/sign'

function setupClient(client: DirectProtocolClient): Promise<void> {
  return (client as unknown as { ensureSignSetup(): Promise<void> }).ensureSignSetup()
}

describe('Direct client signing setup', () => {
  it('retries a rejected setup instead of treating it as already initialized', async () => {
    const client = new DirectProtocolClient({ authToken: 'fixture-token' })
    const failure = new Error('fixture init failure')
    vi.mocked(setupSign).mockRejectedValueOnce(failure)
    await expect(setupClient(client)).rejects.toBe(failure)
    await setupClient(client)
    await setupClient(client)
    expect(setupSign).toHaveBeenCalledTimes(2)
  })

  it('shares an in-flight setup and exposes failures to all concurrent callers', async () => {
    const pending = Promise.withResolvers<void>()
    vi.mocked(setupSign).mockImplementationOnce(() => pending.promise)
    const client = new DirectProtocolClient({ authToken: 'fixture-token' })
    const first = setupClient(client)
    const second = setupClient(client)
    const failure = new Error('fixture init failure')
    const firstRejected = expect(first).rejects.toBe(failure)
    const secondRejected = expect(second).rejects.toBe(failure)
    expect(setupSign).toHaveBeenCalledTimes(1)
    pending.reject(failure)
    await Promise.all([firstRejected, secondRejected])
    await setupClient(client)
    expect(setupSign).toHaveBeenCalledTimes(2)
  })

  it('preserves the original no-auth-token setup gate', async () => {
    const client = new DirectProtocolClient()
    await setupClient(client)
    expect(setupSign).not.toHaveBeenCalled()
  })
})
