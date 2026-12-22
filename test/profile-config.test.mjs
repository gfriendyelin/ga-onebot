import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { initialize } from '../docker/init.mjs'

const defaultFingerprint = '8ca30689359b142e34dafb3cbaa191db0c0bfdef73b497301a296c35cd1ec421'
const custom = {
  schemaVersion: 1,
  id: 'linux-3.2.40-60000',
  adapter: 'qsign-linux',
  adapterVersion: 1,
  qq: { version: '3.2.40', build: 60000, appId: 1600001615, subAppId: 537404842, appClientVersion: 13172, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
}

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ga-profile-init-'))
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.ok(path.basename(root).startsWith('ga-profile-init-'))
    rmSync(root, { recursive: true, force: true })
  })
  const data = path.join(root, 'data'), image = path.join(root, 'image')
  mkdirSync(data)
  mkdirSync(path.join(image, 'plugin'), { recursive: true })
  writeFileSync(path.join(image, 'revision'), 'fixture')
  const config = path.join(data, 'instances/default/plugins.json')
  const marker = path.join(data, 'instances/default/.ga-managed-profile.json')
  const env = { QSIGN_BASE_URL: 'http://fixture.invalid:18080', QSIGN_API_KEY: 'private-fixture' }
  const read = () => JSON.parse(readFileSync(config, 'utf8'))
  const qsign = () => read().entries[0].config.sign.qsign
  const profileFile = (document = custom) => {
    const file = path.join(root, 'profile.json')
    writeFileSync(file, JSON.stringify(document, null, 2))
    return file
  }
  return { root, data, image, config, marker, env, read, qsign, profileFile }
}

test('version profile entries are exclusive and refuse to overwrite valid settings', async t => {
  const f = fixture(t)
  await initialize(f.data, f.image, f.env)
  const before = readFileSync(f.config, 'utf8')
  await assert.rejects(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: 'linux-3.2.36-55173', QSIGN_PROFILE_FILE: f.profileFile() }), /只能使用一个/)
  await assert.rejects(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: 'unknown-preset' }), /未知的 QSIGN_PROFILE/)
  await assert.rejects(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: 'relative.json' }), /绝对路径/)
  await assert.rejects(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: path.join(f.root, 'missing.json') }), /不存在/)
  const huge = path.join(f.root, 'huge.json')
  writeFileSync(huge, 'x'.repeat(65537))
  await assert.rejects(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: huge }), /超过/)
  assert.equal(readFileSync(f.config, 'utf8'), before, 'invalid entries must keep the saved configuration')
})

test('preset selection writes the managed marker and removing it unlocks the WebUI', async t => {
  const f = fixture(t)
  await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: 'linux-3.2.36-55173' })
  assert.equal(f.qsign().runtime, 'linux-3.2.36-55173')
  assert.deepEqual(f.qsign().profile, {
    schemaVersion: 1,
    id: 'linux-3.2.36-55173',
    adapter: 'qsign-linux',
    adapterVersion: 1,
    qq: { version: '3.2.36', build: 55173, appId: 1600001615, subAppId: 537404842, appClientVersion: 13172, qua: 'V1_LNX_NQ_3.2.36_55173_GW_B' },
  })
  const marker = JSON.parse(readFileSync(f.marker, 'utf8'))
  assert.deepEqual({ source: marker.source, id: marker.profileId, fingerprint: marker.profileFingerprint }, { source: 'preset', id: 'linux-3.2.36-55173', fingerprint: defaultFingerprint })
  await initialize(f.data, f.image, f.env)
  assert.equal(existsSync(f.marker), false)
  assert.equal(f.qsign().runtime, 'linux-3.2.36-55173', 'removing the environment override keeps the last saved profile')
  const stored = readFileSync(f.config, 'utf8')
  await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE: '' })
  assert.equal(readFileSync(f.config, 'utf8'), stored, 'an empty environment value means unset')
})

test('an external file is applied by value and changes on the same path are detected', async t => {
  const f = fixture(t)
  const file = f.profileFile()
  await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: file })
  assert.equal(f.qsign().runtime, 'linux-3.2.40-60000')
  assert.deepEqual(f.qsign().profile, custom)
  assert.equal(JSON.parse(readFileSync(f.marker, 'utf8')).source, 'file')

  const changed = { ...custom, qq: { ...custom.qq, build: 60001, qua: 'V1_LNX_NQ_3.2.40_60001_GW_B' } }
  writeFileSync(file, JSON.stringify(changed))
  await initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: file })
  assert.equal(f.qsign().runtime, 'linux-3.2.40-60001', 'content changes on the same path must be observed')

  // The saved profile wins when the environment stops overriding.
  await initialize(f.data, f.image, f.env)
  assert.equal(f.qsign().runtime, 'linux-3.2.40-60001')
  assert.equal(existsSync(f.marker), false)
})

test('a saved profile that disagrees with its runtime is rejected without overwriting', async t => {
  const f = fixture(t)
  await initialize(f.data, f.image, f.env)
  const settings = f.read()
  settings.entries[0].config.sign.qsign.profile = custom
  writeFileSync(f.config, JSON.stringify(settings))
  const before = readFileSync(f.config, 'utf8')
  await assert.rejects(() => initialize(f.data, f.image, f.env), /不一致/)
  assert.equal(readFileSync(f.config, 'utf8'), before)
})

test('a switch is refused while the previous profile still owns device state', async t => {
  const f = fixture(t)
  await initialize(f.data, f.image, f.env)
  const host = path.join(f.data, 'plugin-data', '@luckylillia-dev+plugin-nt-protocol')
  const state = path.join(host, 'qsign-state')
  mkdirSync(state, { recursive: true })
  const guid = Buffer.alloc(16, 0x61)
  writeFileSync(path.join(host, 'machine_guid.bin'), guid)
  const key = createHash('sha256').update('http://fixture.invalid:18080\0' + guid.toString('hex')).digest('hex')
  writeFileSync(path.join(state, key + '.managed.json'), JSON.stringify({
    schemaVersion: 2, instanceId: '00000000-0000-4000-8000-000000000000',
    activeProfile: { profileFingerprint: defaultFingerprint, runtime: 'linux-3.2.36-55173', adapter: 'qsign-linux', adapterVersion: 1 },
    accounts: {},
  }))
  writeFileSync(path.join(state, key + '.recovery.json'), JSON.stringify({ schemaVersion: 1, reason: 'active-session' }))
  const before = readFileSync(f.config, 'utf8')
  await assert.rejects(() => initialize(f.data, f.image, { ...f.env, QSIGN_PROFILE_FILE: f.profileFile() }), /旧版本 linux-3\.2\.36-55173/)
  assert.equal(readFileSync(f.config, 'utf8'), before)
  assert.equal(existsSync(path.join(state, key + '.lock')), false, 'the read-only check must not create or remove state')
})

test('the read-only diagnosis reports the profile and an unreported remote version without secrets', async t => {
  const f = fixture(t)
  await initialize(f.data, f.image, f.env)
  const host = path.join(f.data, 'plugin-data', '@luckylillia-dev+plugin-nt-protocol')
  mkdirSync(path.join(host, 'qsign-state'), { recursive: true })
  const guid = Buffer.alloc(16, 0x62)
  writeFileSync(path.join(host, 'machine_guid.bin'), guid)
  const result = spawnSync(process.execPath, ['docker/qsign-check.mjs', f.data], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  for (const text of ['版本配置 linux-3.2.36-55173', '远端 QQ 版本 未报告', '协议配置指纹 8ca30689359b', '本工具只读']) {
    assert.ok(result.stdout.includes(text), text)
  }
  for (const secret of [guid.toString('hex'), 'private-fixture', 'fixture.invalid', f.root]) {
    assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret))
  }
})

test('shared profile declarations are copied into the emitted declaration tree', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ga-profile-decls-'))
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.ok(path.basename(root).startsWith('ga-profile-decls-'))
    rmSync(root, { recursive: true, force: true })
  })
  const source = path.join(root, 'src/qqProtocol/direct-lib/qsign')
  mkdirSync(source, { recursive: true })
  const names = ['profile-document.d.ts', 'profile-identity.d.ts', 'profile-adapters.d.ts', 'profile-node.d.ts']
  for (const name of names) writeFileSync(path.join(source, name), `export declare const marker_${name.replace(/\W/g, '_')}: 1\n`)
  writeFileSync(path.join(source, 'profile-document.js'), 'export const ignored = 1\n')
  const script = path.resolve('scripts/copy-profile-declarations.mjs')
  const missing = spawnSync(process.execPath, [script, root], { encoding: 'utf8', windowsHide: true })
  assert.notEqual(missing.status, 0, 'copying before the build must fail')
  mkdirSync(path.join(root, 'lib/declarations'), { recursive: true })
  const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  const target = path.join(root, 'lib/declarations/qqProtocol/direct-lib/qsign')
  for (const name of names) {
    assert.equal(readFileSync(path.join(target, name), 'utf8'), readFileSync(path.join(source, name), 'utf8'))
  }
  assert.equal(existsSync(path.join(target, 'profile-document.js')), false)
  const dockerfile = readFileSync(path.resolve('Dockerfile'), 'utf8')
  assert.ok(dockerfile.includes('copy-profile-declarations.mjs'))
  assert.ok(readFileSync(path.resolve('.dockerignore'), 'utf8').includes('!scripts/copy-profile-declarations.mjs'))
})
