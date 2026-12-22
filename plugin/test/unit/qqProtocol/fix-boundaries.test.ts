import { afterEach, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { QSignRecovery } from '../../../src/qqProtocol/direct-lib/qsign/recovery'
import { normalizeQSignConfig } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { DEFAULT_PROFILE_DOCUMENT } from '../../../src/qqProtocol/direct-lib/qsign/profile-document'
import { acquireDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'

const roots: string[] = []
const origin = 'http://fixture.invalid:18080'
const device = '51'.repeat(16)
const physicalKey = createHash('sha256').update(origin + '\0' + device).digest('hex')
const profileB = { ...DEFAULT_PROFILE_DOCUMENT, id: 'offline-test-profile',
  qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, version: '3.2.40', build: 60000, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' } }

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'b56-fixes-boundary-')); roots.push(root)
  const installationFile = path.join(root, 'instance.json')
  const instanceId = randomUUID()
  writeFileSync(installationFile, JSON.stringify({ schemaVersion: 1, id: instanceId }))
  const a = normalizeQSignConfig({ baseUrl: origin, autoRecover: true, profile: DEFAULT_PROFILE_DOCUMENT })
  const b = normalizeQSignConfig({ baseUrl: origin, autoRecover: true, profile: profileB })
  const binding = (config: typeof a) => ({
    profileFingerprint: config.profile.profileFingerprint, runtime: config.runtime,
    adapter: 'qsign-linux' as const, adapterVersion: 1 as const,
  })
  const fetcher = vi.fn(async (url: string | URL | Request) => {
    if (String(url).endsWith('/healthz')) return Response.json({ ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true })
    if (String(url).endsWith('/channel/close')) return Response.json({ ok: true })
    throw Error('Unexpected fixture request')
  })
  const manager = (config = b) => new QSignRecovery(config, { directory: root, installationFile, guard: () => true, fetch: fetcher })
  const file = (suffix: string) => path.join(root, physicalKey + suffix)
  const owner = (config = a) => ({
    schemaVersion: 2, instanceId, activeProfile: binding(config), accounts: {},
  })
  const tx = (config = a) => ({
    schemaVersion: 2, id: randomUUID(), attempt: 1, stage: 'prepared',
    startedAt: 1, updatedAt: 2, profileFingerprint: config.profile.profileFingerprint, runtime: config.runtime,
  })
  const marker = () => writeFileSync(file('.recovery.json'), JSON.stringify({ schemaVersion: 1, reason: 'active-session' }))
  const closeCalls = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/channel/close')).length
  return { root, instanceId, a, b, binding, file, fetcher, manager, owner, tx, marker, closeCalls }
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('b56-fixes-boundary-')) throw Error('Invalid cleanup target')
    rmSync(root, { recursive: true, force: true })
  }
})

it('FIX-C02-A absence of a transaction cannot make old custom-profile markers belong to the default profile', async () => {
  const f = fixture()
  const old = f.owner(f.b); old.instanceId = randomUUID()
  const before = JSON.stringify(old)
  writeFileSync(f.file('.managed.json'), before); f.marker()
  const manager = f.manager(f.a)
  manager.select(device)
  expect(manager.status().profileMismatch).toBeDefined()
  let rejected = false
  try { manager.adopt(); await manager.prepare() } catch { rejected = true }
  expect({ rejected, preserved: readFileSync(f.file('.managed.json'), 'utf8') === before, closeCalls: f.closeCalls() })
    .toEqual({ rejected: true, preserved: true, closeCalls: 0 })
})

it('FIX-C02-B a known same-custom-profile owner can be explicitly adopted without a prior recovery transaction', () => {
  const f = fixture()
  const old = f.owner(f.b); old.instanceId = randomUUID()
  writeFileSync(f.file('.managed.json'), JSON.stringify(old)); f.marker()
  const manager = f.manager(f.b)
  manager.select(device)
  expect(() => manager.adopt()).not.toThrow()
  expect(JSON.parse(readFileSync(f.file('.managed.json'), 'utf8')).instanceId).toBe(f.instanceId)
})

it('FIX-C02-C matching fingerprint does not authorize a transaction reporting a different runtime', async () => {
  const f = fixture()
  writeFileSync(f.file('.managed.json'), JSON.stringify(f.owner(f.b)))
  writeFileSync(f.file('.transaction.json'), JSON.stringify({ ...f.tx(f.b), runtime: f.a.runtime }))
  f.marker()
  const manager = f.manager(f.b)
  manager.select(device)
  let rejected = false
  try { await manager.prepare() } catch { rejected = true }
  expect({ rejected, closeCalls: f.closeCalls() }).toEqual({ rejected: true, closeCalls: 0 })
})

it('FIX-C05-A disabling automatic recovery must not silently permit another profile unfinished transaction', async () => {
  const f = fixture()
  writeFileSync(f.file('.managed.json'), JSON.stringify(f.owner(f.a)))
  writeFileSync(f.file('.transaction.json'), JSON.stringify(f.tx(f.a)))
  const manager = f.manager(normalizeQSignConfig({ ...f.b, autoRecover: false }))
  manager.select(device)
  let rejected = false
  try { await manager.prepare() } catch { rejected = true }
  expect({ rejected, closeCalls: f.closeCalls() }).toEqual({ rejected: true, closeCalls: 0 })
})

it('FIX-C05-B a legacy B5.5 owner still retains the correct version binding after a disabled-recovery switch', async () => {
  const f = fixture()
  writeFileSync(f.file('.managed.json'), JSON.stringify({ schemaVersion: 1, instanceId: f.instanceId, resumeAllowed: true }))
  const before = readFileSync(f.file('.managed.json'), 'utf8')
  const manager = f.manager(normalizeQSignConfig({ ...f.b, autoRecover: false }))
  manager.select(device)
  try { await manager.prepare() } catch {
    expect(readFileSync(f.file('.managed.json'), 'utf8')).toBe(before)
    expect(f.fetcher).not.toHaveBeenCalled()
    return
  }
  const lease = acquireDeviceSession(f.root, origin, device)
  await lease.release(false)
  const restarted = f.manager(f.b)
  restarted.select(device)
  expect(restarted.status().profileMismatch).toBeUndefined()
})

it('FIX-C05-C disabled recovery cannot switch metadata while an unfinished migration journal still binds old records', async () => {
  const f = fixture()
  const ownerText = JSON.stringify(f.owner(f.a)) + '\n'
  const txText = JSON.stringify({ ...f.tx(f.a), stage: 'recovered' }) + '\n'
  writeFileSync(f.file('.managed.json'), ownerText)
  writeFileSync(f.file('.transaction.json'), txText)
  const entry = (content: string) => ({ sourceDigest: '0'.repeat(64), targetDigest: createHash('sha256').update(content).digest('hex'), content, backup: 'fixture-backup' })
  writeFileSync(path.join(f.root, '.profile-migration.json'), JSON.stringify({
    schemaVersion: 1, id: randomUUID(), target: f.binding(f.a), files: { managed: entry(ownerText), transaction: entry(txText) },
  }))
  const manager = f.manager(normalizeQSignConfig({ ...f.b, autoRecover: false }))
  manager.select(device)
  try { await manager.prepare() } catch {
    expect(readFileSync(f.file('.managed.json'), 'utf8')).toBe(ownerText)
    expect(readFileSync(f.file('.transaction.json'), 'utf8')).toBe(txText)
    expect(f.fetcher).not.toHaveBeenCalled()
    return
  }
  expect(() => f.manager(f.b).select(device)).not.toThrow()
})
