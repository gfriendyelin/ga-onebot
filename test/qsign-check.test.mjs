import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

test('offline diagnosis identifies only this device and never changes or reveals credentials', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ga-qsign-check-'))
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.ok(path.basename(root).startsWith('ga-qsign-check-'))
    rmSync(root, { recursive: true, force: true })
  })
  const dir = path.join(root, 'plugin-data', '@luckylillia-dev+plugin-nt-protocol')
  const instance = path.join(root, 'instances', 'default')
  mkdirSync(path.join(dir, 'qsign-state'), { recursive: true })
  mkdirSync(instance, { recursive: true })
  const guid = Buffer.alloc(16, 0x37), apiKey = 'private-fixture-key', baseUrl = 'http://fixture.invalid:18080'
  const config = path.join(instance, 'plugins.json')
  writeFileSync(config, JSON.stringify({ entries: [{ id: 'b5300001', name: '@luckylillia-dev/plugin-nt-protocol', config: { sign: { provider: 'qsign', qsign: { runtime: 'linux-3.2.36-55173', baseUrl, apiKey } } } }] }))
  writeFileSync(path.join(dir, 'machine_guid.bin'), guid)
  const key = createHash('sha256').update(baseUrl + '\0' + guid.toString('hex')).digest('hex')
  const lock = path.join(dir, 'qsign-state', key + '.lock')
  writeFileSync(lock, 'private-owner-record')
  writeFileSync(path.join(dir, 'qsign-state', key + '.recovery.json'), 'private-marker-record')
  const snapshot = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter(p => p.isFile())
    .map(p => [path.join(p.parentPath, p.name), readFileSync(path.join(p.parentPath, p.name), 'hex')])
  const before = snapshot()
  const run = () => spawnSync(process.execPath, ['docker/qsign-check.mjs', root], { encoding: 'utf8', windowsHide: true })
  const result = run()
  assert.equal(result.status, 0)
  for (const text of ['.lock 存在', '.recovery.json 存在', '非空值']) assert.ok(result.stdout.includes(text))
  for (const secret of [guid.toString('hex'), apiKey, baseUrl, root, 'private-owner-record', 'private-marker-record']) assert.ok(!result.stdout.includes(secret))
  assert.deepEqual(snapshot(), before)
  writeFileSync(config, '{' + apiKey)
  const broken = run()
  assert.equal(broken.status, 1)
  assert.ok(!broken.stderr.includes(apiKey))
  assert.ok(broken.stderr.includes('plugins.json'))
})
