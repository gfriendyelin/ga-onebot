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

test('INIT-1 explicit return to actual bound profile must allow recovery when saved desired profile differs', async t => {
  const f = await fixture(t)
  const settings = f.settings()
  settings.entries[0].config.sign.qsign.profile = profileB
  settings.entries[0].config.sign.qsign.runtime = 'linux-3.2.40-60000'
  writeFileSync(f.config, JSON.stringify(settings))
  writeFileSync(f.stateFile('.recovery.json'), JSON.stringify({ schemaVersion: 1, reason: 'active-session' }))
  await assert.doesNotReject(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: profileA.id }))
  assert.equal(f.settings().entries[0].config.sign.qsign.profile.id, profileA.id)
  assert.ok(existsSync(f.stateFile('.recovery.json')), 'initializer must not clear active state')
})

test('INIT-2 malformed old transaction must stop switching before the previous configuration is overwritten', async t => {
  const f = await fixture(t)
  writeFileSync(f.stateFile('.transaction.json'), '{"schemaVersion":')
  const before = readFileSync(f.config, 'utf8')
  let rejected = false
  try { await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: f.customFile }) } catch { rejected = true }
  assert.deepEqual({ rejected, preserved: readFileSync(f.config, 'utf8') === before }, { rejected: true, preserved: true })
})

test('INIT-3 a complete leftover managed-profile staging file must not brick every subsequent restart', async t => {
  const f = await fixture(t)
  const env = { ...f.env, QSIGN_PROFILE: profileA.id }
  await initialize(f.data, f.image, env)
  const marker = path.join(f.data, 'instances/default/.ga-managed-profile.json')
  writeFileSync(marker + '.next', readFileSync(marker))
  await assert.doesNotReject(() => initialize(f.data, f.image, env))
  assert.equal(existsSync(marker + '.next'), false)
})

test('INIT-4 applying a protocol-equivalent profile file must still save its selected id by value', async t => {
  const f = await fixture(t)
  const alias = { ...profileA, id: 'same-55173' }
  writeFileSync(f.customFile, JSON.stringify(alias))
  await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: f.customFile })
  assert.equal(f.settings().entries[0].config.sign.qsign.profile.id, alias.id)
})



for (const [label, suffix, invalid] of [
  ['FIX-C03-A unknown transaction schema', '.transaction.json', { schemaVersion: 99, stage: 'recovered' }],
  ['FIX-C03-B unknown managed schema', '.managed.json', { schemaVersion: 99 }],
  ['FIX-C03-C incomplete v2 transaction', '.transaction.json', { schemaVersion: 2, stage: 'recovered' }],
]) {
  test(label + ' must preserve the original configuration before a switch', async t => {
    const f = await fixture(t)
    writeFileSync(f.stateFile(suffix), JSON.stringify(invalid))
    const before = readFileSync(f.config, 'utf8')
    let rejected = false
    try { await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: f.customFile }) } catch { rejected = true }
    assert.deepEqual({ rejected, preserved: readFileSync(f.config, 'utf8') === before }, { rejected: true, preserved: true })
  })
}
