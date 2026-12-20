import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { acquireDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'

const roots: string[] = []
const leases: ReturnType<typeof acquireDeviceSession>[] = []
const service = 'http://127.0.0.1:18080'
const device = '11'.repeat(16)
function root() { const directory = mkdtempSync(path.join(tmpdir(), 'qsign-session-')); roots.push(directory); return directory }
function acquire(directory: string, baseUrl = service) { const lease = acquireDeviceSession(directory, baseUrl, device); leases.push(lease); return lease }
afterEach(async () => {
  for (const lease of leases.splice(0)) { try { await lease.release(false) } catch {} }
  for (const directory of roots.splice(0)) {
    if (!directory.startsWith(path.resolve(tmpdir()) + path.sep) || !path.basename(directory).startsWith('qsign-session-')) throw new Error('Invalid cleanup root')
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('QSign device ownership and durable recovery', () => {
  it('holds one owner and releases a clean session idempotently', async () => {
    const directory = root()
    const lease = acquire(directory)
    expect(() => acquire(directory)).toThrow('operator recovery')
    expect(readdirSync(directory)).toHaveLength(2)
    await lease.release(true)
    await lease.release(true)
    expect(readdirSync(directory)).toEqual([])
    await acquire(directory).release(true)
  })

  it('keeps recovery across instances without storing credentials or payloads', async () => {
    const directory = root()
    await acquire(directory).release(false)
    expect(() => acquire(directory)).toThrow('operator recovery')
    const files = readdirSync(directory)
    expect(files).toHaveLength(1)
    expect(JSON.parse(readFileSync(path.join(directory, files[0]), 'utf8'))).toEqual({ schemaVersion: 1, reason: 'active-session' })
  })

  it('never steals an existing lock based on an apparently stale PID', () => {
    const directory = root()
    const key = createHash('sha256').update(service + '\0' + device).digest('hex')
    writeFileSync(path.join(directory, key + '.lock'), JSON.stringify({ pid: 2147483647, nonce: 'previous-owner' }))
    expect(() => acquire(directory)).toThrow('operator recovery')
    expect(JSON.parse(readFileSync(path.join(directory, key + '.lock'), 'utf8')).nonce).toBe('previous-owner')
  })

  it('does not delete ownership records replaced by another owner', async () => {
    const directory = root()
    const lease = acquire(directory)
    const lock = readdirSync(directory).find(file => file.endsWith('.lock'))!
    writeFileSync(path.join(directory, lock), JSON.stringify({ pid: process.pid, nonce: 'another-owner' }))
    await expect(lease.release(true)).rejects.toThrow('operator recovery')
    expect(readdirSync(directory)).toHaveLength(2)
  })

  it('separates namespaces for distinct signer services', () => {
    const directory = root()
    acquire(directory)
    acquire(directory, 'http://127.0.0.1:28080')
    expect(readdirSync(directory)).toHaveLength(4)
  })
})
