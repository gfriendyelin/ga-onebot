import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkDataPath, checkVolumeNames, parseId } from '../docker/permissions.mjs'

test('NAS numeric identities are accepted without requiring a passwd entry', () => {
  assert.equal(parseId('PUID', '1026'), 1026)
  assert.equal(parseId('PGID', '100'), 100)
  assert.equal(parseId('PUID', '1000'), 1000)
})

test('root, option strings, fractions, whitespace and numeric overflows cannot reach setpriv', () => {
  for (const value of [undefined, '', '0', '00', '010', 'node', '1.5', ' 1', '1\n', '-2', '+1', '1:2',
    '2147483648', '4294967295', '1e3', '--keep-groups']) {
    for (const variable of ['PUID', 'PGID']) assert.throws(() => parseId(variable, value), new RegExp(variable))
  }
})

test('only dedicated, writable mount points qualify for privileged preparation', () => {
  const mounts = new Map([['/app/llbot/data', ['rw']], ['/mnt/my data', ['rw']], ['/backup', ['ro']]])
  assert.equal(checkDataPath('/app/llbot/data/', mounts), '/app/llbot/data')
  assert.equal(checkDataPath('/mnt/my data', mounts), '/mnt/my data')
  assert.throws(() => checkDataPath('/backup', mounts), /read-only/)
  for (const path of ['', 'data', '/app/llbot/../llbot/data', '/app/llbot/data/unmounted']) {
    assert.throws(() => checkDataPath(path, mounts))
  }
  for (const path of ['/', '/etc', '/app/llbot', '/proc', '/usr/local', '/opt/ga-onebot', '/dev/shm']) {
    assert.throws(() => checkDataPath(path, new Map([[path, ['rw']]])), /system directory/)
  }
})

test('recognize fresh NAS folders and existing instances, reject unrelated shares', () => {
  for (const entries of [[], ['@eaDir', '#recycle'], ['instances', 'plugins', 'state', 'manager.json'], ['lost+found']]) {
    assert.doesNotThrow(() => checkVolumeNames(entries))
  }
  assert.throws(() => checkVolumeNames(['family-photos', 'other-service']), /dedicated/)
})
