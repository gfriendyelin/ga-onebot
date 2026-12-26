import { EventEmitter } from 'node:events'
import { createECDH } from 'node:crypto'
import { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectQQProtocol } from '../../../src/qqProtocol/direct'
import * as storage from '../../../src/qqProtocol/direct-lib/session'
import * as selection from '../../../src/qqProtocol/direct-lib/signing/selection'
import { DirectProtocolClient, type SessionInfo } from '../../../src/qqProtocol/direct-lib/client'
import { fetchQrCode, loginWithQrResult, pollQrCode } from '../../../src/qqProtocol/direct-lib/login'
import { registerOnline } from '../../../src/qqProtocol/direct-lib/online'
import { teaDecrypt, teaEncrypt } from '../../../src/qqProtocol/direct-lib/tea'
import { TlvWriter } from '../../../src/qqProtocol/direct-lib/tlv'
import { pbFirstBytes } from '../../../src/qqProtocol/direct-lib/mobile/crypto'
import { QSIGN_LINUX_PROFILE as profile } from '../../../src/qqProtocol/direct-lib/profiles/qsign-linux'
import { establishCommand, reportCommand } from '../../../src/qqProtocol/direct-lib/qsign/types'
import { limits } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { getProtocol } from '../../../src/support/utils/environment'
import { generateEcdhKeyPair } from '../../../src/qqProtocol/direct-lib/ecdh'
import path from 'node:path'
import { getHostDataDir } from '../../../src/support/globalVars'
import { QSignRecovery } from '../../../src/qqProtocol/direct-lib/qsign/recovery'

const state = vi.hoisted(() => ({ sockets: [] as any[], guid: 16 }))
vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({ loadMachineGuidSync: () => Buffer.alloc(16, ++state.guid), overwriteMachineGuid: vi.fn() }))
vi.mock('../../../src/native', () => ({ getNativeAddon: () => { throw new Error('Native must not be loaded') } }))
vi.mock('../../../src/qqProtocol/direct-lib/connection', () => ({
  TcpConnection: class extends EventEmitter {
    isConnected = false
    packets: Buffer[] = []
    respond?: (packet: Buffer) => void
    constructor() { super(); state.sockets.push(this) }
    async connect() { this.isConnected = true }
    send(packet: Buffer) { if (!this.isConnected) throw new Error('Disconnected'); this.packets.push(packet); this.respond?.(packet) }
    disconnect() { if (this.isConnected) { this.isConnected = false; this.emit('close') } }
  },
}))

const health = { ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true }
const empty = { ok: true, requests: [] }
const sign = { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'fixture-secret', runtime: 'linux-3.2.36-55173', requestTimeoutMs: 1000 } } as const
const signed = (events: unknown[] = []) => ({ value: { sign: 'aabb', token: '', extra: 'ccdd' }, channel_requests: events })
const key = Buffer.alloc(16, 0x22)
const tgtgt = Buffer.alloc(16, 0x33)
const clients: DirectProtocolClient[] = []
const int = (value: number) => { const b = Buffer.alloc(4); b.writeInt32BE(value); return b }
const pref = (b: Buffer) => Buffer.concat([int(b.length + 4), b])
const bytesField = (field: number, b: Buffer) => Buffer.concat([Buffer.from([(field << 3) | 2, b.length]), b])
function read(buf: Buffer, offset: number): [Buffer, number] { const end = offset + buf.readUInt32BE(offset); return [buf.subarray(offset + 4, end), end] }
function unpack(packet: Buffer) {
  const protocol = packet.readUInt32BE(4)
  const enc = packet[8]
  let at = protocol === 13 ? 13 : read(packet, 9)[1]
  const [uin, next] = read(packet, at + 1)
  const plain = enc === 0 ? packet.subarray(next) : Buffer.from(teaDecrypt(packet.subarray(next), enc === 1 ? key : Buffer.alloc(16)))
  const [head, end] = read(plain, 0)
  const body = read(plain, end)[0]
  const seq = protocol === 13 ? packet.readInt32BE(9) : head.readInt32BE()
  at = protocol === 13 ? 0 : read(head, 24)[1]
  const [command, commandEnd] = read(head, at)
  return { seq, cmd: command.toString(), protocol, enc, body, head, commandEnd, uin: uin.toString() }
}
function response(seq: number, cmd: string, body: Buffer, retCode = 0) {
  const head = Buffer.concat([int(seq), int(retCode), int(4), pref(Buffer.from(cmd))])
  return Buffer.concat([int(12), Buffer.from([0, 0]), int(4), pref(head), pref(body)])
}
function wtResponse(plain: Buffer, share: Buffer) { return Buffer.concat([Buffer.from([2]), Buffer.alloc(15), Buffer.from(teaEncrypt(plain, share)), Buffer.from([3])]) }
const session = (): SessionInfo => ({ uin: '10001', uid: 'u_fixture', d2: Buffer.from('11', 'hex'), d2Key: key, tgt: Buffer.from('22', 'hex'), a2: Buffer.from('22', 'hex'), a2Key: Buffer.alloc(16), sKey: Buffer.alloc(0) })

function fixture(handler?: (endpoint: string, body: any) => unknown | Promise<unknown>) {
  const calls: { endpoint: string; body: any }[] = []
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const endpoint = new URL(String(url)).pathname
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ endpoint, body })
    const value = handler ? await handler(endpoint, body) : endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : empty
    return Response.json(value)
  })
  const client = new DirectProtocolClient({ sign, qsignFetch: fetcher })
  clients.push(client)
  client.on('error', () => {})
  const socket = state.sockets.at(-1)!
  socket.respond = (packet: Buffer) => {
    const request = unpack(packet)
    const payload = request.cmd.endsWith('SsoInfoSync') ? bytesField(7, bytesField(2, Buffer.from('register success'))) : Buffer.from('qq-response')
    queueMicrotask(() => socket.emit('packet', response(request.seq, request.cmd, payload)))
  }
  return { client, socket, calls, fetcher }
}

async function onlineProtocol(handler: Parameters<typeof fixture>[0]) {
  const f = fixture(handler)
  const { client } = f
  vi.spyOn(selection, 'getSigningSelection').mockReturnValue(sign)
  vi.spyOn(storage, 'loadSession').mockImplementation(uin => uin === '10001'
    ? { uin, uid: 'u_fixture', nick: 'fixture', guid: client.getGuid().toString('hex'), savedAt: 1 } : null)
  vi.spyOn(storage, 'persistedToSessionInfo').mockImplementation(() => session())
  vi.spyOn(client, 'startSsoReport').mockImplementation(() => {})
  const protocol = new DirectQQProtocol(new Context())
  const qr = vi.spyOn(protocol as unknown as { ensureQrLoop(): void }, 'ensureQrLoop').mockImplementation(() => {})
  protocol['directClient'] = client
  protocol['bindDirectClientEvents'](client)
  protocol['runtimeUinOverride'] = '10001'
  await protocol['initDirectClient']()
  expect(protocol.selfInfo.online).toBe(true)
  return { ...f, protocol, qr }
}

beforeEach(() => { state.sockets.length = 0; vi.mocked(getProtocol).mockReturnValue('linux') })
afterEach(async () => { for (const client of clients.splice(0)) { client.disconnect(); await client.closeSigning() } vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('QSign with the real DirectProtocolClient', () => {
  it('keeps the restored session object while an initial channel response is delayed', async () => {
    const gate = Promise.withResolvers<void>()
    const f = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : endpoint === '/channel/session' ? { ok: true, requests: [{ id: 21, cmd: establishCommand, data: 'aa' }] } : empty)
    vi.spyOn(selection, 'getSigningSelection').mockReturnValue(sign)
    vi.spyOn(storage, 'loadSession').mockReturnValue({ uin: '10001', uid: 'u_fixture', guid: f.client.getGuid().toString('hex'), savedAt: 1 })
    const restored = vi.spyOn(storage, 'persistedToSessionInfo').mockImplementation(() => session())
    vi.spyOn(f.client, 'startSsoReport').mockImplementation(() => {})
    f.socket.respond = (packet: Buffer) => {
      const r = unpack(packet)
      const reply = () => f.socket.emit('packet', response(r.seq, r.cmd, r.cmd.endsWith('SsoInfoSync') ? bytesField(7, bytesField(2, Buffer.from('register success'))) : Buffer.from('channel-response')))
      if (r.cmd === establishCommand) void gate.promise.then(reply)
      else queueMicrotask(reply)
    }
    const protocol = new DirectQQProtocol(new Context())
    protocol['directClient'] = f.client; protocol['runtimeUinOverride'] = '10001'
    protocol['bindDirectClientEvents'](f.client)
    try {
      const init = protocol['initDirectClient']()
      await vi.waitFor(() => expect(f.socket.packets.some((p: Buffer) => unpack(p).cmd === establishCommand)).toBe(true))
      gate.resolve(); await init
      expect(protocol.selfInfo.online).toBe(true)
      expect(restored).toHaveBeenCalledOnce()
      expect(f.client.getSession()).toBe(restored.mock.results[0].value)
    } finally { gate.resolve(); await protocol['stop']() }
  })
  it.each(['remembered', 'sole-session'])('restores the managed account without a startup UIN (%s)', async mode => {
    const f = fixture()
    const managed = { ...sign, qsign: { ...sign.qsign, requestTimeoutMs: 1000, autoRecover: true } }
    vi.spyOn(selection, 'getSigningSelection').mockReturnValue(managed)
    const manager = new QSignRecovery(managed.qsign, { directory: path.join(getHostDataDir(), 'qsign-state'), installationFile: path.join(getHostDataDir(), 'account-instance.json'), guard: () => true })
    manager.select(f.client.getGuid().toString('hex')); manager.adopt()
    if (mode === 'remembered') manager.rememberAccount('10001')
    vi.spyOn(storage, 'listAvailableSessions').mockReturnValue([{ uin: '10001', uid: 'u_fixture', nick: 'fixture', savedAt: 1, protocol: 'linux', sessionProfile: 'qsign-linux-55173' }])
    const load = vi.spyOn(storage, 'loadSession').mockImplementation(uin => uin === '10001' ? { uin, uid: 'u_fixture', nick: 'fixture', guid: f.client.getGuid().toString('hex'), savedAt: 1 } : null)
    vi.spyOn(storage, 'persistedToSessionInfo').mockImplementation(() => session())
    vi.spyOn(f.client, 'startSsoReport').mockImplementation(() => {})
    const protocol = new DirectQQProtocol(new Context())
    protocol['directClient'] = f.client; protocol['qsignRecovery'] = manager
    protocol['bindDirectClientEvents'](f.client)
    try {
      await protocol['initDirectClient']()
      expect(load).toHaveBeenCalledWith('10001', expect.objectContaining({ sessionProfile: 'qsign-linux-55173', runtime: 'linux-3.2.36-55173' }))
      expect(protocol.selfInfo.online).toBe(true)
    } finally { await protocol['stop']() }
  })
  it('replaces a failed managed client and reconstructs the current device without reporting unverified success', async () => {
    const f = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? { value: { sign: 'xx' }, channel_requests: [] } : empty)
    await f.client.connect()
    await expect(f.client.sendCommand('wtlogin.login', Buffer.from('fixture'))).rejects.toBeInstanceOf(Error)
    expect(f.client.getSigningStatus()?.recoveryRequired).toBe(true)
    const managed = { ...sign, qsign: { ...sign.qsign, requestTimeoutMs: 1000, autoRecover: true } }
    vi.spyOn(selection, 'getSigningSelection').mockReturnValue(managed)
    vi.spyOn(storage, 'loadSession').mockReturnValue(null)
    const calls: string[] = []
    const fetcher = vi.fn<typeof fetch>(async url => {
      const endpoint = new URL(String(url)).pathname; calls.push(endpoint)
      return Response.json(endpoint === '/healthz' ? health : empty)
    })
    vi.stubGlobal('fetch', fetcher)
    const manager = new QSignRecovery(managed.qsign, { directory: path.join(getHostDataDir(), 'qsign-state'), installationFile: path.join(getHostDataDir(), 'fixture-instance.json'), guard: () => true, fetch: fetcher })
    manager.select(f.client.getGuid().toString('hex')); manager.adopt()
    const protocol = new DirectQQProtocol(new Context())
    protocol['directClient'] = f.client
    protocol['qsignRecovery'] = manager
    protocol['bindDirectClientEvents'](f.client)
    vi.spyOn(DirectProtocolClient.prototype, 'sendHeartbeat').mockResolvedValue()
    state.guid = f.client.getGuid()[0] - 1
    try {
      await protocol['initDirectClient']()
      expect(f.client.getSigningStatus()?.phase).toBe('closed')
      expect(protocol['directClient']?.getGuid()).toEqual(f.client.getGuid())
      expect(protocol['directClient']?.getSigningStatus()?.phase).toBe('prelogin')
      expect(calls.indexOf('/channel/close')).toBeLessThan(calls.indexOf('/channel/session'))
      expect(manager.status().stage).toBe('awaiting-login')
    } finally { await protocol['stop']() }
  })
  it('waits for the failed client to close and coalesces concurrent login retries', async () => {
    const { client } = fixture()
    vi.spyOn(selection, 'getSigningSelection').mockReturnValue(sign)
    const load = vi.spyOn(storage, 'loadSession').mockReturnValue(null)
    const status = vi.spyOn(client, 'getSigningStatus').mockReturnValue({ provider: 'qsign', phase: 'error', channelPending: 0, recoveryRequired: false, restartRequired: false })
    const gate = Promise.withResolvers<void>()
    const close = vi.spyOn(client, 'closeSigning').mockImplementation(() => gate.promise)
    const connected = new WeakSet<DirectProtocolClient>()
    vi.spyOn(DirectProtocolClient.prototype, 'isConnected', 'get').mockImplementation(function (this: DirectProtocolClient) { return connected.has(this) })
    const connect = vi.spyOn(DirectProtocolClient.prototype, 'connect').mockImplementation(async function (this: DirectProtocolClient) { connected.add(this) })
    const protocol = new DirectQQProtocol(new Context())
    protocol['directClient'] = client
    protocol['bindDirectClientEvents'](client)
    const first = protocol['initDirectClient']()
    const second = protocol['initDirectClient']()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(connect).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(client.listenerCount('push')).toBe(0)
    gate.resolve()
    await Promise.all([first, second])
    expect(protocol['directClient']).not.toBe(client)
    expect(connect).toHaveBeenCalledOnce()
    status.mockRestore(); close.mockRestore()
    await protocol['stop']()
  })

  it('logs in without Native or official token, drains reentrant channels on one socket and registers before business', async () => {
    const { client, socket, calls } = fixture((endpoint, body) => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/channel/session') return { ok: true, requests: body.uin === '0' ? [{ id: 1, cmd: establishCommand, data: 'aa' }, { id: 2, cmd: reportCommand, data: 'bb' }] : [{ id: 3, cmd: reportCommand, data: 'cc' }] }
      if (endpoint === '/sign') return signed()
      return empty
    })
    await client.connect()
    expect(state.sockets).toHaveLength(1)
    expect(client.getSigningStatus()).toMatchObject({ phase: 'prelogin', channelPending: 2 })
    await expect(client.sendCommand('MessageSvc.PbSendMsg', Buffer.from('business'))).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    client.beginQrAttempt()
    const attemptKey = client.getLoginRandomKey()!
    socket.respond = (packet: Buffer) => {
      const r = unpack(packet)
      let payload = Buffer.from('qq-channel-response')
      if (r.cmd === 'wtlogin.trans_emp') {
        expect(r.body.subarray(30, 46)).toEqual(attemptKey)
        const plain = Buffer.from(teaDecrypt(r.body.subarray(75, -1), client.getEcdhShareKey()))
        const qr = new TlvWriter()
        if (plain.readUInt16BE(21) === 0x31) {
          qr.addTlv(0xd1, Buffer.from('https://fixture.invalid/qr?k=fixture'))
          const inner = Buffer.concat([Buffer.alloc(54), Buffer.from([0, 0, 1, 0xaa]), qr.build()])
          payload = wtResponse(inner, client.getEcdhShareKey())
        } else {
          qr.addTlv(0x1e, tgtgt); qr.addTlv(0x19, Buffer.from('aa', 'hex')); qr.addTlv(0x18, Buffer.from('bb', 'hex'))
          const prefix = Buffer.alloc(67); prefix.writeUInt32BE(10001, 59)
          payload = wtResponse(Buffer.concat([prefix, qr.build()]), client.getEcdhShareKey())
        }
      } else if (r.cmd === 'wtlogin.login') {
        expect(r.body.subarray(30, 46)).toEqual(attemptKey)
        const nested = new TlvWriter()
        nested.addTlv(0x143, Buffer.from('11', 'hex')); nested.addTlv(0x305, key); nested.addTlv(0x10a, Buffer.from('22', 'hex')); nested.addTlv(0x106, Buffer.from('bb', 'hex'))
        nested.addTlv(0x543, bytesField(9, bytesField(11, bytesField(1, Buffer.from('u_fixture')))))
        const outer = new TlvWriter(); outer.addTlv(0x119, Buffer.from(teaEncrypt(nested.build(), tgtgt)))
        payload = wtResponse(Buffer.concat([Buffer.from([0, 9, 0]), outer.build()]), client.getEcdhShareKey())
      } else if (r.cmd.endsWith('SsoInfoSync')) {
        expect(client.getSigningStatus()?.phase).toBe('registering')
        expect(calls.filter(c => c.endpoint === '/channel/complete')).toHaveLength(3)
        payload = bytesField(7, bytesField(2, Buffer.from('register success')))
      }
      queueMicrotask(() => socket.emit('packet', response(r.seq, r.cmd, payload)))
    }
    const qr = await fetchQrCode(client, profile)
    expect(qr.sig.toString('hex')).toBe('aa')
    const poll = await pollQrCode(client, qr.sig, profile)
    expect(poll.uin).toBe('10001')
    const login = await loginWithQrResult(client, poll, undefined, profile)
    expect(login).toMatchObject({ success: true, uid: 'u_fixture' })
    expect(client.getSession()?.signToken12B).toBeUndefined()
    await registerOnline(client)
    expect(client.getSigningStatus()?.phase).toBe('online')
    await expect(client.sendCommand('MessageSvc.PbSendMsg', Buffer.from('hello'))).resolves.toMatchObject({ payload: Buffer.from('qq-channel-response') })
    expect(state.sockets).toHaveLength(1)
    expect(calls.filter(c => c.endpoint === '/channel/session').map(c => c.body.uin)).toEqual(['0', '10001'])
    expect(calls.filter(c => c.endpoint === '/sign' && c.body.cmd === 'wtlogin.login')[0].body.uin).toBe('0')
    expect(calls.filter(c => c.endpoint === '/sign').at(-1)!.body.uin).toBe('10001')
    const outgoing = socket.packets.map(unpack)
    expect(new Set(outgoing.map((r: any) => r.seq)).size).toBe(outgoing.length)
    const message = outgoing.at(-1)!
    let at = read(message.head, message.commandEnd)[1]
    at = read(message.head, at)[1]; at = read(message.head, at)[1]; at += message.head.readUInt16BE(at)
    const reserve = read(message.head, at)[0]
    expect(pbFirstBytes(pbFirstBytes(reserve, 24)!, 2)).toBeNull()
    expect(calls.some(c => c.endpoint === '/channel/close')).toBe(false)
  })

  it('rejects a late signing result after disconnect and preserves recovery state', async () => {
    const gate = Promise.withResolvers<unknown>()
    const { client, socket, calls } = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/sign' ? gate.promise : empty)
    await client.connect()
    const before = socket.packets.length
    const pending = expect(client.sendCommand('wtlogin.login', Buffer.from('fixture'))).rejects.toBeInstanceOf(Error)
    await vi.waitFor(() => expect(calls.some(c => c.endpoint === '/sign')).toBe(true))
    client.disconnect()
    gate.resolve(signed())
    await pending
    expect(socket.packets).toHaveLength(before)
    expect(client.getSigningStatus()?.recoveryRequired).toBe(true)
  })

  it('settles an unauthenticated batch after logout without sending it to QQ or clearing the remote device', async () => {
    const { client, socket, calls } = fixture((endpoint, body) => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/sign') return signed()
      if (endpoint === '/channel/session' && body.uin === '0') {
        return { ok: true, requests: [{ id: 17, cmd: establishCommand, data: 'aa' }] }
      }
      return empty
    })
    client.setSession(session()); client.setUin(10001)
    await client.connect(); await registerOnline(client, 'restore')
    client.clearSession(); client.disconnect(); client.setUin(undefined)
    await client.connect(); client.beginQrAttempt()
    const attempt = client.getLoginAttempt()
    expect(client.getSigningStatus()).toMatchObject({ phase: 'prelogin', channelPending: 1, channelDeferred: 1 })
    const count = socket.packets.length
    await client.prepareQSignShutdown()
    expect(() => client.assertLoginAttempt(attempt)).toThrow()
    expect(() => client.beginQrAttempt()).toThrow()
    expect(socket.packets).toHaveLength(count)
    const callbacks = calls.filter(c => c.endpoint === '/channel/complete')
    expect(callbacks).toHaveLength(1)
    expect(callbacks[0].body).toMatchObject({ id: 17, ok: false, data: '' })
    client.clearSession(); client.disconnect(); await client.closeSigning()
    expect(client.getSigningStatus()).toMatchObject({ phase: 'closed', channelPending: 0, recoveryRequired: false })
    expect(calls.some(c => c.endpoint === '/channel/close')).toBe(false)
  })

  it('keeps the socket open until the protocol stop hook gets a completion receipt', async () => {
    const receipt = Promise.withResolvers<unknown>()
    const { client, socket, calls } = fixture(endpoint => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/channel/session') return { ok: true, requests: [{ id: 18, cmd: establishCommand, data: 'aa' }] }
      if (endpoint === '/channel/complete') return receipt.promise
      return endpoint === '/sign' ? signed() : empty
    })
    await client.connect()
    vi.spyOn(selection, 'getSigningSelection').mockReturnValue(sign)
    const protocol = new DirectQQProtocol(new Context())
    protocol['directClient'] = client
    const disconnect = vi.spyOn(client, 'disconnect')
    const stop = protocol['stop']()
    try {
      await vi.waitFor(() => expect(calls.at(-1)?.endpoint).toBe('/channel/complete'))
      expect(calls.at(-1)?.body).toMatchObject({ id: 18, ok: false, error: 'CHANNEL_FAILED' })
      expect(disconnect).not.toHaveBeenCalled()
      expect(socket.isConnected).toBe(true)
    } finally {
      receipt.resolve(empty)
      await stop
    }
    expect(disconnect).toHaveBeenCalledOnce()
    expect(socket.isConnected).toBe(false)
    expect(client.getSigningStatus()).toMatchObject({ phase: 'closed', channelPending: 0, recoveryRequired: false })
  })

  it('rejects late business dispatch and new work, even while an online sign completes normally', async () => {
    const gate = Promise.withResolvers<unknown>()
    const { client, socket, calls } = fixture((endpoint, body) => {
      if (endpoint === '/healthz') return health
      if (endpoint === '/sign') return body.cmd === 'MessageSvc.PbSendMsg' ? gate.promise : signed()
      return empty
    })
    client.setSession(session()); client.setUin(10001)
    await client.connect(); await registerOnline(client, 'restore')
    const before = socket.packets.length
    const pending = expect(client.sendCommand('MessageSvc.PbSendMsg', Buffer.from('fixture'))).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    await vi.waitFor(() => expect(calls.some(c => c.body.cmd === 'MessageSvc.PbSendMsg')).toBe(true))
    const stop = client.prepareQSignShutdown()
    await expect(client.sendHeartbeat()).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    gate.resolve(signed())
    await pending; await stop
    expect(socket.packets).toHaveLength(before)
    expect(client.getSigningStatus()?.httpBusy).toBe(false)
    client.clearSession(); client.disconnect(); await client.closeSigning()
    expect(client.getSigningStatus()?.recoveryRequired).toBe(false)
  })

  it('keeps heartbeats and the next connection independent of a previous QR deadline', async () => {
    const { client, socket } = fixture()
    await client.connect()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    client.beginQrAttempt()
    const stale = client.getLoginAttempt()
    clock.mockReturnValue(180101)
    expect(() => client.assertLoginAttempt(stale)).toThrow()
    await expect(client.sendCommand('wtlogin.trans_emp', Buffer.alloc(0))).rejects.toMatchObject({ code: 'DEADLINE_EXCEEDED' })
    const count = socket.packets.length
    await client.sendHeartbeat()
    expect(socket.packets.length).toBeGreaterThan(count)
    expect(() => client.assertLoginAttempt(stale)).toThrow()
    client.disconnect()
    await client.connect()
    expect(client.getSigningStatus()).toMatchObject({ phase: 'prelogin', recoveryRequired: false })
    expect(() => client.assertLoginAttempt(stale)).toThrow()
    client.beginQrAttempt()
    expect(() => client.assertLoginAttempt(client.getLoginAttempt())).not.toThrow()
  })

  it('restores a saved account when the QR that started the previous connection has expired', async () => {
    const { client, socket } = fixture()
    await client.connect()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    client.beginQrAttempt()
    const attempt = client.getLoginAttempt()
    client.setSession(session())
    await registerOnline(client)
    clock.mockReturnValue(181000)
    socket.disconnect()
    expect(() => client.assertLoginAttempt(attempt)).toThrow()
    client.clearSession()
    client.setSession(session())
    await client.connect()
    await registerOnline(client, 'restore')
    expect(client.getSigningStatus()).toMatchObject({ phase: 'online', recoveryRequired: false })
  })

  it('supports saved-ticket registration and clean reconnect without another socket', async () => {
    const { client, calls } = fixture()
    client.setSession(session()); client.setUin(10001)
    await client.connect(); await registerOnline(client, 'restore')
    client.disconnect()
    await client.connect(); await registerOnline(client, 'reconnect')
    expect(state.sockets).toHaveLength(1)
    expect(calls.filter(c => c.endpoint === '/channel/session').map(c => c.body.uin)).toEqual(['10001', '10001'])
    expect(client.getSigningStatus()?.phase).toBe('online')
  })

  it('stays online during a 30s signer outage and resumes polling without a new session', async () => {
    vi.useFakeTimers()
    let down = false
    const { client, socket, protocol, calls } = await onlineProtocol(endpoint => {
      if (down) throw new TypeError('network unavailable')
      return endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : empty
    })
    const connect = vi.spyOn(socket, 'connect')
    try {
      const start = calls.length
      down = true
      await vi.advanceTimersByTimeAsync(30000)
      expect(calls.slice(start).map(call => call.endpoint)).toEqual(['/healthz', '/healthz'])
      expect(protocol.selfInfo.online).toBe(true)
      expect(client.getSigningStatus()).toMatchObject({ phase: 'online', recoveryRequired: false, lastError: { code: 'HTTP_UNAVAILABLE' } })
      down = false
      await vi.advanceTimersByTimeAsync(limits.pollIntervalMs)
      expect(calls.slice(start + 2).map(call => call.endpoint)).toEqual(['/healthz', '/channel/poll'])
      expect(client.getSigningStatus()?.lastError).toBeUndefined()
      expect(connect).not.toHaveBeenCalled()
      expect(protocol['reconnectTimer']).toBeNull()
    } finally { await protocol['stop'](); vi.useRealTimers() }
  })

  it('recovers the same account after a sustained outage using the real reconnect timer, without QR or replay', async () => {
    vi.useFakeTimers()
    let down = false
    const { client, socket, protocol, calls } = await onlineProtocol(endpoint => {
      if (down) throw new TypeError('network unavailable')
      return endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : empty
    })
    const connect = vi.spyOn(socket, 'connect')
    try {
      down = true
      const start = calls.length
      await vi.advanceTimersByTimeAsync(limits.pollIntervalMs * limits.pollFailureLimit)
      expect(client.getSigningStatus()).toMatchObject({ phase: 'suspended', recoveryRequired: false })
      expect(protocol.selfInfo.online).toBe(false)
      await vi.advanceTimersByTimeAsync(42000)
      expect(connect).toHaveBeenCalledTimes(3)
      expect(calls.slice(start).every(c => c.endpoint === '/healthz')).toBe(true)
      down = false
      await vi.advanceTimersByTimeAsync(33000)
      expect(protocol.selfInfo).toMatchObject({ online: true, uin: '10001', uid: 'u_fixture' })
      expect(client.getSigningStatus()).toMatchObject({ phase: 'online', recoveryRequired: false })
      expect(protocol['reconnectTimer']).toBeNull()
      expect(calls.filter(c => c.endpoint === '/channel/session').map(c => c.body.uin)).toEqual(['10001', '10001'])
      expect(socket.packets.map(unpack).some((p: any) => p.cmd.startsWith('wtlogin.'))).toBe(false)
      expect(state.sockets).toHaveLength(1)
    } finally { await protocol['stop'](); vi.useRealTimers() }
  })

  it('retries a connect failure at the registration poll without falling back to QR', async () => {
    vi.useFakeTimers()
    let polls = 0
    const { client, socket, protocol, qr } = await onlineProtocol(endpoint => {
      if (endpoint === '/channel/poll' && ++polls === 2) {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error(), { syscall: 'connect', code: 'ECONNREFUSED' }) })
      }
      return endpoint === '/healthz' ? health : endpoint === '/sign' ? signed() : empty
    })
    try {
      socket.disconnect()
      await vi.advanceTimersByTimeAsync(5000)
      expect(client.getSigningStatus()).toMatchObject({ phase: 'suspended', recoveryRequired: false })
      expect(qr).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(10000)
      expect(protocol.selfInfo.online).toBe(true)
      expect(polls).toBe(3)
    } finally { await protocol['stop'](); vi.useRealTimers() }
  })

  it('does not revive a manual logout while a reconnect is waiting for the signer', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<unknown>()
    let wait = false
    const { protocol, socket, calls } = await onlineProtocol(endpoint =>
      endpoint === '/healthz' ? (wait ? gate.promise : health) : endpoint === '/sign' ? signed() : empty)
    try {
      wait = true
      socket.disconnect()
      await vi.advanceTimersByTimeAsync(5000)
      expect(calls.at(-1)?.endpoint).toBe('/healthz')
      await protocol.logout()
      gate.resolve(health)
      await vi.advanceTimersByTimeAsync(90000)
      expect(protocol.selfInfo.online).toBe(false)
      expect(protocol['reconnectTimer']).toBeNull()
      expect(calls.filter(c => c.endpoint === '/channel/session')).toHaveLength(1)
    } finally { await protocol['stop'](); vi.useRealTimers() }
  })

  it('keeps the saved account when QQ registration times out during reconnect', async () => {
    vi.useFakeTimers()
    const { protocol, socket, qr } = await onlineProtocol(undefined)
    try {
      const reply = socket.respond
      socket.respond = (packet: Buffer) => {
        if (!unpack(packet).cmd.endsWith('SsoInfoSync')) reply(packet)
      }
      socket.disconnect()
      await vi.advanceTimersByTimeAsync(15001)
      expect(protocol.selfInfo.online).toBe(false)
      expect(qr).not.toHaveBeenCalled()
      socket.respond = reply
      await vi.advanceTimersByTimeAsync(10000)
      expect(protocol.selfInfo).toMatchObject({ online: true, uin: '10001' })
    } finally { await protocol['stop'](); vi.useRealTimers() }
  })

  it('rejects unsuccessful QQ registration and keeps business blocked', async () => {
    const { client, socket } = fixture()
    await client.connect(); client.setSession(session())
    socket.respond = (packet: Buffer) => { const r = unpack(packet); queueMicrotask(() => socket.emit('packet', response(r.seq, r.cmd, Buffer.alloc(0)))) }
    await expect(registerOnline(client)).rejects.toThrow('QSign上线注册未成功')
    await expect(client.sendCommand('MessageSvc.PbSendMsg', Buffer.alloc(0))).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(client.getSigningStatus()?.phase).toBe('registering')
  })

  it('cancels an old QR attempt and rotates its key pair and random key', async () => {
    const { client } = fixture()
    await client.connect()
    client.beginQrAttempt()
    const attempt = client.getLoginAttempt(), pub = client.getEcdhPublicKey(), random = client.getLoginRandomKey()
    client.beginQrAttempt()
    expect(client.getEcdhPublicKey()).not.toEqual(pub)
    expect(client.getLoginRandomKey()).not.toEqual(random)
    expect(() => client.assertLoginAttempt(attempt)).toThrow()
    expect(() => client.setGuid(Buffer.alloc(16, 0x55))).toThrow(expect.objectContaining({ code: 'RESTART_REQUIRED' }))
  })

  it('sends report-only prelogin channels as protocol 13 with empty-key encryption', async () => {
    const { client, socket, calls } = fixture(endpoint => endpoint === '/healthz' ? health : endpoint === '/channel/session' ? { ok: true, requests: [{ id: 1, cmd: reportCommand, data: 'ab' }] } : endpoint === '/sign' ? signed() : empty)
    await client.connect()
    await vi.waitFor(() => expect(calls.some(c => c.endpoint === '/channel/complete')).toBe(true))
    expect(socket.packets.map(unpack).find((r: any) => r.cmd === reportCommand)).toMatchObject({ protocol: 13, enc: 2, uin: '0' })
    expect(client.getSigningStatus()?.phase).toBe('prelogin')
  })

  it('does not open QQ TCP after cancellation while waiting for health', async () => {
    const gate = Promise.withResolvers<unknown>()
    const { client, socket, calls } = fixture(endpoint => endpoint === '/healthz' ? gate.promise : empty)
    const connect = vi.spyOn(socket, 'connect')
    const pending = expect(client.connect()).rejects.toBeInstanceOf(Error)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    client.disconnect()
    gate.resolve(health)
    await pending
    expect(connect).not.toHaveBeenCalled()
    expect(socket.packets).toHaveLength(0)
  })

  it('does not attach a signer or restart timers when a TCP connect returns after stop', async () => {
    const gate = Promise.withResolvers<void>()
    const { client, socket, calls } = fixture()
    const connect = vi.spyOn(socket, 'connect').mockImplementation(async () => { await gate.promise; socket.isConnected = true })
    const pending = expect(client.connect()).rejects.toBeInstanceOf(Error)
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce())
    client.disconnect(); await client.closeSigning()
    gate.resolve(); await pending
    expect(socket.isConnected).toBe(false)
    expect(socket.packets).toHaveLength(0)
    expect(calls.map(c => c.endpoint)).toEqual(['/healthz'])
    await expect(client.connect()).rejects.toMatchObject({ code: 'STALE_CONTEXT' })
    expect(connect).toHaveBeenCalledOnce()
  })

  it('rejects outstanding QQ requests immediately on a remote close', async () => {
    const { client, socket } = fixture()
    await client.connect(); client.setSession(session()); await registerOnline(client)
    socket.respond = undefined
    const before = socket.packets.length
    const pending = expect(client.sendCommand('MessageSvc.PbSendMsg', Buffer.from('hello'))).rejects.toThrow('Disconnected')
    await vi.waitFor(() => expect(socket.packets.length).toBeGreaterThan(before))
    socket.disconnect()
    await pending
    expect((client as any).pendingPackets.size).toBe(0)
  })

  it('uses the matching standard compressed ECDH point for QSign and preserves the Native prefix', () => {
    const signed = generateEcdhKeyPair(true)
    const verifier = createECDH('secp192k1'); verifier.setPrivateKey(signed.privateKey)
    expect(signed.publicKey).toEqual(verifier.getPublicKey(undefined, 'compressed'))
    const native = generateEcdhKeyPair()
    verifier.setPrivateKey(native.privateKey)
    expect(native.publicKey[0]).toBe(2)
    expect(native.publicKey.subarray(1)).toEqual(verifier.getPublicKey().subarray(1, 25))
  })
})
