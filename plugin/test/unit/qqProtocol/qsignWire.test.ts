import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getProtocol } from '../../../src/support/utils/environment'
import { getActiveProfile, getProtocolProfile, getSupportedLoginMethods, _resetActiveProfileForTest } from '../../../src/qqProtocol/direct-lib/profiles'
import { QSIGN_LINUX_PROFILE as profile } from '../../../src/qqProtocol/direct-lib/profiles/qsign-linux'
import { LINUX_PROFILE } from '../../../src/qqProtocol/direct-lib/profiles/linux'
import { buildReservedFieldForVariant } from '../../../src/qqProtocol/direct-lib/ssoReserved'
import { buildServicePacket, buildServicePacket13, EncryptType, type PacketContext } from '../../../src/qqProtocol/direct-lib/packet'
import { buildSsoHeartBeat, buildSsoInfoSync } from '../../../src/qqProtocol/direct-lib/online'
import { pbFirstBytes, pbFirstU64, pbIter } from '../../../src/qqProtocol/direct-lib/mobile/crypto'
import { teaDecrypt } from '../../../src/qqProtocol/direct-lib/tea'

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({ loadMachineGuidSync: () => Buffer.alloc(16, 0x11) }))

const guid = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
const trace = `01-${'a'.repeat(32)}-${'b'.repeat(16)}-01`
const signature = { sign: Buffer.from('0102', 'hex'), token: Buffer.alloc(0), extra: Buffer.from('ff', 'hex') }
const options = { guidHex: guid.toString('hex'), qimei36: 'ignored-qimei', traceParent: trace }
const fields = (buf: Buffer) => pbIter(buf).map(f => f.field)
const bytes = (buf: Buffer, id: number) => pbFirstBytes(buf, id)!
const integerFields = (buf: Buffer) => Object.fromEntries(pbIter(buf).filter(f => f.wire === 0).map(f => [f.field, Number(f.varint)]))

function prefixed(buf: Buffer, offset: number): [Buffer, number] {
  const end = offset + buf.readUInt32BE(offset)
  expect(end).toBeLessThanOrEqual(buf.length)
  return [buf.subarray(offset + 4, end), end]
}

beforeEach(() => {
  vi.mocked(getProtocol).mockReturnValue('linux')
  _resetActiveProfileForTest()
  vi.stubEnv('LLBOT_DEV_NAME', 'Fixture-Host')
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('explicit Linux 55173 profile', () => {
  it('keeps Native defaults separate from the QSign version and login policy', () => {
    expect(getProtocolProfile('linux', 'qsign')).toBe(profile)
    expect(getActiveProfile('qsign')).toBe(profile)
    expect(getActiveProfile()).toBe(LINUX_PROFILE)
    expect(getActiveProfile('qsign')).toBe(profile)
    expect(profile).toMatchObject({ currentVersion: '3.2.36-55173', appClientVersion: 13172, appId: 1600001615, subAppId: 537404842, subSigMap: 0, qua: 'V1_LNX_NQ_3.2.36_55173_GW_B' })
    expect(LINUX_PROFILE.currentVersion).toBe('3.2.35-54395')
    expect(LINUX_PROFILE.subSigMap).toBe(0x10400)
    expect(getSupportedLoginMethods('linux', 'qsign')).toEqual(['qr'])
    expect(getSupportedLoginMethods('linux')).toEqual(['qr', 'password'])
  })

  it.each(['windows', 'macos', 'watch', 'ipad', 'iphone', 'harmonypad', 'harmony'] as const)('rejects QSign %s without falling back to Native', id => {
    expect(() => getProtocolProfile(id, 'qsign')).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_PROFILE' }))
    vi.mocked(getProtocol).mockReturnValue(id)
    expect(() => getActiveProfile('qsign')).toThrow()
    expect(getActiveProfile().name).toBe(id)
  })
})

describe('55173 reserve and SSO frames', () => {
  it.each([12, 13] as const)('encodes protocol %i reserve with explicit zero fields and optional SecInfo', frameProtocol => {
    const encoded = buildReservedFieldForVariant('qsign-linux', 'u_fixture', signature, { ...options, frameProtocol })
    expect(fields(encoded)).toEqual(frameProtocol === 12 ? [12, 15, 16, 24] : [9, 11, 12, 15, 16, 19, 20, 21, 24])
    expect(bytes(encoded, 12).toString()).toBe(guid.toString('hex'))
    expect(bytes(encoded, 15).toString()).toBe(trace)
    expect(bytes(encoded, 16).toString()).toBe('u_fixture')
    expect(bytes(encoded, 24).toString('hex')).toBe('0a0201021a01ff')
    expect(integerFields(encoded)).toEqual(frameProtocol === 12 ? {} : { 9: 0, 11: 0, 19: 0, 20: 0, 21: 2 })
    const empty = buildReservedFieldForVariant('qsign-linux', undefined, { sign: Buffer.alloc(0), token: Buffer.alloc(0), extra: Buffer.alloc(0) }, { ...options, frameProtocol })
    expect(fields(empty)).not.toContain(16)
    expect(fields(empty)).not.toContain(24)
  })

  it('requires an explicit frame version', () => {
    expect(() => buildReservedFieldForVariant('qsign-linux', undefined, null, options)).toThrow()
  })

  it.each([12, 13] as const)('generates the reference TraceParent form for protocol %i', frameProtocol => {
    const encoded = buildReservedFieldForVariant('qsign-linux', undefined, null, { guidHex: guid.toString('hex'), frameProtocol })
    expect(bytes(encoded, 15).toString()).toMatch(/^01-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
  })

  it.each([12, 13] as const)('preserves signing fields and payload through all protocol %i encryption modes', version => {
    const ctx: PacketContext = { profile, traceParent: trace, uin: '10001', uid: 'u_fixture', guid, appId: 1600001615, subAppId: 537404842, buildVer: 'wrong-native-version', d2: Buffer.from('d2'), d2Key: Buffer.alloc(16, 0x22), tgt: Buffer.from('tgt'), qimei36: 'ignored-qimei' }
    for (const encryption of [EncryptType.NoEncrypt, EncryptType.EncryptD2Key, EncryptType.EncryptEmpty]) {
      const packet = (version === 12 ? buildServicePacket : buildServicePacket13)(123, 'fixture.command', ctx, Buffer.from('payload'), encryption, signature)
      expect(packet.readUInt32BE()).toBe(packet.length)
      expect(packet.readUInt32BE(4)).toBe(version)
      expect(packet[8]).toBe(encryption)
      let offset = 13
      if (version === 13) expect(packet.readUInt32BE(9)).toBe(123)
      else {
        const [d2, end] = prefixed(packet, 9)
        expect(d2).toEqual(encryption === EncryptType.EncryptD2Key ? ctx.d2 : Buffer.alloc(0))
        offset = end
      }
      expect(packet[offset++]).toBe(0)
      const [uin, end] = prefixed(packet, offset)
      expect(uin.toString()).toBe('10001')
      const frame = encryption === EncryptType.NoEncrypt ? packet.subarray(end) : Buffer.from(teaDecrypt(packet.subarray(end), encryption === EncryptType.EncryptEmpty ? Buffer.alloc(16) : ctx.d2Key))
      const [head, headEnd] = prefixed(frame, 0)
      expect(prefixed(frame, headEnd)).toEqual([Buffer.from('payload'), frame.length])
      let at = 0
      if (version === 12) {
        expect(head.subarray(0, 24).toString('hex')).toBe('0000007b200825aa00000804000000000000000000000200')
        at = 24
        const [tgt, next] = prefixed(head, at)
        expect(tgt).toEqual(ctx.tgt)
        at = next
      }
      const [cmd, next] = prefixed(head, at)
      expect(cmd.toString()).toBe('fixture.command')
      at = next
      const [cookie, nextCookie] = prefixed(head, at)
      expect(cookie.length).toBe(0)
      at = nextCookie
      if (version === 12) {
        const [device, nextDevice] = prefixed(head, at)
        expect(device.toString()).toBe(guid.toString('hex'))
        at = prefixed(head, nextDevice)[1]
        const length = head.readUInt16BE(at)
        expect(head.subarray(at + 2, at + length).toString()).toBe('3.2.36-55173')
        at += length
      }
      const [reserve, reserveEnd] = prefixed(head, at)
      expect(reserveEnd).toBe(head.length)
      expect(bytes(reserve, 24).toString('hex')).toBe('0a0201021a01ff')
      expect(bytes(reserve, 12).toString()).toBe(guid.toString('hex'))
      expect(fields(reserve)).toEqual(version === 12 ? [12, 15, 16, 24] : [9, 11, 12, 15, 16, 19, 20, 21, 24])
    }
  })
})

describe('55173 registration and heartbeat', () => {
  it.each(['qr', 'restore', 'reconnect'] as const)('encodes explicit %s registration including empty and zero fields', registerMode => {
    const root = buildSsoInfoSync(guid, true, { profile, registerMode, requestRandom: 0x12345678 })
    expect(fields(root)).toEqual([1, 2, 4, 5, 6, 8, 9, 10, 11])
    expect(integerFields(root)).toEqual({ 1: 1759, 2: 0x12345678, 4: 2, 5: 0 })
    expect(bytes(root, 6).toString('hex')).toBe('0a02080010001a020800')
    expect(bytes(root, 8).length).toBe(0)
    expect(bytes(root, 10).toString('hex')).toBe('08001002')
    expect(bytes(root, 11).toString('hex')).toBe('080010001800')
    const register = bytes(root, 9)
    expect(fields(register)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 17, 18])
    expect(integerFields(register)).toEqual({ 2: 0, 4: registerMode === 'qr' ? 0 : 1, 5: 2052, 7: 0, 8: 6, 9: registerMode === 'qr' ? 1 : 0, 11: 0, 12: 1, 16: 0, 17: 0, 18: 0 })
    expect(bytes(register, 1).toString()).toBe(guid.toString('hex'))
    expect(bytes(register, 3).toString()).toBe('3.2.36-55173')
    expect(bytes(register, 10).toString('hex')).toBe('08011001')
    expect(bytes(register, 14).toString('hex')).toBe('08001000')
    expect(bytes(register, 6).toString('hex')).toBe('0a0c466978747572652d486f737412054c696e75781a0022002a056c696e7578')
  })

  it('derives the same device name from the supplied GUID and requires an explicit mode', () => {
    vi.stubEnv('LLBOT_DEV_NAME', '')
    const root = buildSsoInfoSync(guid, false, { profile, registerMode: 'restore' })
    expect(bytes(bytes(bytes(root, 9), 6), 1).toString()).toBe('LuckyLillia-001122')
    expect(pbFirstU64(root, 2)).toBeGreaterThan(0n)
    expect(() => buildSsoInfoSync(guid, true, { profile })).toThrow()
    expect(() => buildSsoInfoSync(Buffer.alloc(16), true, { profile, registerMode: 'qr' })).toThrow()
  })

  it.each([0, -1, 1.5, 0x100000000, NaN])('rejects invalid deterministic random value %s', requestRandom => {
    expect(() => buildSsoInfoSync(guid, true, { profile, registerMode: 'qr', requestRandom })).toThrow()
  })

  it('keeps the Native registration and heartbeat defaults', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000)
    const root = buildSsoInfoSync(guid)
    const register = bytes(root, 9)
    expect(bytes(register, 3).toString()).toBe('3.2.35-54395')
    expect(integerFields(register)[8]).toBe(0)
    expect(bytes(root, 6).toString('hex')).toBe('0a0010001a00')
    expect(buildSsoHeartBeat().toString('hex')).toBe('08011202080018002080e2cfaa06')
    expect(buildSsoHeartBeat(profile).toString('hex')).toBe('0801')
  })
})
