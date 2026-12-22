import { afterEach, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { QSignRecovery } from '../../src/qqProtocol/direct-lib/qsign/recovery'
import { normalizeQSignConfig } from '../../src/qqProtocol/direct-lib/qsign/config'
import { DEFAULT_PROFILE_DOCUMENT } from '../../src/qqProtocol/direct-lib/qsign/profile-document'
import { acquireDeviceSession } from '../../src/qqProtocol/direct-lib/qsign/session-manager'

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

type Fixture = ReturnType<typeof fixture>
const put = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value))
const raw = (file: string) => existsSync(file) ? readFileSync(file, 'utf8') : undefined
const ownerFile = (f: Fixture) => f.file('.managed.json')
const txFile = (f: Fixture) => f.file('.transaction.json')
const legacy = (f: Fixture, other = true) => ({ schemaVersion: 1, instanceId: other ? randomUUID() : f.instanceId, resumeAllowed: false })
const disabled = (config: Fixture['a']) => normalizeQSignConfig({ ...config, autoRecover: false })
const rejected = async (fn: () => void | Promise<void>) => {
  try { await fn(); return false } catch { return true }
}
async function requireNoTakeover(f: Fixture, config: Fixture['a'], adopt = true) {
  const old = raw(ownerFile(f)), tx = raw(txFile(f))
  const m = f.manager(config)
  const stopped = await rejected(async () => { m.select(device); if (adopt) m.adopt(); await m.prepare() })
  expect({ stopped, ownerIntact: raw(ownerFile(f)) === old, txIntact: raw(txFile(f)) === tx,
    markerIntact: existsSync(f.file('.recovery.json')), closes: f.closeCalls() })
    .toEqual({ stopped: true, ownerIntact: true, txIntact: true, markerIntact: true, closes: 0 })
}

it('V2-REC-01 an old schema 1 owner plus marker cannot be adopted as custom B just because the transaction is absent', async () => {
  const f = fixture()
  put(ownerFile(f), legacy(f)); f.marker()
  await requireNoTakeover(f, f.b)
})

it('V2-REC-02 a historical recovered B transaction cannot authorize taking over an active A marker as B', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), instanceId: randomUUID() }); f.marker()
  put(txFile(f), { ...f.tx(f.b), stage: 'recovered' })
  await requireNoTakeover(f, f.b)
})

it('V2-REC-03 historical recovered B must not block legitimate adoption for the actual A owner and marker', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), instanceId: randomUUID() }); f.marker()
  put(txFile(f), { ...f.tx(f.b), stage: 'recovered' })
  const m = f.manager(f.a)
  m.select(device)
  expect(() => m.adopt()).not.toThrow()
  expect(m.status().managed).toBe(true)
})

it('V2-REC-04 matching pending B transaction cannot override the conflicting live A registration and marker', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), instanceId: randomUUID() }); f.marker()
  put(txFile(f), f.tx(f.b))
  await requireNoTakeover(f, f.b)
})

it('V2-REC-05 same profile adoption preserves a legacy explicit logout', () => {
  const f = fixture()
  put(ownerFile(f), legacy(f))
  const m = f.manager(f.a)
  m.select(device); m.adopt()
  expect(m.canResumeAccount()).toBe(false)
})

it('V2-REC-06 active profile with matching fingerprint and incompatible runtime cannot authorize an automatic close', async () => {
  const f = fixture()
  const owner = f.owner(f.b)
  owner.activeProfile.runtime = f.a.runtime
  put(ownerFile(f), owner); f.marker()
  await requireNoTakeover(f, f.b, false)
})

it('V2-REC-07 account with a contradictory runtime must not become the automatic login choice', async () => {
  const f = fixture()
  const accounts = { [f.b.profile.profileFingerprint]: { runtime: f.a.runtime, lastUin: '10001', resumeAllowed: true } }
  put(ownerFile(f), { ...f.owner(f.b), accounts })
  const m = f.manager(f.b)
  if (await rejected(() => m.select(device))) return
  expect(m.selectedAccount()).toBeUndefined()
})

it('V2-REC-08 recovered transaction with current fingerprint but incompatible runtime cannot be reported as current success', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.b))
  put(txFile(f), { ...f.tx(f.b), stage: 'recovered', runtime: f.a.runtime })
  const m = f.manager(f.b)
  if (await rejected(async () => { m.select(device); await m.prepare() })) return
  expect(m.status().stage).not.toBe('recovered')
})

it('V2-REC-09 an orphaned pending transaction cannot be auto-adopted as a fresh device', async () => {
  const f = fixture()
  put(txFile(f), f.tx(f.a))
  const previous = raw(txFile(f))
  const m = f.manager(f.a)
  await rejected(async () => { m.select(device); m.registerFresh(); await m.prepare() })
  expect({ created: existsSync(ownerFile(f)), preserved: previous === raw(txFile(f)), closes: f.closeCalls() })
    .toEqual({ created: false, preserved: true, closes: 0 })
})

it('V2-REC-10 foreign-owner pending A cannot silently allow ordinary B login with no physical marker', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), instanceId: randomUUID() }); put(txFile(f), f.tx(f.a))
  const m = f.manager(f.b)
  const stopped = await rejected(async () => { m.select(device); m.registerFresh(); await m.prepare() })
  expect({ stopped, closes: f.closeCalls() }).toEqual({ stopped: true, closes: 0 })
})

it('V2-REC-11 disabled automatic recovery still allows a clean same-default legacy upgrade', async () => {
  const f = fixture()
  put(ownerFile(f), legacy(f, false))
  const m = f.manager(disabled(f.a))
  m.select(device)
  await expect(m.prepare()).resolves.toBeUndefined()
  expect(f.fetcher).not.toHaveBeenCalled()
  const reenabled = f.manager(f.a)
  reenabled.select(device)
  expect(reenabled.canResumeAccount()).toBe(false)
})

it('V2-REC-12 explicit logout while auto-recovery is off must survive re-enabling it', async () => {
  const f = fixture()
  const original = f.manager(f.a)
  original.select(device); original.registerFresh(); original.rememberAccount('10001')
  const off = f.manager(disabled(f.a))
  off.select(device); await off.prepare()
  off.rememberAccount() // same method invoked by DirectQQProtocol.logout()
  const on = f.manager(f.a)
  on.select(device)
  expect({ canResume: on.canResumeAccount(), remembered: !!on.selectedAccount() }).toEqual({ canResume: false, remembered: false })
})

it('V2-REC-13 a rejected disabled migration followed by the real failed callback must not change the transaction', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.a))
  put(txFile(f), { ...f.tx(f.a), stage: 'closing' })
  const before = raw(txFile(f))
  writeFileSync(path.join(f.root, '.profile-migration.json'), '{')
  const m = f.manager(disabled(f.a))
  let stopped = false
  try { m.select(device); await m.prepare() } catch (e) {
    stopped = true
    m.failed((e as { code?: string }).code)
  }
  expect({ stopped, preserved: raw(txFile(f)) === before }).toEqual({ stopped: true, preserved: true })
})

it('V2-REC-14 a foreign-owner journal cannot be invalidated by adoption before reconciliation', async () => {
  const f = fixture()
  const ownerText = JSON.stringify({ ...f.owner(f.a), instanceId: randomUUID() }) + '\n'
  writeFileSync(ownerFile(f), ownerText)
  const entry = { sourceDigest: '0'.repeat(64), targetDigest: createHash('sha256').update(ownerText).digest('hex'), content: ownerText, backup: 'fixture-backup' }
  const file = path.join(f.root, '.profile-migration.json')
  put(file, { schemaVersion: 1, id: randomUUID(), target: f.binding(f.a), files: { managed: entry } })
  const m = f.manager(f.a)
  const stopped = await rejected(() => { m.select(device); m.adopt() })
  if (stopped) { expect(raw(ownerFile(f)) === ownerText).toBe(true); return }
  const fresh = f.manager(f.a)
  expect(() => fresh.select(device)).not.toThrow()
  expect(fresh.status().managed).toBe(true)
})

it('V2-REC-15 a conflicting destination snapshot must not commit a partial version switch', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.a))
  put(txFile(f), { ...f.tx(f.a), stage: 'recovered' })
  const before = [raw(ownerFile(f)), raw(txFile(f))]
  mkdirSync(path.join(f.root, 'profiles'))
  put(path.join(f.root, 'profiles', f.b.profile.profileFingerprint + '.json'), DEFAULT_PROFILE_DOCUMENT)
  const m = f.manager(f.b)
  const stopped = await rejected(async () => { m.select(device); await m.prepare() })
  expect({ stopped, ownerKept: raw(ownerFile(f)) === before[0], historyKept: raw(txFile(f)) === before[1],
    calls: f.fetcher.mock.calls.length }).toEqual({ stopped: true, ownerKept: true, historyKept: true, calls: 0 })
})

it('V2-REC-16 a conflicting snapshot must be checked before a dirty recovery sends close or removes a marker', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.b)); f.marker()
  mkdirSync(path.join(f.root, 'profiles'))
  put(path.join(f.root, 'profiles', f.b.profile.profileFingerprint + '.json'), DEFAULT_PROFILE_DOCUMENT)
  const m = f.manager(f.b)
  const stopped = await rejected(async () => { m.select(device); await m.prepare() })
  expect({ stopped, markerKept: existsSync(f.file('.recovery.json')), closes: f.closeCalls() })
    .toEqual({ stopped: true, markerKept: true, closes: 0 })
})

it('V2-REC-17 failed initialization of a foreign-owner transaction cannot rewrite it even on the third attempt', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), instanceId: randomUUID() })
  put(txFile(f), { ...f.tx(f.a), stage: 'prepared', attempt: 3 })
  const before = raw(txFile(f))
  const m = f.manager(f.b)
  try { m.select(device); await m.prepare(); m.failed('HTTP_UNAVAILABLE') }
  catch (e) { m.failed((e as {code?:string}).code) }
  expect(raw(txFile(f)) === before).toBe(true)
})

it('V2-REC-18 an active marker must not silently survive a rejected switch as an eligible retry', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.a)); f.marker()
  const before = raw(ownerFile(f))
  const m = f.manager(f.b)
  m.select(device)
  await expect(m.prepare()).rejects.toMatchObject({ code: 'REMOTE_STATE_UNCERTAIN' })
  expect(() => m.retry()).toThrow()
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(raw(ownerFile(f))).toBe(before)
})

it('V2-REC-19 same-owner A and terminal history B can recover A exactly once with intact logout protection', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), accounts: { [f.a.profile.profileFingerprint]: {runtime: f.a.runtime, resumeAllowed: false} } })
  put(txFile(f), { ...f.tx(f.b), stage: 'recovered' }); f.marker()
  const m = f.manager(f.a)
  m.select(device); await m.prepare()
  expect(m.status().stage).toBe('initializing')
  expect(m.canResumeAccount()).toBe(false)
  expect(f.closeCalls()).toBe(1)
})

it('V2-REC-20 rejected journal content must not replace its still intact source before digest verification', () => {
  const f = fixture()
  const source = JSON.stringify(legacy(f, false))
  writeFileSync(ownerFile(f), source)
  const target = f.binding(f.a)
  const hash = (s: string) => createHash('sha256').update(s).digest('hex')
  const good = JSON.stringify({schemaVersion:2,instanceId:f.instanceId,activeProfile:target,accounts:{}})
  const id = randomUUID(), dir = path.join(f.root, 'archive', 'profile-migration', id)
  mkdirSync(dir, {recursive:true})
  const backup = path.join(dir, path.basename(ownerFile(f)) + '.pre-b56.backup.json')
  writeFileSync(backup, source)
  const entry = { sourceDigest: hash(source), targetDigest: hash(good), content: good.slice(0, -1), backup }
  put(path.join(f.root, '.profile-migration.json'), {schemaVersion:1,id,target,files:{managed:entry}})
  const m = f.manager(f.a)
  expect(() => m.select(device)).toThrow()
  expect(raw(ownerFile(f)) === source).toBe(true)
})

it('V2-REC-21 failed for a non-owned same-version transaction cannot write it on the last attempt', async () => {
  const f = fixture()
  put(ownerFile(f), { ...f.owner(f.a), instanceId: randomUUID() })
  put(txFile(f), { ...f.tx(f.a), stage: 'prepared', attempt: 3 })
  const before = raw(txFile(f))
  const m = f.manager(f.a)
  try { m.select(device); await m.prepare(); m.failed('HTTP_UNAVAILABLE') }
  catch (e) { m.failed((e as {code?:string}).code) }
  expect(raw(txFile(f)) === before).toBe(true)
})

it('V2-REC-22 a failed read-only health check while resuming a confirmed close must not cause another close', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.a)); f.marker()
  const markerText = raw(f.file('.recovery.json'))!
  const first = f.manager(f.a)
  first.select(device); await first.prepare()
  expect(f.closeCalls()).toBe(1)
  const saved = JSON.parse(raw(txFile(f))!)
  put(txFile(f), { ...saved, stage: 'closed' })
  writeFileSync(f.file('.recovery.json'), markerText)
  const next = f.manager(f.a)
  next.select(device)
  f.fetcher.mockImplementationOnce(async () => new Response('', {status:503}))
  await rejected(() => next.prepare())
  const afterHealth = JSON.parse(raw(txFile(f))!).stage
  const retry = f.manager(f.a)
  retry.select(device)
  await retry.prepare()
  expect({ afterHealth, closes: f.closeCalls(), resumed: retry.status().stage })
    .toEqual({ afterHealth:'closed', closes:1, resumed:'initializing' })
})

it('V2-REC-23 a confirmed third close can finish local cleanup without dispatching a fourth close', async () => {
  const f = fixture()
  put(ownerFile(f), f.owner(f.a))
  put(txFile(f), { ...f.tx(f.a), stage: 'closed', attempt: 3 })
  const m = f.manager(f.a)
  m.select(device)
  await expect(m.prepare()).resolves.toBeUndefined()
  expect(m.status().stage).toBe('initializing')
  expect(f.closeCalls()).toBe(0)
})

it('V2-REC-24 a disabled fresh device keeps its applied profile snapshot under the instance lock', async () => {
  const f = fixture()
  const m = f.manager(disabled(f.b))
  m.select(device); m.registerFresh()
  await m.prepare()
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(existsSync(path.join(f.root, 'profiles', f.b.profile.profileFingerprint + '.json'))).toBe(true)
})

it('V2-REC-25 a failed second-device select cannot carry prior management rights to an unreadable owner file', async () => {
  const f = fixture()
  const m = f.manager(f.a)
  m.select(device); m.registerFresh(); m.rememberAccount('10001')
  const otherDevice = '62'.repeat(16)
  const key = createHash('sha256').update(origin + '\0' + otherDevice).digest('hex')
  const file = path.join(f.root, key + '.managed.json')
  writeFileSync(file, '{')
  expect(() => m.select(otherDevice)).toThrow()
  let stopped = false
  try { await m.prepare() } catch { stopped = true }
  expect({ allowed: m.canResumeAccount(), managed: m.status().managed, proceededAsOwner: !stopped && m.status().managed })
    .toEqual({ allowed:false, managed:false, proceededAsOwner:false })
})
