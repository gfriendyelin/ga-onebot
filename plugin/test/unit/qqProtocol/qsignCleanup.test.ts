import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { acquireDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'
import { createQSignProvider } from '../../../src/qqProtocol/direct-lib/qsign/provider'
import { QSIGN_RUNTIME } from '../../../src/qqProtocol/direct-lib/qsign/config'

const faults = vi.hoisted(() => ({ before: vi.fn<(op: string, file: string) => void>() }))
vi.mock('node:fs', async original => {
  const real = await original<typeof import('node:fs')>()
  return {
    ...real,
    readFileSync(file: string, encoding: BufferEncoding) {
      faults.before('read', file)
      return real.readFileSync(file, encoding)
    },
    unlinkSync(file: string) {
      faults.before('remove', file)
      return real.unlinkSync(file)
    },
  }
})

const url = 'http://127.0.0.1:18080'
const device = '22'.repeat(16)
let root: string
const files = () => readdirSync(root).sort()
const acquire = () => acquireDeviceSession(root, url, device)
const busy = (code = 'EBUSY') => Object.assign(new Error('private-path'), { code })
beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(path.join(tmpdir(), 'qsign-release-'))
})
afterEach(() => {
  vi.useRealTimers()
  faults.before.mockReset()
  if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('qsign-release-')) throw new Error('Unexpected test directory')
  rmSync(root, { recursive: true, force: true })
})

describe('device release under file contention', () => {
  it.each([
    ['read', '.lock', 'EACCES'],
    ['remove', '.recovery.json', 'EPERM'],
    ['remove', '.lock', 'EBUSY'],
  ])('waits for %s of %s and lets the same device start again (%s)', async (op, suffix, code) => {
    const lease = acquire()
    let attempts = 0
    faults.before.mockImplementation((action, file) => {
      if (action === op && file.endsWith(suffix) && ++attempts <= 2) throw busy(code)
    })
    const task = lease.release(true)
    expect(files().some(n => n.endsWith('.lock'))).toBe(true)
    expect(() => acquire()).toThrow('operator recovery')
    await vi.runAllTimersAsync()
    await task
    expect(attempts).toBe(3)
    expect(files()).toEqual([])
    await acquire().release(true)
  })

  it('keeps the original dirty decision even if another caller asks for a clean release', async () => {
    const lease = acquire()
    let calls = 0
    faults.before.mockImplementation((op, file) => {
      if (op === 'remove' && file.endsWith('.lock') && ++calls === 1) throw busy()
    })
    const dirty = lease.release(false)
    const concurrent = lease.release(true)
    await vi.runAllTimersAsync()
    await Promise.all([dirty, concurrent])
    expect(files()).toEqual([expect.stringMatching(/\.recovery\.json$/)])
    expect(() => acquire()).toThrow('operator recovery')
  })

  it('checks ownership again after waiting and leaves a replacement owner untouched', async () => {
    const lease = acquire()
    const [lock] = files()
    faults.before.mockImplementation((op, file) => {
      if (op === 'remove' && file.endsWith('.recovery.json')) throw busy()
    })
    const result = expect(lease.release(true)).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    writeFileSync(path.join(root, lock), JSON.stringify({ pid: process.pid, nonce: 'replacement' }))
    await vi.runAllTimersAsync()
    await result
    expect(files()).toHaveLength(2)
    expect(JSON.parse(readFileSync(path.join(root, lock), 'utf8')).nonce).toBe('replacement')
  })

  it('does not remove a different recovery record during a retry', async () => {
    const lease = acquire()
    const marker = path.join(root, files()[1])
    let attempts = 0
    faults.before.mockImplementation((op, file) => {
      if (op === 'remove' && file === marker && ++attempts === 1) throw busy()
    })
    const result = expect(lease.release(true)).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    writeFileSync(marker, '{"reason":"external"}')
    await vi.runAllTimersAsync()
    await result
    expect(readFileSync(marker, 'utf8')).toBe('{"reason":"external"}')
    expect(attempts).toBe(1)
  })

  it('waits for a release already started by the abort event and bounds permanent failures', async () => {
    const controller = new AbortController()
    const provider = createQSignProvider({ baseUrl: url, runtime: QSIGN_RUNTIME }, {
      stateDirectory: root,
      fetch: async url => Response.json(String(url).endsWith('/healthz')
        ? { ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true }
        : { ok: true, requests: [] }),
    })
    await provider.init({ signal: controller.signal, sendChannel: vi.fn(), reportError: vi.fn() })
    await provider.attachConnection({ connectionEpoch: 1, identityEpoch: 1 }, { machineId: device, uin: '0', qimei: '' })
    let calls = 0
    faults.before.mockImplementation((op, file) => {
      if (op === 'remove' && file.endsWith('.recovery.json')) { calls++; throw busy() }
    })
    controller.abort()
    let closed = false
    const pending = provider.close().then(() => { closed = true })
    await vi.advanceTimersByTimeAsync(10)
    expect(closed).toBe(false)
    await vi.advanceTimersByTimeAsync(2000)
    expect(closed).toBe(true)
    await pending
    expect(calls).toBeGreaterThan(1)
    expect(calls).toBeLessThan(10)
    expect(files().some(n => n.endsWith('.recovery.json'))).toBe(true)
    expect(provider.status()).toMatchObject({ recoveryRequired: true, lastError: { code: 'REMOTE_STATE_UNCERTAIN', message: expect.stringContaining('EBUSY') } })
    expect(JSON.stringify(provider.status())).not.toContain('private-path')
  })
})
