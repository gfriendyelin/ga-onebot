// Trusted launcher. No application code is loaded before dropping privileges.
import { spawn, spawnSync } from 'node:child_process'
import { closeSync } from 'node:fs'
import { openInstanceLock, parseId, prepare } from './permissions.mjs'

let fd
try {
  const root = process.getuid() === 0
  const uid = root ? parseId('PUID', process.env.PUID ?? '1000') : process.getuid()
  const gid = root ? parseId('PGID', process.env.PGID ?? '1000') : process.getgid()
  if (!gid || uid !== Number(process.env.PUID ?? uid) || gid !== Number(process.env.PGID ?? gid)) throw new Error('Use a non-root UID:GID matching PUID and PGID')
  fd = openInstanceLock(process.env.LLBOT_DATA_DIR)
  const locked = spawnSync('/usr/bin/flock', ['-n', '-E', '73', '3'], { stdio: ['ignore', 'inherit', 'inherit', fd] })
  if (locked.status !== 0) throw new Error(locked.status === 73 ? 'Instance data is already locked by another process' : 'Cannot acquire the instance filesystem lock')
  // A second open must conflict. Fail closed on filesystems without exclusion.
  const check = spawnSync('/usr/bin/flock', ['-n', '-E', '73', process.env.LLBOT_DATA_DIR + '/.ga-instance.lock', '/bin/true'], { stdio: 'ignore' })
  if (check.status !== 73) throw new Error('Filesystem does not enforce the instance lock')
  if (root) prepare(process.env.LLBOT_DATA_DIR, uid, gid)
  const command = root ? '/usr/bin/setpriv' : '/bin/sh'
  const args = root ? [`--reuid=${uid}`, `--regid=${gid}`, '--clear-groups', '--no-new-privs', '/bin/sh'] : []
  args.push('/opt/ga-onebot/entrypoint.sh', ...process.argv.slice(2))
  const child = spawn(command, args, {
    stdio: ['inherit', 'inherit', 'inherit', fd],
    env: { ...process.env, GA_INSTANCE_LOCK_FD: '3', GA_LOCKED_CHILD: '1', PUID: String(uid), PGID: String(gid) },
  })
  if (root) { process.setgroups([]); process.setgid(gid); process.setuid(uid) }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal))
  child.on('error', () => { console.error('GA OneBot: failed to launch LLBot'); process.exitCode = 1 })
  child.on('exit', (code, signal) => { closeSync(fd); fd = undefined; process.exitCode = code ?? (signal === 'SIGTERM' ? 143 : 1) })
} catch (error) {
  if (fd !== undefined) closeSync(fd)
  console.error('GA OneBot: ' + (error.code || error.message) + '. Check PUID/PGID and the dedicated read/write mount.')
  process.exitCode = 1
}
