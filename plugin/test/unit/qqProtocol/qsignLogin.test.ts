import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getProtocol } from '../../../src/support/utils/environment'
import { fetchQrCode, loginWithQrResult, pollQrCode, QrCodeState } from '../../../src/qqProtocol/direct-lib/login'
import type { DirectProtocolClient } from '../../../src/qqProtocol/direct-lib/client'
import { QSIGN_LINUX_PROFILE as profile } from '../../../src/qqProtocol/direct-lib/profiles/qsign-linux'
import { _resetActiveProfileForTest } from '../../../src/qqProtocol/direct-lib/profiles'
import { teaDecrypt } from '../../../src/qqProtocol/direct-lib/tea'
import { pbFirstBytes } from '../../../src/qqProtocol/direct-lib/mobile/crypto'

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({ loadMachineGuidSync: () => Buffer.alloc(16, 0x11) }))

const guid = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
const shareKey = Buffer.alloc(16, 0x22)
const tgtgtKey = Buffer.alloc(16, 0x33)

function unpackTlv(buf: Buffer, offset = 0): Map<number, Buffer> {
  const count = buf.readUInt16BE(offset)
  const result = new Map<number, Buffer>()
  offset += 2
  for (let i = 0; i < count; i++) {
    const tag = buf.readUInt16BE(offset)
    const length = buf.readUInt16BE(offset + 2)
    result.set(tag, buf.subarray(offset + 4, offset + 4 + length))
    offset += 4 + length
  }
  expect(result.size).toBe(count)
  return result
}

async function capture(action: (client: DirectProtocolClient) => Promise<unknown>) {
  const stopped = new Error('fixture stops before network')
  const sendCommand = vi.fn(async () => { throw stopped })
  const client = { getGuid: () => guid, getEcdhPublicKey: () => Buffer.concat([Buffer.from([2]), Buffer.alloc(24, 0x11)]), getEcdhShareKey: () => shareKey, sendCommand } as unknown as DirectProtocolClient
  await expect(action(client)).rejects.toBe(stopped)
  const [command, frame] = sendCommand.mock.calls[0] as unknown as [string, Buffer]
  expect(frame[0]).toBe(2)
  expect(frame.readUInt16BE(1)).toBe(frame.length)
  expect(frame[frame.length - 1]).toBe(3)
  expect(frame.readUInt16BE(3)).toBe(8001)
  expect(frame[19]).toBe(19)
  expect(frame.readUInt16BE(22)).toBe(13172)
  return { command, frame, body: Buffer.from(teaDecrypt(frame.subarray(75, -1), shareKey)) }
}

beforeEach(() => {
  vi.mocked(getProtocol).mockReturnValue('linux')
  _resetActiveProfileForTest()
  vi.stubEnv('LLBOT_DEV_NAME', 'Fixture-Host')
  vi.spyOn(Date, 'now').mockReturnValue(1700000000000)
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('55173 outgoing QR login byte vectors', () => {
  it('builds QR TLVs with the reference bitmap, version, GUID and device name', async () => {
    const { command, frame, body } = await capture(client => fetchQrCode(client, profile))
    expect(command).toBe('wtlogin.trans_emp')
    expect(frame.readUInt16BE(5)).toBe(2066)
    expect(body.readUInt32BE(3)).toBe(1600001615)
    expect(body.readUInt32BE(14)).toBe(1700000000)
    expect(body.readUInt16BE(21)).toBe(0x31)
    const tlv = unpackTlv(body, 78)
    expect([...tlv.keys()]).toEqual([0x16, 0x1b, 0x1d, 0x33, 0x35, 0x66, 0xd1])
    expect(tlv.get(0x16)!.subarray(0, 28).toString('hex')).toBe('000000005f5e164f200825aa00112233445566778899aabbccddeeff')
    expect(tlv.get(0x16)!.subarray(28).toString('hex')).toBe('000e636f6d2e74656e63656e742e71710005322e302e30000e636f6d2e74656e63656e742e7171')
    expect(tlv.get(0x1b)!.toString('hex')).toBe('000000000000000000000003000000040000004800000002000000020000')
    expect(tlv.get(0x1d)!.toString('hex')).toBe('0000b7fffc0000000000')
    expect(tlv.get(0x33)).toEqual(guid)
    expect(tlv.get(0x35)!.toString('hex')).toBe('00000013')
    expect(tlv.get(0x66)!.toString('hex')).toBe('00000013')
    const device = pbFirstBytes(tlv.get(0xd1)!, 1)!
    expect(pbFirstBytes(device, 1)!.toString()).toBe('Linux')
    expect(pbFirstBytes(device, 2)!.toString()).toBe('Fixture-Host')
    expect(pbFirstBytes(tlv.get(0xd1)!, 4)!.toString('hex')).toBe('3001')
  })

  it('builds the poll wrapper and preserves the opaque QR signature', async () => {
    const { body } = await capture(client => pollQrCode(client, Buffer.from('aabbcc', 'hex'), profile))
    expect(body.readUInt16BE(21)).toBe(0x12)
    expect(body.subarray(63, -1).toString('hex')).toBe('5f5e164f0003aabbcc0000000000000000000000000003')
  })

  it('builds the QR-confirmed login TLVs including the reference TLV107 byte order', async () => {
    const { command, frame, body } = await capture(client => loginWithQrResult(client, { state: QrCodeState.Confirmed, uin: '10001', tgtgtKey, tempPassword: Buffer.from('aabb', 'hex'), noPicSig: Buffer.from('ccdd', 'hex') }, undefined, profile))
    expect(command).toBe('wtlogin.login')
    expect(frame.readUInt32BE(9)).toBe(10001)
    expect(body.readUInt16BE()).toBe(9)
    const tlv = unpackTlv(body, 2)
    expect([...tlv.keys()]).toEqual([0x106, 0x144, 0x116, 0x142, 0x145, 0x18, 0x141, 0x177, 0x191, 0x100, 0x107, 0x318, 0x16a, 0x166, 0x521])
    expect(tlv.get(0x106)!.toString('hex')).toBe('aabb')
    expect(tlv.get(0x116)!.toString('hex')).toBe('0000b7fffc0000000000')
    expect(tlv.get(0x100)!.toString('hex')).toBe('0000000000055f5e164f200825aa000033740a1e10e0')
    expect(tlv.get(0x107)!.toString('hex')).toBe('00010d000001')
    expect(tlv.get(0x141)!.toString('hex')).toBe('00000007556e6b6e6f776e00000000')
    expect(tlv.get(0x145)).toEqual(guid)
    expect(tlv.get(0x142)!.toString('hex')).toBe('0000000e636f6d2e74656e63656e742e7171')
    expect(tlv.get(0x18)!.toString('hex')).toBe('0000000000050000000000001f410000271100000000')
    expect(tlv.get(0x177)!.toString('hex')).toBe('010000000000106e742e77746c6f67696e2e302e302e31')
    expect(tlv.get(0x191)!.toString('hex')).toBe('00')
    expect(tlv.get(0x318)!.length).toBe(0)
    expect(tlv.get(0x16a)!.toString('hex')).toBe('ccdd')
    expect(tlv.get(0x166)!.toString('hex')).toBe('05')
    expect(tlv.get(0x521)!.toString('hex')).toBe('0000001300076261736963696d')
    const inner = unpackTlv(Buffer.from(teaDecrypt(tlv.get(0x144)!, tgtgtKey)))
    expect([...inner.keys()]).toEqual([0x16e, 0x147, 0x128, 0x124])
    expect(inner.get(0x16e)!.toString()).toBe('Fixture-Host')
    expect(inner.get(0x147)!.toString('hex')).toBe('5f5e164f0005322e302e30000e636f6d2e74656e63656e742e7171')
    expect(inner.get(0x128)!.toString('hex')).toBe('000000000000000000000c466978747572652d486f7374001000112233445566778899aabbccddeeff0000')
    expect(inner.get(0x124)!.equals(Buffer.alloc(12))).toBe(true)
  })

  it('keeps Native QR and login TLVs unchanged when no profile is supplied', async () => {
    const qr = await capture(client => fetchQrCode(client))
    expect(unpackTlv(qr.body, 78).get(0x1d)!.toString('hex')).toBe('010a1e10e00000000000')
    const login = await capture(client => loginWithQrResult(client, { state: 0, uin: '10001', tgtgtKey, tempPassword: Buffer.from('aabb', 'hex'), noPicSig: Buffer.from('ccdd', 'hex') }))
    const tlv = unpackTlv(login.body, 2)
    expect(tlv.get(0x107)!.toString('hex')).toBe('000100000d01')
    expect(tlv.get(0x116)!.subarray(5, 9).toString('hex')).toBe('00010400')
    const inner = unpackTlv(Buffer.from(teaDecrypt(tlv.get(0x144)!, tgtgtKey)))
    expect(inner.get(0x128)!.subarray(0, 16).toString('hex')).toBe('00000001000000000000054c696e7578')
  })

  it('uses the client GUID for the QSign device name', async () => {
    vi.stubEnv('LLBOT_DEV_NAME', '')
    const { body } = await capture(client => fetchQrCode(client, profile))
    const device = pbFirstBytes(unpackTlv(body, 78).get(0xd1)!, 1)!
    expect(pbFirstBytes(device, 2)!.toString()).toBe('LuckyLillia-001122')
  })
})
