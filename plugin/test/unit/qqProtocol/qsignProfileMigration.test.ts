import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { QSignRecovery } from '../../../src/qqProtocol/direct-lib/qsign/recovery'
import { normalizeQSignConfig } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { DEFAULT_PROFILE_FINGERPRINT } from '../../../src/qqProtocol/direct-lib/qsign/profile-identity'
import { DEFAULT_PROFILE_DOCUMENT } from '../../../src/qqProtocol/direct-lib/qsign/profile-document'
import { acquireDeviceSession } from '../../../src/qqProtocol/direct-lib/qsign/session-manager'

const roots: string[] = []
const device = '51'.repeat(16)
const baseUrl = 'http://fixture.invalid:18080'
const key = createHash('sha256').update(baseUrl + '\0' + device).digest('hex')
const custom = {
  schemaVersion: 1,
  id: 'linux-3.2.40-60000',
  adapter: 'qsign-linux',
  adapterVersion: 1,
  qq: { version: '3.2.40', build: 60000, appId: 1600001615, subAppId: 537404842, appClientVersion: 13172, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
}
const health = { ok: true, engine: 'qsec-wrapper-node-linux', channel_supported: true }

function fixture(profile: unknown = undefined) {
  const root = mkdtempSync(path.join(tmpdir(), 'qsign-profile-migrate-')); roots.push(root)
  const installationFile = path.join(root, 'instance.json')
  const installation = randomUUID()
  writeFileSync(installationFile, JSON.stringify({ schemaVersion: 1, id: installation }))
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const endpoint = new URL(String(url)).pathname
    return Response.json(endpoint === '/healthz' ? health : { ok: true })
  })
  const config = normalizeQSignConfig({ baseUrl, autoRecover: true, ...(profile === undefined ? { runtime: 'linux-3.2.36-55173' } : { profile }) })
  const manager = (guard = true) => new QSignRecovery(config, { directory: root, installationFile, guard: () => guard, fetch: fetcher })
  const record = (suffix: string) => path.join(root, key + suffix)
  const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
  const legacyManaged = (extra: object = {}) => writeFileSync(record('.managed.json'), JSON.stringify({
    schemaVersion: 1, instanceId: installation, ...extra,
  }))
  const legacyTransaction = (stage: string) => writeFileSync(record('.transaction.json'), JSON.stringify({
    schemaVersion: 1, id: randomUUID(), attempt: 2, stage, startedAt: 1, updatedAt: 2,
  }))
  const dirty = async () => { const lease = acquireDeviceSession(root, baseUrl, device); await lease.release(false) }
  return { root, installation, installationFile, config, manager, record, read, legacyManaged, legacyTransaction, dirty, fetcher }
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('qsign-profile-migrate-')) throw new Error('Invalid cleanup root')
    rmSync(root, { recursive: true, force: true })
  }
})

describe('B5.5 profile metadata migration', () => {
  it('migrates ownership, explicit logout and transaction binding atomically', async () => {
    const f = fixture()
    f.legacyManaged({ resumeAllowed: false, lastUin: '10001' })
    f.legacyTransaction('awaiting-login')
    await f.dirty()
    const manager = f.manager()
    manager.select(device)
    const managed = f.read(f.record('.managed.json'))
    expect(managed.schemaVersion).toBe(2)
    expect(managed.activeProfile).toMatchObject({ profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 })
    expect(managed.accounts[DEFAULT_PROFILE_FINGERPRINT]).toEqual({ runtime: 'linux-3.2.36-55173', resumeAllowed: false, lastUin: '10001' })
    expect(manager.canResumeAccount()).toBe(false)
    expect(manager.selectedAccount()).toBeUndefined()
    const transaction = f.read(f.record('.transaction.json'))
    expect(transaction).toMatchObject({ schemaVersion: 2, attempt: 2, stage: 'awaiting-login', profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: 'linux-3.2.36-55173' })
    expect(existsSync(path.join(f.root, '.profile-migration.json'))).toBe(false)
    const archived = readdirSync(path.join(f.root, 'archive', 'profile-migration'), { recursive: true }).map(String)
    expect(archived.some(name => name.endsWith('managed.json.pre-b56.backup.json'))).toBe(true)
    expect(archived.some(name => name.endsWith('transaction.json.pre-b56.backup.json'))).toBe(true)
  })

  it('keeps a migrated closing transaction uncertain and never replays close', async () => {
    const f = fixture()
    f.legacyManaged()
    f.legacyTransaction('closing')
    const manager = f.manager()
    manager.select(device)
    expect(manager.status().stage).toBe('uncertain')
    await expect(manager.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    expect(f.fetcher).not.toHaveBeenCalled()
  })

  it('pauses on unknown file changes during migration and preserves the originals', () => {
    const f = fixture()
    f.legacyManaged()
    const source = readFileSync(f.record('.managed.json'), 'utf8')
    writeFileSync(path.join(f.root, '.profile-migration.json'), JSON.stringify({
      schemaVersion: 1, id: randomUUID(),
      target: { profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 },
      files: { managed: { sourceDigest: '0'.repeat(64), targetDigest: '1'.repeat(64), content: '{}', backup: 'archive/backup.json' } },
    }))
    expect(() => f.manager().select(device)).toThrow(expect.objectContaining({ code: 'LOCAL_STATE_ERROR' }))
    expect(readFileSync(f.record('.managed.json'), 'utf8')).toBe(source)
  })

  it('resumes a clean migration and commits the target binding before recovery', async () => {
    const f = fixture()
    f.legacyManaged({ lastUin: '10001' })
    const manager = f.manager()
    manager.select(device)
    expect(manager.status()).toMatchObject({ stage: 'ready', managed: true })
    expect(manager.canResumeAccount()).toBe(true)
    expect(manager.selectedAccount()).toBe('10001')
    await manager.prepare()
    expect(f.fetcher).not.toHaveBeenCalled()
    expect(f.read(f.record('.managed.json')).activeProfile.profileFingerprint).toBe(DEFAULT_PROFILE_FINGERPRINT)
  })

  it('refuses a clean switch while the old profile still owns unfinished state', async () => {
    const f = fixture(custom)
    f.legacyManaged({ lastUin: '10001' })
    f.legacyTransaction('prepared')
    await f.dirty()
    const manager = f.manager()
    manager.select(device)
    expect(manager.status()).toMatchObject({ stage: 'paused', lastError: 'PROFILE_MISMATCH' })
    expect(manager.status().profileMismatch).toMatchObject({ oldRuntime: 'linux-3.2.36-55173', newRuntime: 'linux-3.2.40-60000', stage: 'prepared' })
    await expect(manager.prepare()).rejects.toThrow(/旧版本/)
    expect(f.fetcher).not.toHaveBeenCalled()
    // The blocked switch keeps the old records and account memory untouched.
    expect(f.read(f.record('.managed.json')).activeProfile.profileFingerprint).toBe(DEFAULT_PROFILE_FINGERPRINT)
    expect(existsSync(f.record('.recovery.json'))).toBe(true)
  })

  it('commits the new binding after the old markers are gone and keeps accounts per profile', async () => {
    const f = fixture(custom)
    f.legacyManaged({ lastUin: '10001' })
    const first = f.manager()
    first.select(device)
    await first.prepare()
    // Clear the old markers like a completed shutdown, then switch to the custom profile.
    for (const suffix of ['.lock', '.recovery.json']) { try { unlinkSync(f.record(suffix)) } catch {} }
    const manager = f.manager()
    manager.select(device)
    expect(manager.status()).toMatchObject({ stage: 'ready', managed: true })
    expect(manager.status().profileMismatch).toBeUndefined()
    await manager.prepare()
    const managed = f.read(f.record('.managed.json'))
    expect(managed.activeProfile.runtime).toBe('linux-3.2.40-60000')
    expect(managed.activeProfile.profileFingerprint).not.toBe(DEFAULT_PROFILE_FINGERPRINT)
    expect(managed.accounts[DEFAULT_PROFILE_FINGERPRINT].lastUin).toBe('10001')
    expect(managed.accounts[managed.activeProfile.profileFingerprint]).toMatchObject({ runtime: 'linux-3.2.40-60000', resumeAllowed: true })
    // The custom profile has no remembered account of its own.
    manager.rememberAccount('10002')
    expect(manager.selectedAccount()).toBe('10002')
  })

  it('keeps the physical device key independent from the profile', async () => {
    const f = fixture()
    const a = acquireDeviceSession(f.root, baseUrl, device)
    expect(existsSync(f.record('.lock'))).toBe(true)
    await a.release(true)
    expect(f.record('.lock')).toBe(path.join(f.root, key + '.lock'))
  })

  it('never writes a closing transaction into uncertain without a valid instance guard', () => {
    const f = fixture()
    const binding = { profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 }
    writeFileSync(f.record('.managed.json'), JSON.stringify({ schemaVersion: 2, instanceId: f.installation, activeProfile: binding, accounts: {} }))
    const before = JSON.stringify({
      schemaVersion: 2, id: randomUUID(), attempt: 1, stage: 'closing', startedAt: 1, updatedAt: 2,
      profileFingerprint: binding.profileFingerprint, runtime: binding.runtime,
    })
    writeFileSync(f.record('.transaction.json'), before)
    const manager = f.manager(false)
    manager.select(device)
    expect(manager.status().stage).toBe('disabled')
    expect(readFileSync(f.record('.transaction.json'), 'utf8')).toBe(before)
  })

  it('does not migrate legacy metadata owned by another installation before explicit adoption', () => {
    const f = fixture()
    const before = JSON.stringify({ schemaVersion: 1, instanceId: randomUUID(), resumeAllowed: false })
    writeFileSync(f.record('.managed.json'), before)
    const manager = f.manager()
    manager.select(device)
    expect(manager.status().managed).toBe(false)
    expect(readFileSync(f.record('.managed.json'), 'utf8')).toBe(before)
    expect(existsSync(path.join(f.root, '.profile-migration.json'))).toBe(false)
  })

  it('finishes a migration journal before converting a migrated closing transaction to uncertain', async () => {
    const f = fixture()
    const binding = { profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 }
    const ownerText = JSON.stringify({ schemaVersion: 2, instanceId: f.installation, activeProfile: binding, accounts: {} }) + '\n'
    const txText = JSON.stringify({
      schemaVersion: 2, id: randomUUID(), attempt: 1, stage: 'closing', startedAt: 1, updatedAt: 2,
      profileFingerprint: binding.profileFingerprint, runtime: binding.runtime,
    }) + '\n'
    writeFileSync(f.record('.managed.json'), ownerText)
    writeFileSync(f.record('.transaction.json'), txText)
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    const entry = (content: string) => ({ sourceDigest: '0'.repeat(64), targetDigest: hash(content), content, backup: 'fixture-backup-not-needed' })
    writeFileSync(path.join(f.root, '.profile-migration.json'), JSON.stringify({
      schemaVersion: 1, id: randomUUID(), target: binding, files: { managed: entry(ownerText), transaction: entry(txText) },
    }))
    const manager = f.manager()
    manager.select(device)
    expect(manager.status().stage).toBe('uncertain')
    await expect(manager.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
    expect(f.fetcher).not.toHaveBeenCalled()
    expect(existsSync(path.join(f.root, '.profile-migration.json'))).toBe(false)
  })

  it('reuses the profile snapshot when another id carries identical protocol content', async () => {
    const f = fixture()
    const first = f.manager()
    first.select(device)
    first.registerFresh()
    await first.prepare()
    const alias = normalizeQSignConfig({ baseUrl, autoRecover: true, profile: { ...DEFAULT_PROFILE_DOCUMENT, id: 'same-55173' } })
    expect(alias.profile.profileFingerprint).toBe(f.config.profile.profileFingerprint)
    const second = new QSignRecovery(alias, { directory: f.root, installationFile: f.installationFile, guard: () => true, fetch: f.fetcher })
    second.select(device)
    await expect(second.prepare()).resolves.toBeUndefined()
  })

  it('refuses a 17th profile account entry without corrupting the managed record', async () => {
    const f = fixture()
    const binding = { profileFingerprint: DEFAULT_PROFILE_FINGERPRINT, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 }
    const accounts: Record<string, { runtime: string; resumeAllowed: boolean }> = {}
    for (let index = 1; index <= 16; index++) accounts[index.toString(16).padStart(64, '0')] = { runtime: binding.runtime, resumeAllowed: false }
    const owner = {
      schemaVersion: 2, instanceId: f.installation,
      activeProfile: { ...binding, profileFingerprint: Object.keys(accounts)[0] }, accounts,
    }
    const before = JSON.stringify(owner)
    writeFileSync(f.record('.managed.json'), before)
    const manager = f.manager()
    manager.select(device)
    await expect(manager.prepare()).rejects.toMatchObject({ code: 'LOCAL_STATE_ERROR' })
    expect(readFileSync(f.record('.managed.json'), 'utf8')).toBe(before)
    const next = f.manager()
    next.select(device)
    expect(next.status().managed).toBe(true)
  })
})
