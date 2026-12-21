import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { QSignRecovery, hasInstanceGuard } from '../../../src/qqProtocol/direct-lib/qsign/recovery'
import { acquireDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'

const roots: string[] = []
const config = { baseUrl: 'http://fixture.invalid:18080', apiKey: 'private-fixture-key', runtime: 'linux-3.2.36-55173' as const, requestTimeoutMs: 1000, autoRecover: true }
const device = '39'.repeat(16)
const key = createHash('sha256').update(config.baseUrl + '\0' + device).digest('hex')
const health = { ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true }
const faults = vi.hoisted(() => ({ sync: vi.fn<() => void>() }))
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, fsyncSync(fd: number) { faults.sync(); fs.fsyncSync(fd) } }
})
function fixture(handler?: (endpoint: string) => Response | Promise<Response>) {
  const root = mkdtempSync(path.join(tmpdir(), 'qsign-recover-')); roots.push(root)
  const directory = root, installationFile = path.join(root, 'instance.json')
  const calls: string[] = []
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const endpoint = new URL(String(url)).pathname; calls.push(endpoint)
    if (endpoint !== '/healthz') expect(JSON.parse(String(init?.body))).toEqual({ machine_id: device })
    return handler ? handler(endpoint) : Response.json(endpoint === '/healthz' ? health : { ok: true })
  })
  const manager = (guard = true, enabled = true) => new QSignRecovery({ ...config, autoRecover: enabled }, { directory, installationFile, guard: () => guard, fetch: fetcher })
  const m = manager(); m.select(device)
  const record = (suffix: string) => path.join(root, key + suffix)
  const dirty = async () => { const lease = acquireDeviceSession(root, config.baseUrl, device); await lease.release(false) }
  return { root, record, m, manager, calls, fetcher, dirty, installationFile }
}
afterEach(() => {
  faults.sync.mockReset()
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('qsign-recover-')) throw new Error('Invalid cleanup root')
    rmSync(root, { recursive: true, force: true })
  }
})

describe('managed QSign recovery', () => {
  it('remembers the selected account per device and honours explicit logout across restarts', () => {
    const f = fixture(); f.m.adopt(); f.m.rememberAccount('10001')
    const next = f.manager(); next.select(device)
    expect(next.selectedAccount()).toBe('10001')
    expect(next.matchesDevice(device)).toBe(true)
    expect(next.matchesDevice('55'.repeat(16))).toBe(false)
    next.rememberAccount()
    const loggedOut = f.manager(); loggedOut.select(device)
    expect(loggedOut.canResumeAccount()).toBe(false)
    expect(loggedOut.selectedAccount()).toBeUndefined()
  })
  it('retains the original record when the transaction cannot be made durable', async () => {
    const f = fixture(); await f.dirty(); f.m.adopt()
    faults.sync.mockImplementation(() => { throw Object.assign(new Error('private-storage-path'), { code: 'ENOSPC' }) })
    await expect(f.m.prepare()).rejects.toMatchObject({ code: 'LOCAL_STATE_ERROR' })
    expect(f.calls).toEqual(['/healthz'])
    expect(existsSync(f.record('.recovery.json'))).toBe(true)
    expect(f.m.status().stage).toBe('paused')
    expect(JSON.stringify(f.m.status())).not.toContain('private-storage-path')
  })
  it.each(['prepared', 'initializing', 'awaiting-login', 'verifying'])('resumes after a crash in %s without declaring success', async stage => {
    const f = fixture(); await f.dirty(); f.m.adopt(); await f.m.prepare()
    const tx = JSON.parse(readFileSync(f.record('.transaction.json'), 'utf8'))
    writeFileSync(f.record('.transaction.json'), JSON.stringify({ ...tx, stage }))
    await f.dirty()
    const next = f.manager(); next.select(device); await next.prepare()
    expect(next.status().stage).toBe('initializing')
    expect(f.calls.filter(p => p === '/channel/close')).toHaveLength(2)
  })
  it('does not count a clean restart while waiting for QR as a new recovery failure', async () => {
    const f = fixture(); await f.dirty(); f.m.adopt(); await f.m.prepare(); f.m.awaitingLogin()
    const next = f.manager(); next.select(device); await next.prepare()
    expect(next.status()).toMatchObject({ stage: 'awaiting-login', attempt: 1 })
    expect(f.calls.filter(p => p === '/channel/close')).toHaveLength(1)
  })
  it('does not infer ownership from old files or a PID and requires explicit adoption', async () => {
    const f = fixture(); await f.dirty()
    expect(f.m.status()).toMatchObject({ managed: false, canAdopt: true })
    await f.m.prepare()
    expect(f.calls).toEqual([])
    expect(existsSync(f.record('.recovery.json'))).toBe(true)
    f.m.adopt()
    expect(f.m.status().managed).toBe(true)
  })
  it.each([[false, true], [true, false]])('never adopts without guard=%s and enabled=%s', async (guard, enabled) => {
    const f = fixture(); await f.dirty()
    const before = readdirSync(f.root)
    const m = f.manager(guard, enabled); m.select(device)
    expect(() => m.adopt()).toThrow()
    await m.prepare()
    expect(f.calls).toEqual([])
    expect(readdirSync(f.root)).toEqual(before)
  })
  it('does not accept an environment flag as proof of a kernel lock', () => {
    expect(hasInstanceGuard()).toBe(false)
  })
  it('registers a fresh installation and never closes a healthy session', async () => {
    const f = fixture()
    writeFileSync(f.installationFile, JSON.stringify({ schemaVersion: 1, id: randomUUID() }))
    f.m.registerFresh()
    expect(f.m.status().managed).toBe(true)
    await f.m.prepare()
    expect(f.calls).toEqual([])
  })
  it('backs up only the matching device, waits for functional verification and preserves credentials', async () => {
    const f = fixture(); await f.dirty(); f.m.adopt()
    const credentials = path.join(f.root, 'qq-session-fixture.json')
    writeFileSync(credentials, 'private-login-file')
    const other = acquireDeviceSession(f.root, config.baseUrl, '44'.repeat(16))
    const otherFiles = readdirSync(f.root).filter(n => !n.startsWith(key) && /\.lock|\.recovery\.json/.test(n))
    await f.m.prepare()
    expect(f.calls).toEqual(['/healthz', '/channel/close'])
    expect(existsSync(f.record('.recovery.json'))).toBe(false)
    expect(f.m.status().stage).toBe('initializing')
    f.m.complete()
    expect(f.m.status().stage).toBe('initializing')
    f.m.awaitingLogin(); f.m.verifying(); f.m.complete()
    expect(f.m.status().stage).toBe('recovered')
    expect(readFileSync(credentials, 'utf8')).toBe('private-login-file')
    for (const n of otherFiles) expect(existsSync(path.join(f.root, n))).toBe(true)
    for (const secret of [device, config.apiKey, config.baseUrl, f.root]) expect(JSON.stringify(f.m.status())).not.toContain(secret)
    expect(readdirSync(path.join(f.root, 'archive', key), { recursive: true }).some(p => String(p).endsWith('recovery.json.backup.json'))).toBe(true)
    await other.release(true)
  })
  it('coalesces simultaneous recovery and does not bypass another guard owner', async () => {
    const gate = Promise.withResolvers<Response>()
    const f = fixture(endpoint => endpoint === '/healthz' ? Response.json(health) : gate.promise)
    await f.dirty(); f.m.adopt()
    const a = f.m.prepare(), b = f.m.prepare()
    await vi.waitFor(() => expect(f.calls).toContain('/channel/close'))
    expect(() => f.m.adopt()).toThrow()
    gate.resolve(Response.json({ ok: true }))
    await Promise.all([a, b])
    expect(f.calls.filter(p => p === '/channel/close')).toHaveLength(1)
  })
  it.each([401, 403])('retains the old record on authentication failure %s', async status => {
    const f = fixture(endpoint => Response.json(endpoint === '/healthz' ? health : {}, { status: endpoint === '/healthz' ? 200 : status }))
    await f.dirty(); f.m.adopt()
    await expect(f.m.prepare()).rejects.toMatchObject({ code: 'AUTH_REJECTED' })
    expect(f.m.status()).toMatchObject({ stage: 'paused', lastError: 'AUTH_REJECTED' })
    expect(existsSync(f.record('.recovery.json'))).toBe(true)
    expect(f.m.canAutoRetry('AUTH_REJECTED')).toBe(false)
  })
  it.each([new Response('', { status: 500 }), Response.json({ ok: false })])('does not replay an unsuccessful close', async response => {
    const f = fixture(endpoint => endpoint === '/healthz' ? Response.json(health) : response)
    await f.dirty(); f.m.adopt()
    await expect(f.m.prepare()).rejects.toMatchObject({ retry: 'operator-recovery' })
    const next = f.manager(); next.select(device)
    await expect(next.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    expect(f.calls.filter(p => p === '/channel/close')).toHaveLength(1)
    expect(existsSync(f.record('.recovery.json'))).toBe(true)
  })
  it('keeps timeout uncertainty durable and requires an explicit retry', async () => {
    vi.useFakeTimers()
    const f = fixture(endpoint => endpoint === '/healthz' ? Response.json(health) : new Promise(() => {}))
    await f.dirty(); f.m.adopt()
    const task = expect(f.m.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    await vi.advanceTimersByTimeAsync(1001); await task
    expect(f.m.status().stage).toBe('uncertain')
    const next = f.manager(); next.select(device)
    expect(next.canAutoRetry()).toBe(false)
    expect(existsSync(f.record('.recovery.json'))).toBe(true)
    next.retry()
    expect(next.status().stage).toBe('prepared')
  })
  it('resumes a confirmed close after a crash without dispatching it again', async () => {
    const f = fixture(); await f.dirty(); f.m.adopt()
    const old = readFileSync(f.record('.recovery.json'), 'utf8')
    await f.m.prepare()
    const tx = JSON.parse(readFileSync(f.record('.transaction.json'), 'utf8'))
    writeFileSync(f.record('.transaction.json'), JSON.stringify({ ...tx, stage: 'closed' }))
    writeFileSync(f.record('.recovery.json'), old)
    const next = f.manager(); next.select(device); await next.prepare()
    expect(f.calls.filter(p => p === '/channel/close')).toHaveLength(1)
    expect(next.status().stage).toBe('initializing')
  })
  it('turns a crash during close into uncertainty and leaves all records intact', async () => {
    const f = fixture(); await f.dirty(); f.m.adopt(); await f.m.prepare()
    const tx = JSON.parse(readFileSync(f.record('.transaction.json'), 'utf8'))
    writeFileSync(f.record('.transaction.json'), JSON.stringify({ ...tx, stage: 'closing' }))
    const next = f.manager(); next.select(device)
    expect(next.status().stage).toBe('uncertain')
    await expect(next.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    expect(f.calls.filter(p => p === '/channel/close')).toHaveLength(1)
  })
  it('refuses records replaced while a close is in progress', async () => {
    const gate = Promise.withResolvers<Response>()
    const f = fixture(endpoint => endpoint === '/healthz' ? Response.json(health) : gate.promise)
    await f.dirty(); f.m.adopt()
    const task = expect(f.m.prepare()).rejects.toMatchObject({ code: 'DEVICE_IN_USE' })
    await vi.waitFor(() => expect(f.calls).toContain('/channel/close'))
    writeFileSync(f.record('.recovery.json'), 'replacement-owner')
    gate.resolve(Response.json({ ok: true })); await task
    expect(readFileSync(f.record('.recovery.json'), 'utf8')).toBe('replacement-owner')
    expect(f.m.status().stage).toBe('paused')
  })
  it('bounds failed recovery cycles and resets the counter after a verified recovery', async () => {
    const f = fixture(); f.m.adopt()
    for (let attempt = 1; attempt <= 3; attempt++) {
      await f.dirty(); await f.m.prepare()
      expect(f.m.status().attempt).toBe(attempt)
      f.m.failed('REMOTE_STATE_UNCERTAIN')
    }
    expect(f.m.status().stage).toBe('paused')
    await expect(f.m.prepare()).rejects.toMatchObject({ code: 'RECOVERY_PAUSED' })
    f.m.retry(); await f.dirty(); await f.m.prepare()
    f.m.verifying(); f.m.complete()
    expect(f.m.canAutoRetry('REMOTE_STATE_UNCERTAIN')).toBe(true)
    await f.dirty(); await f.m.prepare()
    expect(f.m.status().attempt).toBe(1)
  })
})
