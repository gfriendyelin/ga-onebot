import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { initialize } from '../docker/init.mjs'

const origin = 'http://fixture.invalid:18080'
const profileA = {
  schemaVersion: 1, id: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1,
  qq: { version: '3.2.36', build: 55173, appId: 1600001615, subAppId: 537404842, appClientVersion: 13172, qua: 'V1_LNX_NQ_3.2.36_55173_GW_B' },
}
const profileB = { ...profileA, id: 'offline-test-profile',
  qq: { ...profileA.qq, version: '3.2.40', build: 60000, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' } }
const fingerprintA = '8ca30689359b142e34dafb3cbaa191db0c0bfdef73b497301a296c35cd1ec421'

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'b56-complete-init-'))
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.ok(path.basename(root).startsWith('b56-complete-init-'))
    rmSync(root, { recursive: true, force: true })
  })
  const data = path.join(root, 'data'), image = path.join(root, 'image')
  mkdirSync(data)
  mkdirSync(path.join(image, 'plugin'), { recursive: true })
  writeFileSync(path.join(image, 'revision'), 'review-fixture')
  const env = { QSIGN_BASE_URL: origin }
  await initialize(data, image, env)
  const config = path.join(data, 'instances/default/plugins.json')
  const host = path.join(data, 'plugin-data/@luckylillia-dev+plugin-nt-protocol')
  const state = path.join(host, 'qsign-state')
  mkdirSync(state, { recursive: true })
  const guid = Buffer.alloc(16, 0x51)
  writeFileSync(path.join(host, 'machine_guid.bin'), guid)
  const key = createHash('sha256').update(origin + '\0' + guid.toString('hex')).digest('hex')
  const stateFile = suffix => path.join(state, key + suffix)
  const install = JSON.parse(readFileSync(path.join(data, '.ga-managed-instance.json'), 'utf8')).id
  writeFileSync(stateFile('.managed.json'), JSON.stringify({
    schemaVersion: 2, instanceId: install,
    activeProfile: { profileFingerprint: fingerprintA, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 },
    accounts: {},
  }))
  const customFile = path.join(root, 'custom.json')
  writeFileSync(customFile, JSON.stringify(profileB))
  const settings = () => JSON.parse(readFileSync(config, 'utf8'))
  return { root, data, image, env, config, stateFile, customFile, settings }
}

import { resolveProfileDocument } from '../plugin/src/qqProtocol/direct-lib/qsign/profile-node.js'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const b = resolveProfileDocument(profileB)
const runtimeA = resolveProfileDocument(profileA).runtime
const toB = f => ({ ...f.env, QSIGN_PROFILE_FILE: f.customFile })
const put = (file, object) => writeFileSync(file, JSON.stringify(object))
const get = file => JSON.parse(readFileSync(file, 'utf8'))
const q = settings => settings.entries[0].config.sign.qsign
const firstMark = f => path.join(path.dirname(f.config), '.ga-managed-profile.json')
function stageB(f) {
  const settings = f.settings()
  Object.assign(q(settings), { profile: profileB, runtime: b.runtime })
  return settings
}
function tx(profile, stage = 'prepared') {
  return { schemaVersion: 2, id: randomUUID(), attempt: 1, stage, startedAt: 1, updatedAt: 2,
    profileFingerprint: profile.profileFingerprint, runtime: profile.runtime }
}
function marker(f) { put(f.stateFile('.recovery.json'), { schemaVersion: 1, reason: 'active-session' }) }

test('V2-INIT-01 the latest env and unrelated plugin settings survive retry of an earlier complete stage', async t => {
  const f = await fixture(t)
  const staged = stageB(f)
  put(f.config + '.ga-next', staged)
  const live = f.settings()
  live.entries.push({ id: 'other1', name: 'fixture-other', config: { useMode: 3 } })
  live.trusted.push('fixture-other')
  put(f.config, live)
  await initialize(f.data, f.image, { ...toB(f), QSIGN_AUTO_RECOVER: 'false', QSIGN_API_KEY: 'fixture-current' })
  const after = f.settings()
  assert.deepEqual({ keyCurrent: q(after).apiKey === 'fixture-current', autoRecover: q(after).autoRecover,
    otherKept: after.entries[1]?.config.useMode === 3 && after.trusted.includes('fixture-other') },
    { keyCurrent: true, autoRecover: false, otherKept: true })
})

test('V2-INIT-02 same id and runtime do not identify protocol content in a leftover stage', async t => {
  const f = await fixture(t)
  const staged = stageB(f)
  put(f.config + '.ga-next', staged)
  const updated = { ...profileB, qq: { ...profileB.qq, appClientVersion: profileB.qq.appClientVersion + 1 } }
  put(f.customFile, updated)
  await initialize(f.data, f.image, toB(f))
  const actual = resolveProfileDocument(q(f.settings()).profile)
  const meta = get(firstMark(f))
  assert.deepEqual({ desired: actual.profileFingerprint === resolveProfileDocument(updated).profileFingerprint,
    markerMatches: meta.profileFingerprint === actual.profileFingerprint }, { desired: true, markerMatches: true })
})

test('V2-INIT-03 an incomplete or invalid staged profile cannot be promoted to the live config', async t => {
  const f = await fixture(t)
  const target = stageB(f)
  q(target).profile = { id: profileB.id }
  put(f.config + '.ga-next', target)
  const previous = readFileSync(f.config, 'utf8')
  try { await initialize(f.data, f.image, toB(f)) } catch {
    assert.equal(readFileSync(f.config, 'utf8'), previous)
    return
  }
  assert.deepEqual(q(f.settings()).profile, profileB)
})

test('V2-INIT-04 marker and live settings remain a consistent pair if the main stage cannot be used', async t => {
  const f = await fixture(t)
  await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: profileA.id })
  const previous = readFileSync(f.config, 'utf8')
  mkdirSync(f.config + '.ga-next')
  await assert.rejects(() => initialize(f.data, f.image, toB(f)))
  assert.equal(readFileSync(f.config, 'utf8'), previous)
  assert.equal(get(firstMark(f)).profileFingerprint, fingerprintA)
})

test('V2-INIT-05 a torn first registration cannot be silently accepted on a retry', async t => {
  const f = await fixture(t)
  const data = path.join(f.root, 'fresh-install')
  mkdirSync(data)
  const registration = path.join(data, '.ga-managed-instance.json')
  const config = path.join(data, 'instances/default/plugins.json')
  const fsDefault = (await import('node:fs')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const write = fsDefault.writeFileSync
  fsDefault.writeFileSync = function (file, text, ...args) {
    if (String(file) === registration) {
      write.call(this, file, String(text).slice(0, 11), ...args)
      throw Error('SIMULATED_TORN_WRITE')
    }
    return write.call(this, file, text, ...args)
  }
  syncBuiltinESMExports()
  try {
    let error
    try { await initialize(data, f.image, f.env) } catch (cause) { error = cause }
    if (error) assert.match(error.message, /SIMULATED_TORN_WRITE/)
  } finally { fsDefault.writeFileSync = write; syncBuiltinESMExports() }
  try { await initialize(data, f.image, f.env) } catch {
    assert.equal(existsSync(config), false, 'a blocked first boot must not commit an unusable install')
    return
  }
  assert.ok(existsSync(config))
  let id
  try { id = get(registration).id } catch {}
  assert.match(String(id), /^[0-9a-f-]{36}$/)
})

test('V2-INIT-06 a dirty legacy schema 1 owner can return to the default profile from a saved custom choice', async t => {
  const f = await fixture(t)
  const owner = f.stateFile('.managed.json')
  put(owner, { schemaVersion: 1, instanceId: get(owner).instanceId, resumeAllowed: false })
  put(f.config, stageB(f))
  marker(f)
  await assert.doesNotReject(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: profileA.id }))
  assert.equal(q(f.settings()).profile.id, profileA.id)
  assert.equal(get(owner).resumeAllowed, false)
})

test('V2-INIT-07 a matching fingerprint paired with a wrong active runtime must not authorize a dirty switch', async t => {
  const f = await fixture(t)
  const owner = f.stateFile('.managed.json')
  const state = get(owner)
  state.activeProfile.profileFingerprint = b.profileFingerprint
  state.activeProfile.runtime = runtimeA
  put(owner, state); marker(f)
  const original = readFileSync(f.config, 'utf8')
  let rejected = false
  try { await initialize(f.data, f.image, toB(f)) } catch { rejected = true }
  assert.deepEqual({ rejected, preserved: readFileSync(f.config, 'utf8') === original }, { rejected: true, preserved: true })
})

test('V2-INIT-11 an existing damaged GUID cannot be treated as a new device during a dirty switch', async t => {
  const f = await fixture(t)
  marker(f)
  const guid = path.join(path.dirname(path.dirname(f.stateFile('.managed.json'))), 'machine_guid.bin')
  writeFileSync(guid, Buffer.alloc(9, 0x51))
  const original = readFileSync(f.config, 'utf8')
  let rejected = false
  try { await initialize(f.data, f.image, toB(f)) } catch { rejected = true }
  assert.deepEqual({rejected, preserved:readFileSync(f.config, 'utf8') === original}, {rejected:true,preserved:true})
})

test('V2-INIT-12 a 36-hyphen string is not a valid instance UUID', async t => {
  const f = await fixture(t)
  const owner = f.stateFile('.managed.json')
  put(owner, {...get(owner), instanceId:'-'.repeat(36)})
  const original = readFileSync(f.config, 'utf8')
  let rejected = false
  try { await initialize(f.data, f.image, toB(f)) } catch { rejected = true }
  assert.deepEqual({rejected, preserved:readFileSync(f.config, 'utf8') === original}, {rejected:true,preserved:true})
})

test('V2-INIT-13 control: an exact complete stage resumes without losing settings', async t => {
  const f = await fixture(t)
  const staged = stageB(f)
  put(f.config + '.ga-next', staged)
  await initialize(f.data, f.image, toB(f))
  await initialize(f.data, f.image, toB(f))
  assert.deepEqual(f.settings(), staged)
  assert.equal(get(firstMark(f)).profileFingerprint, b.profileFingerprint)
  assert.ok(!existsSync(f.config + '.ga-next'))
})

test('V2-INIT-14 control: dirty A does not allow an ordinary switch to B', async t => {
  const f = await fixture(t)
  marker(f)
  const original = readFileSync(f.config, 'utf8')
  await assert.rejects(() => initialize(f.data, f.image, toB(f)))
  assert.equal(readFileSync(f.config, 'utf8'), original)
  assert.ok(existsSync(f.stateFile('.recovery.json')))
})

test('V2-INIT-08 malformed migration journal must not invalidate the previous choice during Docker preflight', async t => {
  const f = await fixture(t)
  writeFileSync(path.join(path.dirname(f.stateFile('.managed.json')), '.profile-migration.json'), '{')
  const original = readFileSync(f.config, 'utf8')
  let rejected = false
  try { await initialize(f.data, f.image, toB(f)) } catch { rejected = true }
  assert.deepEqual({ rejected, preserved: readFileSync(f.config, 'utf8') === original }, { rejected: true, preserved: true })
})

test('V2-INIT-09 offline diagnosis does not call a transaction with incompatible runtime consistent', async t => {
  const f = await fixture(t)
  const profile = resolveProfileDocument(profileA)
  put(f.stateFile('.transaction.json'), { ...tx(profile), runtime: b.runtime })
  const check = fileURLToPath(new URL('../docker/qsign-check.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [check, f.data], { encoding: 'utf8', windowsHide: true })
  const row = result.stdout.split(/\r?\n/).find(line => line.startsWith('恢复事务 '))
  assert.ok(result.status !== 0 || (row && !row.includes('与当前配置一致')), row)
})

test('V2-INIT-10 a mismatched recovered record with the candidate fingerprint and a conflicting runtime is invalid metadata', async t => {
  const f = await fixture(t)
  put(f.stateFile('.transaction.json'), { ...tx(b, 'recovered'), runtime: runtimeA })
  const original = readFileSync(f.config, 'utf8')
  let rejected = false
  try { await initialize(f.data, f.image, toB(f)) } catch { rejected = true }
  assert.deepEqual({ rejected, preserved: readFileSync(f.config, 'utf8') === original }, { rejected: true, preserved: true })
})
