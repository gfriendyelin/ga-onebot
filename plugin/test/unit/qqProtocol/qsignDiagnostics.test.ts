import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { acquireDeviceSession, inspectDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'
import { createQSignProvider } from '../../../src/qqProtocol/direct-lib/qsign/provider'
import { signingAdvice } from '../../../src/qqProtocol/direct-lib/signing/advice'

const faults = vi.hoisted(() => ({ check: vi.fn<(op: string) => void>() }))
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs,
    mkdirSync: (...args: Parameters<typeof fs.mkdirSync>) => { faults.check('mkdir'); return fs.mkdirSync(...args) },
    openSync: (...args: Parameters<typeof fs.openSync>) => { faults.check('open'); return fs.openSync(...args) },
    fsyncSync: (...args: Parameters<typeof fs.fsyncSync>) => { faults.check('sync'); return fs.fsyncSync(...args) },
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => { faults.check('stat'); return fs.lstatSync(...args) },
    unlinkSync: (...args: Parameters<typeof fs.unlinkSync>) => { faults.check('unlink'); return fs.unlinkSync(...args) },
  }
})
let root: string
const url = 'http://127.0.0.1:18080', guid = '42'.repeat(16)
const stamp = { connectionEpoch: 1, identityEpoch: 1 }
const identity = { machineId: guid, uin: '0', qimei: '' as const }
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'qsign-diag-')) })
afterEach(() => {
  faults.check.mockReset()
  if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('qsign-diag-')) throw new Error('Unexpected fixture directory')
  rmSync(root, { recursive: true, force: true })
})

describe('QSign filesystem diagnosis', () => {
  it.each([['mkdir', 'EACCES'], ['open', 'EROFS'], ['sync', 'ENOSPC'], ['open', 'EDQUOT']])('reports %s/%s without exposing raw filesystem errors', (op, code) => {
    faults.check.mockImplementation(action => { if (action === op) throw Object.assign(new Error('private-path-and-key'), { code }) })
    expect(() => acquireDeviceSession(root, url, guid)).toThrow(expect.objectContaining({ code: 'LOCAL_STATE_ERROR', details: { operation: expect.any(String), systemCode: code } }))
    try { acquireDeviceSession(root, url, guid) } catch (error) { expect(JSON.stringify(error)).not.toContain('private-path-and-key') }
  })
  it('reports an unreadable diagnostic directory without mutation', () => {
    faults.check.mockImplementation(op => { if (op === 'stat') throw Object.assign(new Error('private'), { code: 'EACCES' }) })
    expect(inspectDeviceSession(root, url, guid)).toMatchObject({ filesystemError: { operation: 'inspect-directory', systemCode: 'EACCES' } })
    expect(readdirSync(root)).toEqual([])
  })
  it('keeps owned records when rejected-session cleanup cannot complete', async () => {
    vi.useFakeTimers()
    const provider = createQSignProvider({ baseUrl: url, runtime: 'linux-3.2.36-55173' }, {
      stateDirectory: root,
      fetch: async input => String(input).endsWith('/healthz') ? Response.json({ ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true }) : new Response('', { status: 401 }),
    })
    try {
      await provider.init({ signal: new AbortController().signal, sendChannel: vi.fn(), reportError: vi.fn() })
      faults.check.mockImplementation(op => { if (op === 'unlink') throw Object.assign(new Error('private'), { code: 'EACCES' }) })
      const rejected = expect(provider.attachConnection(stamp, identity)).rejects.toMatchObject({ code: 'AUTH_REJECTED' })
      await vi.runAllTimersAsync()
      await rejected
      expect(provider.status()).toMatchObject({ recoveryRequired: true, lastError: { code: 'LOCAL_STATE_ERROR', details: { systemCode: 'EACCES' } } })
      expect(signingAdvice(provider.status())).toContain('PUID/PGID')
      expect(readdirSync(root)).toHaveLength(2)
    } finally { await provider.close(); vi.useRealTimers() }
  })
})
