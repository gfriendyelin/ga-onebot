import { afterEach, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { QSignRecovery } from '../../../src/qqProtocol/direct-lib/qsign/recovery'
import { normalizeQSignConfig } from '../../../src/qqProtocol/direct-lib/qsign/config'
import { DEFAULT_PROFILE_DOCUMENT } from '../../../src/qqProtocol/direct-lib/qsign/profile-document'
import { createSignProfileRoutes } from '../../../src/loginInfoRoutes'
import { NTProtocolSchema } from '../../../src/settings'
import { mountSigningSelection, normalizeSigningSelection, setSavedSigningSelection } from '../../../src/qqProtocol/direct-lib/signing/selection'

vi.mock('../../../src/native', () => ({ getNativeQQUnsupportedReason: () => undefined }))
const roots: string[] = []
const origin = 'http://fixture.invalid:18080'
const device = '51'.repeat(16)
const key = createHash('sha256').update(origin + '\0' + device).digest('hex')
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const registryKey = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'b56-review-regression-'))
  roots.push(root)
  const installation = randomUUID()
  const installationFile = path.join(root, 'instance.json')
  writeFileSync(installationFile, JSON.stringify({ schemaVersion: 1, id: installation }))
  const config = normalizeQSignConfig({ baseUrl: origin, autoRecover: true, profile: DEFAULT_PROFILE_DOCUMENT })
  const fetcher = vi.fn(async () => { throw Error('No network permitted in review regression') })
  const file = (suffix: string) => path.join(root, key + suffix)
  const binding = {
    profileFingerprint: config.profile.profileFingerprint, runtime: config.runtime,
    adapter: 'qsign-linux', adapterVersion: 1,
  }
  const manager = (selectedConfig = config, guard = true) =>
    new QSignRecovery(selectedConfig, { directory: root, installationFile, guard: () => guard, fetch: fetcher })
  const owner = () => ({ schemaVersion: 2, instanceId: installation, activeProfile: binding, accounts: {} })
  const tx = () => ({
    schemaVersion: 2, id: randomUUID(), attempt: 1, stage: 'closing',
    startedAt: 1, updatedAt: 2, profileFingerprint: binding.profileFingerprint, runtime: binding.runtime,
  })
  return { root, installation, config, file, binding, manager, owner, tx, fetcher }
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, registryKey)
  setSavedSigningSelection({ sign: { provider: 'native' } })
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('b56-review-regression-')) throw Error('Invalid cleanup target')
    rmSync(root, { recursive: true, force: true })
  }
})

it('REVIEW-1 identical protocol under another id remains usable after its first snapshot', async () => {
  const f = fixture()
  const first = f.manager()
  first.select(device)
  first.registerFresh()
  await first.prepare()
  const alias = normalizeQSignConfig({
    baseUrl: origin, autoRecover: true,
    profile: { ...DEFAULT_PROFILE_DOCUMENT, id: 'same-55173' },
  })
  expect(alias.profile.profileFingerprint).toBe(f.config.profile.profileFingerprint)
  const second = f.manager(alias)
  second.select(device)
  await expect(second.prepare()).resolves.toBeUndefined()
})

it('REVIEW-2 absence of an instance guard never writes a closing transaction', () => {
  const f = fixture()
  writeFileSync(f.file('.managed.json'), JSON.stringify(f.owner()))
  const before = JSON.stringify(f.tx())
  writeFileSync(f.file('.transaction.json'), before)
  const manager = f.manager(f.config, false)
  manager.select(device)
  expect(manager.status().stage).toBe('disabled')
  expect(readFileSync(f.file('.transaction.json'), 'utf8')).toBe(before)
})

it('REVIEW-3 foreign-owner legacy metadata is not migrated before explicit adoption', () => {
  const f = fixture()
  const before = JSON.stringify({ schemaVersion: 1, instanceId: randomUUID(), resumeAllowed: false })
  writeFileSync(f.file('.managed.json'), before)
  f.manager().select(device)
  expect(readFileSync(f.file('.managed.json'), 'utf8')).toBe(before)
})

it('REVIEW-4 a crash after both migration commits must finish journal before changing closing stage', async () => {
  const f = fixture()
  const ownerText = JSON.stringify(f.owner()) + '\n'
  const txText = JSON.stringify(f.tx()) + '\n'
  writeFileSync(f.file('.managed.json'), ownerText)
  writeFileSync(f.file('.transaction.json'), txText)
  const entry = (content: string) => ({
    sourceDigest: '0'.repeat(64), targetDigest: hash(content), content, backup: 'fixture-backup-not-needed',
  })
  writeFileSync(path.join(f.root, '.profile-migration.json'), JSON.stringify({
    schemaVersion: 1, id: randomUUID(), target: f.binding,
    files: { managed: entry(ownerText), transaction: entry(txText) },
  }))
  const manager = f.manager()
  manager.select(device)
  expect(manager.status().stage).toBe('uncertain')
  await expect(manager.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('REVIEW-5 the normal saved selection is displayed as a valid profile', async () => {
  const f = fixture()
  vi.stubEnv('LLBOT_DATA_DIR', f.root)
  const config = { sign: { provider: 'qsign', qsign: { baseUrl: origin, profile: DEFAULT_PROFILE_DOCUMENT } } }
  mountSigningSelection(normalizeSigningSelection(config))
  setSavedSigningSelection(config)
  const result = await (await new Hono().route('/', createSignProfileRoutes()).request('/sign/profile')).json()
  vi.unstubAllEnvs()
  expect(result.data.savedError).toBeUndefined()
  expect(result.data.saved?.profileFingerprint).toBe(f.binding.profileFingerprint)
})

it('REVIEW-6 exceeding profile account limit refuses commit without corrupting valid owner metadata', async () => {
  const f = fixture()
  const owner = f.owner() as any
  for (let index = 1; index <= 16; index++) {
    owner.accounts[index.toString(16).padStart(64, '0')] = { runtime: f.config.runtime, resumeAllowed: false }
  }
  owner.activeProfile.profileFingerprint = Object.keys(owner.accounts)[0]
  const before = JSON.stringify(owner)
  writeFileSync(f.file('.managed.json'), before)
  const manager = f.manager()
  manager.select(device)
  let rejected = false
  try { await manager.prepare() } catch { rejected = true }
  const after = readFileSync(f.file('.managed.json'), 'utf8')
  let restartError = ''
  try { f.manager().select(device) } catch (error) { restartError = String(error) }
  expect({ rejected, unchanged: after === before, restartError }).toEqual({ rejected: true, unchanged: true, restartError: '' })
})

it('REVIEW-7 the actual exported save schema rejects a QUA that strict runtime validation rejects', () => {
  const config = {
    mode: 'direct', protocol: 'linux',
    sign: { provider: 'qsign', qsign: {
      baseUrl: origin,
      runtime: 'linux-3.2.36-55173',
      profile: { ...DEFAULT_PROFILE_DOCUMENT, id: 'bad-config', qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, qua: 'WRONG_QUA' } },
    } },
  }
  expect(() => normalizeSigningSelection(config)).toThrow()
  const result = NTProtocolSchema['~standard'].validate(config) as any
  expect(result.issues ?? []).not.toHaveLength(0)
})
