import { afterEach, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { QSignRecovery } from '../../../src/qqProtocol/direct-lib/qsign/recovery'
import { normalizeQSignConfig } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { DEFAULT_PROFILE_DOCUMENT } from '../../../src/qqProtocol/direct-lib/qsign/profile-document'
import { inspectProfileSwitch } from '../../../src/qqProtocol/direct-lib/qsign/profile-migration'
import { acquireDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'

const roots: string[] = []
const origin = 'http://fixture.invalid:18080'
const device = '51'.repeat(16)
const key = createHash('sha256').update(origin + '\0' + device).digest('hex')
const profileB = { ...DEFAULT_PROFILE_DOCUMENT, id: 'offline-test-profile',
  qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, version: '3.2.40', build: 60000, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' } }

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'b56-complete-recovery-')); roots.push(root)
  const installationFile = path.join(root, 'instance.json')
  const installation = randomUUID()
  writeFileSync(installationFile, JSON.stringify({ schemaVersion: 1, id: installation }))
  const configA = normalizeQSignConfig({ baseUrl: origin, autoRecover: true, profile: DEFAULT_PROFILE_DOCUMENT })
  const configB = normalizeQSignConfig({ baseUrl: origin, autoRecover: true, profile: profileB })
  const binding = (config: typeof configA) => ({
    profileFingerprint: config.profile.profileFingerprint, runtime: config.runtime, adapter: 'qsign-linux' as const, adapterVersion: 1 as const,
  })
  const fetcher = vi.fn(async (url: string | URL | Request) => {
    const endpoint = new URL(String(url)).pathname
    if (endpoint === '/healthz') return Response.json({ ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true })
    if (endpoint === '/channel/close') return Response.json({ ok: true })
    throw Error('Unexpected fixture endpoint')
  })
  const manager = (config = configB) => new QSignRecovery(config, { directory: root, installationFile, guard: () => true, fetch: fetcher })
  const file = (suffix: string) => path.join(root, key + suffix)
  const owner = (config = configA) => ({
    schemaVersion: 2, instanceId: installation, activeProfile: binding(config),
    accounts: { [config.profile.profileFingerprint]: { runtime: config.runtime, resumeAllowed: true } },
  })
  const tx = (config = configA, stage = 'prepared') => ({
    schemaVersion: 2, id: randomUUID(), attempt: 1, stage, startedAt: 1, updatedAt: 2,
    profileFingerprint: config.profile.profileFingerprint, runtime: config.runtime,
  })
  return { root, installation, configA, configB, binding, fetcher, manager, file, owner, tx }
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('b56-complete-recovery-')) throw Error('Unsafe cleanup')
    rmSync(root, { recursive: true, force: true })
  }
})

it('STATE-1 a pending transaction of another profile must be rejected even if the managed active profile matches', async () => {
  const f = fixture()
  const managed = f.owner(f.configB)
  const tx = f.tx(f.configA)
  const inspection = inspectProfileSwitch({
    managed, transaction: tx as any, lockPresent: false, recoveryPresent: true, target: f.binding(f.configB),
  })
  writeFileSync(f.file('.managed.json'), JSON.stringify(managed))
  writeFileSync(f.file('.transaction.json'), JSON.stringify(tx))
  writeFileSync(f.file('.recovery.json'), JSON.stringify({ schemaVersion: 1, reason: 'active-session' }))
  const manager = f.manager()
  manager.select(device)
  let rejected = false
  try { await manager.prepare() } catch { rejected = true }
  const closeCalls = f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/channel/close')).length
  expect({ allowed: inspection.allowed, rejected, closeCalls }).toEqual({ allowed: false, rejected: true, closeCalls: 0 })
})

it('STATE-2 adoption must not erase the profile mismatch before old unfinished state is settled', async () => {
  const f = fixture()
  const owner = f.owner()
  owner.instanceId = randomUUID()
  writeFileSync(f.file('.managed.json'), JSON.stringify(owner))
  writeFileSync(f.file('.transaction.json'), JSON.stringify(f.tx()))
  writeFileSync(f.file('.recovery.json'), JSON.stringify({ schemaVersion: 1, reason: 'active-session' }))
  const before = readFileSync(f.file('.managed.json'), 'utf8')
  const manager = f.manager()
  manager.select(device)
  expect(manager.status().profileMismatch).toBeDefined()
  let rejected = false
  try { manager.adopt(); await manager.prepare() } catch { rejected = true }
  const closeCalls = f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/channel/close')).length
  expect({ rejected, preserved: readFileSync(f.file('.managed.json'), 'utf8') === before, closeCalls }).toEqual({ rejected: true, preserved: true, closeCalls: 0 })
})

it('STATE-3 switching profile must not display the old profile recovered transaction as the new profile recovery result', async () => {
  const f = fixture()
  writeFileSync(f.file('.managed.json'), JSON.stringify(f.owner()))
  writeFileSync(f.file('.transaction.json'), JSON.stringify(f.tx(f.configA, 'recovered')))
  const manager = f.manager()
  manager.select(device)
  await manager.prepare()
  expect(manager.status().activeProfile?.profileFingerprint).toBe(f.configB.profile.profileFingerprint)
  expect(manager.status().stage).toBe('ready')
  expect(manager.status().attempt).toBe(0)
})

it('STATE-4 a clean profile switch with auto recovery disabled still maintains the physical version binding', async () => {
  const f = fixture()
  writeFileSync(f.file('.managed.json'), JSON.stringify(f.owner()))
  const disabled = normalizeQSignConfig({ ...f.configB, autoRecover: false })
  const manager = f.manager(disabled)
  manager.select(device)
  await manager.prepare()
  const lease = acquireDeviceSession(f.root, origin, device)
  await lease.release(false)
  const restarted = f.manager(f.configB)
  restarted.select(device)
  expect(restarted.status().profileMismatch).toBeUndefined()
})
