import { describe, expect, it, vi } from 'vitest'
import type { NativeSign } from '../../../src/native/sign-types'

const fixture = vi.hoisted(() => ({
  init: vi.fn<NativeSign['init']>(async () => {}),
  signRequest: vi.fn<NativeSign['signRequest']>(),
  getNativeAddon: vi.fn(),
}))

vi.mock('../../../src/native', () => ({
  getNativeAddon: () => {
    fixture.getNativeAddon()
    return { init: fixture.init, signRequest: fixture.signRequest }
  },
}))

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({
  loadMachineGuidSync: () => Buffer.alloc(16, 0x11),
}))

import { getSignStatus, requestSign, setupSign } from '../../../src/qqProtocol/direct-lib/sign'

describe('Native signing through the stable facade', () => {
  it('does not load the native addon until setup is requested', () => {
    expect(fixture.getNativeAddon).not.toHaveBeenCalled()
    expect(getSignStatus()).toMatchObject({ provider: 'native', phase: 'idle', channelPending: 0 })
  })

  it('preserves native initialization parameters, relay responses and signature bytes', async () => {
    const response = Buffer.from('qq-response')
    const sendPacket = vi.fn(async () => response)
    const logger = vi.fn()
    await setupSign({
      botVersion: 'fixture-version',
      authToken: 'fixture-token',
      machineGuid: Buffer.alloc(16, 0x22),
      uin: 10001,
      cdn: 'china',
      sendPacket,
      logger,
    })
    const [args, relay, log] = fixture.init.mock.calls[0]
    expect(args).toEqual({
      botVersion: 'fixture-version', authToken: 'fixture-token', machineGuidHex: '22'.repeat(16), uin: 10001, cdn: 'china',
    })
    const packet = { cmd: 'relay.command', body: Buffer.from('relay-body'), signToken: 'relay-token' }
    await expect(relay(packet)).resolves.toBe(response)
    expect(sendPacket).toHaveBeenCalledExactlyOnceWith(packet)
    log({ level: 'warn', message: 'fixture-warning' })
    expect(logger).toHaveBeenCalledExactlyOnceWith({ level: 'warn', message: 'fixture-warning' })

    const result = { sign: Buffer.from('aa', 'hex'), token: Buffer.alloc(0), extra: Buffer.from('bb', 'hex') }
    fixture.signRequest.mockResolvedValue(result)
    await expect(requestSign('wtlogin.login', Buffer.from('request'), 123, Buffer.alloc(16, 0x33), 'fixture-qua', 10001, 'token-123456')).resolves.toEqual(result)
    expect(fixture.signRequest).toHaveBeenCalledExactlyOnceWith({
      cmd: 'wtlogin.login', bodyHex: Buffer.from('request').toString('hex'), seq: 123, guidHex: '33'.repeat(16), qua: 'fixture-qua', uin: 10001,
      protocolTokenHex: Buffer.from('token-123456').toString('hex'), device32Hex: undefined,
    })
    expect(getSignStatus().phase).toBe('ready')
  })

  it('can retry failed setup and retains native null-on-sign-error behavior', async () => {
    const options = { botVersion: 'fixture', authToken: 'fixture-token', machineGuid: Buffer.alloc(16, 0x11), sendPacket: async () => Buffer.alloc(0) }
    const failure = new Error('native init failed')
    fixture.init.mockRejectedValueOnce(failure)
    await expect(setupSign(options)).rejects.toBe(failure)
    expect(getSignStatus().phase).toBe('error')
    await setupSign(options)
    expect(getSignStatus().phase).toBe('ready')
    fixture.signRequest.mockRejectedValueOnce(new Error('native sign failed'))
    await expect(requestSign('wtlogin.login', Buffer.alloc(0), 1)).resolves.toBeNull()
    expect(getSignStatus().lastError?.code).toBe('SIGN_FAILED')
  })
})
