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


test('MORE-INIT-1 a terminal foreign history record must not prevent return to the actual active profile', async t => {
  const f = await fixture(t)
  const settings = f.settings()
  settings.entries[0].config.sign.qsign.profile = profileB
  settings.entries[0].config.sign.qsign.runtime = 'linux-3.2.40-60000'
  writeFileSync(f.config, JSON.stringify(settings))
  const { resolveProfileDocument } = await import('../plugin/src/qqProtocol/direct-lib/qsign/profile-node.js')
  const resolvedB = resolveProfileDocument(profileB)
  writeFileSync(f.stateFile('.transaction.json'), JSON.stringify({
    schemaVersion: 2, id: randomUUID(), attempt: 1, stage: 'recovered',
    startedAt: 1, updatedAt: 2, profileFingerprint: resolvedB.profileFingerprint, runtime: resolvedB.runtime,
  }))
  writeFileSync(f.stateFile('.recovery.json'), JSON.stringify({ schemaVersion: 1, reason: 'active-session' }))
  await assert.doesNotReject(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: profileA.id }))
  assert.equal(f.settings().entries[0].config.sign.qsign.profile.id, profileA.id)
})

test('MORE-INIT-2 plugins.json staging left by an interrupted commit must not block every retry', async t => {
  const f = await fixture(t)
  const target = f.settings()
  target.entries[0].config.sign.qsign.profile = profileB
  target.entries[0].config.sign.qsign.runtime = 'linux-3.2.40-60000'
  writeFileSync(f.config + '.ga-next', JSON.stringify(target))
  const errors = []
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: f.customFile }) } catch (error) { errors.push(error.code) }
  }
  assert.deepEqual(errors, [])
  assert.equal(f.settings().entries[0].config.sign.qsign.profile.id, profileB.id)
})

test('MORE-INIT-3 a first-boot interruption cannot permanently lose the fresh installation registration', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'b56-bootstrap-interrupt-'))
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.ok(path.basename(root).startsWith('b56-bootstrap-interrupt-'))
    rmSync(root, { recursive: true, force: true })
  })
  const data = path.join(root, 'data'), image = path.join(root, 'image')
  mkdirSync(data); mkdirSync(path.join(image, 'plugin'), { recursive: true })
  writeFileSync(path.join(image, 'revision'), 'fixture')
  const env = { QSIGN_BASE_URL: origin }
  const registration = path.join(data, '.ga-managed-instance.json')
  const config = path.join(data, 'instances/default/plugins.json')
  const fsDefault = (await import('node:fs')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const originalWrite = fsDefault.writeFileSync
  fsDefault.writeFileSync = function (file, ...args) {
    if (String(file) === registration) throw Object.assign(new Error('SIMULATED_BOOTSTRAP_INTERRUPT'), { code: 'SIMULATED' })
    return originalWrite.call(this, file, ...args)
  }
  syncBuiltinESMExports()
  try {
    await assert.rejects(() => initialize(data, image, env), /SIMULATED_BOOTSTRAP_INTERRUPT/)
  } finally {
    fsDefault.writeFileSync = originalWrite
    syncBuiltinESMExports()
  }
  await initialize(data, image, env)
  assert.ok(existsSync(config), 'configuration is committed')
  assert.ok(existsSync(registration), 'a retry of the known fresh bootstrap must finish or recover registration')
})
