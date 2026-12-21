// Run before setpriv, never import application or volume code here.
import {
  closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, openSync,
  readFileSync, readdirSync, realpathSync,
} from 'node:fs'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'

const directories = new Set(['instances', 'plugins', 'plugin-data', 'logs', 'state', 'temp', '.home'])
const metadata = new Set(['@eaDir', '#recycle', 'lost+found', '.DS_Store', '@Recycle'])

export function parseId(name, value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,9}$/.test(value) || Number(value) > 2147483647) {
    throw new Error(name + ' must be a decimal integer from 1 to 2147483647 (root is not allowed)')
  }
  return Number(value)
}

export function checkDataPath(value, mounts) {
  if (!value || !posix.isAbsolute(value) || value.split('/').includes('..')) throw new Error('Invalid LLBOT_DATA_DIR')
  const path = posix.resolve(value)
  if (path === '/' || /^\/(?:proc|sys|dev|etc|usr|bin|sbin|lib\d*|root|opt)(?:\/|$)/.test(path) ||
      ['/app', '/app/llbot', '/var', '/tmp', '/home', '/run', '/mnt'].includes(path)) {
    throw new Error('Refusing to change permissions on a system directory')
  }
  if (!mounts.has(path)) throw new Error('LLBOT_DATA_DIR must be a dedicated volume or bind mount')
  if (mounts.get(path).includes('ro')) throw new Error('The data mount is read-only. Enable read/write on the NAS or Docker host')
  return path
}

function mountTable() {
  const mounts = new Map()
  for (const line of readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n')) {
    const fields = line.split(' ')
    const path = fields[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(octal, 8))
    mounts.set(path, fields[5].split(','))
  }
  return mounts
}

function managed(name) {
  return directories.has(name) || ['manager.json', '.ga-instance.lock', '.ga-managed-instance.json'].includes(name)
}

export function openInstanceLock(data) {
  const root = checkDataPath(data, mountTable())
  if (realpathSync(root) !== root) throw new Error('The data mount must not be a symlink')
  checkVolumeNames(readdirSync(root))
  const file = root + '/.ga-instance.lock'
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  const st = fstatSync(fd)
  if (!st.isFile() || st.nlink !== 1) { closeSync(fd); throw new Error('Invalid instance lock file') }
  return fd
}

export function verifyInstanceLock(data) {
  const fd = fstatSync(3)
  const file = lstatSync(data + '/.ga-instance.lock')
  if (!fd.isFile() || fd.nlink !== 1 || file.isSymbolicLink() || fd.dev !== file.dev || fd.ino !== file.ino ||
      !/\bFLOCK\s+ADVISORY\s+WRITE\b/.test(readFileSync('/proc/self/fdinfo/3', 'utf8'))) {
    throw new Error('Instance filesystem lock is not held')
  }
}

export function checkVolumeNames(names) {
  if (names.some(name => !managed(name) && !metadata.has(name)) &&
      !names.includes('instances') && !names.includes('plugins')) {
    throw new Error('Unrecognized data directory. Mount a dedicated GA OneBot folder, not a shared folder')
  }
}

function descriptorPath(fd) {
  return '/proc/self/fd/' + fd
}

function mountId(fd) {
  const value = readFileSync('/proc/self/fdinfo/' + fd, 'utf8').match(/^mnt_id:\s+(\d+)$/m)
  if (!value) throw new Error('Cannot verify the data mount identity')
  return value[1]
}

// Limit changes to the mounted root and known LLBot subtrees. Open relative to
// pinned directory descriptors. Never follow untrusted links or change a hard
// linked file that may have another name outside this volume.
export function prepare(data, uid, gid) {
  const mounts = mountTable()
  const path = checkDataPath(data, mounts)
  if (realpathSync(path) !== path) throw new Error('The data mount must not be a symlink')
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let changed = 0
  function visit(fd, relative, mount) {
    const st = fstatSync(fd)
    const dir = st.isDirectory()
    if (!dir && (!st.isFile() || st.nlink !== 1)) return
    if (mountId(fd) !== mount) return
    const current = descriptorPath(fd)
    const names = dir ? readdirSync(current) : []
    if (!relative) checkVolumeNames(names)
    const owner = st.uid !== uid || st.gid !== gid
    const required = dir ? 0o700 : 0o600
    const needMode = (st.mode & required) !== required
    if (owner) fchownSync(fd, uid, gid)
    if (needMode) fchmodSync(fd, (st.mode & 0o777) | required)
    if (owner || needMode) changed++
    for (const name of names) {
      if (metadata.has(name) || (!relative && !managed(name))) continue
      const next = relative + '/' + name
      if (mounts.has(path + next)) continue
      const file = current + '/' + name
      const child = lstatSync(file)
      if (!child.isDirectory() && (!child.isFile() || child.nlink !== 1)) continue
      if (!child.isDirectory() && child.uid === uid && child.gid === gid && (child.mode & 0o600) === 0o600) continue
      const childFd = openSync(file, flags | (child.isDirectory() ? constants.O_DIRECTORY : 0))
      try {
        const opened = fstatSync(childFd)
        if (child.ino !== opened.ino || child.dev !== opened.dev) throw new Error('Data changed during permission repair')
        visit(childFd, next, mount)
      } finally { closeSync(childFd) }
    }
  }
  const root = openSync(path, flags | constants.O_DIRECTORY)
  try { visit(root, '', mountId(root)) } finally { closeSync(root) }
  return changed
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const uid = parseId('PUID', process.env.PUID)
    const gid = parseId('PGID', process.env.PGID)
    const changed = prepare(process.env.LLBOT_DATA_DIR, uid, gid)
    if (changed) console.log('GA OneBot: adjusted ' + changed + ' entries for ' + uid + ':' + gid)
  } catch (error) {
    const reason = error.code ? error.code + ' during ' + (error.syscall || 'volume preparation') : error.message
    console.error('GA OneBot: ' + reason + '. Check PUID/PGID, mount permissions and NAS ACLs. Refusing to run LLBot as root.')
    process.exitCode = 1
  }
}
