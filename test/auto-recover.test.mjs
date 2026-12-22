import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { initialize } from '../docker/init.mjs'

test('new installations register automatically and legacy upgrades require device adoption', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ga-init-recovery-'))
  t.after(() => { assert.equal(path.dirname(root), path.resolve(tmpdir())); assert.ok(path.basename(root).startsWith('ga-init-recovery-')); rmSync(root, { recursive: true, force: true }) })
  const data = path.join(root, 'data'), image = path.join(root, 'image')
  mkdirSync(data); mkdirSync(path.join(image, 'plugin'), { recursive: true }); writeFileSync(path.join(image, 'revision'), 'fixture')
  const env = { QSIGN_BASE_URL: 'http://fixture.invalid:18080', QSIGN_API_KEY: 'private-fixture' }
  const file = path.join(data, 'instances/default/plugins.json'), registration = path.join(data, '.ga-managed-instance.json')
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  await initialize(data, image, env)
  assert.equal(read().entries[0].config.sign.qsign.autoRecover, true)
  assert.match(JSON.parse(readFileSync(registration, 'utf8')).id, /^[0-9a-f-]{36}$/)
  const legacy = read(); delete legacy.entries[0].config.sign.qsign.autoRecover
  writeFileSync(file, JSON.stringify(legacy)); unlinkSync(registration)
  await initialize(data, image, { QSIGN_BASE_URL: env.QSIGN_BASE_URL })
  assert.equal(read().entries[0].config.sign.qsign.autoRecover, true)
  assert.equal(read().entries[0].config.sign.qsign.apiKey, 'private-fixture')
  assert.equal(existsSync(registration), false)
  await initialize(data, image, { QSIGN_AUTO_RECOVER: 'false' })
  assert.equal(read().entries[0].config.sign.qsign.autoRecover, false)
  await assert.rejects(() => initialize(data, image, { QSIGN_AUTO_RECOVER: 'yes' }), /QSIGN_AUTO_RECOVER/)
})
