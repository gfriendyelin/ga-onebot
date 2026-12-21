import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { statSync } from 'node:fs'
import { join } from 'node:path'

const data = process.env.LLBOT_DATA_DIR
const code = `
  import { spawnSync } from 'node:child_process'
  import { openInstanceLock } from '/opt/ga-onebot/permissions.mjs'
  const fd = openInstanceLock(process.env.LLBOT_DATA_DIR)
  const r = spawnSync('/usr/bin/flock', ['-n', '-E', '73', '3'], {stdio:['ignore','ignore','inherit',fd]})
  if(r.status!==0) process.exit(1)
  process.stdout.write('held\\n')
  setInterval(()=>{},1000)
`
const owner = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
const exited = once(owner, 'exit')
const timer = setTimeout(() => owner.kill('SIGKILL'), 5000)
try {
  await Promise.race([once(owner.stdout, 'data'), exited.then(() => { throw new Error('Lock fixture exited before acquiring ownership') })])
  const file = join(data, '.ga-instance.lock'), original = statSync(file)
  const attempt = () => spawnSync('/usr/bin/flock', ['-n', '-E', '73', file, '/bin/true'], { stdio: 'ignore' }).status
  assert.equal(attempt(), 73, 'A second process acquired the same lock')
  owner.kill('SIGKILL'); await exited
  assert.equal(attempt(), 0, 'Kernel ownership survived SIGKILL')
  assert.equal(statSync(file).ino, original.ino, 'Recovery replaced the lock inode')
  console.log('Kernel lock excludes a second owner and is released after SIGKILL without removing its file')
} finally { clearTimeout(timer); if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL') }
