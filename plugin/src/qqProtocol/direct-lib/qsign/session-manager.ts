import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { SigningError } from '../signing/types'
import type { SigningDiagnostics, SigningErrorDetails } from '../signing/types'

// Local file contention only. Total scheduled wait is 1,575 ms, independent of
// the channel drain. Never retry a network operation or take over a stale lease.
const releaseDelays = [25, 50, 100, 200, 400, 800]
const transient = new Set(['EACCES', 'EBUSY', 'EPERM', 'EINTR'])
const activeRecord = JSON.stringify({ schemaVersion: 1, reason: 'active-session' })

const safeCodes = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EIO', 'ENOTDIR', 'EEXIST', 'ENOENT', 'EBUSY', 'EINTR'])
function fileError(error: unknown, operation: string): SigningErrorDetails {
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  return { operation, systemCode: safeCodes.has(code) ? code : 'IO_ERROR' }
}

function deviceFiles(directory: string, baseUrl: string, machineId: string) {
  const key = createHash('sha256').update(baseUrl + '\0' + machineId).digest('hex')
  const root = path.resolve(directory)
  return { root, lock: path.join(root, key + '.lock'), marker: path.join(root, key + '.recovery.json') }
}

/** Inspect only. A running owner normally has both records. Never infer remote state. */
export function inspectDeviceSession(directory: string, baseUrl: string, machineId?: string): Omit<SigningDiagnostics, 'apiKeyConfigured' | 'leaseHeld'> {
  const result: Omit<SigningDiagnostics, 'apiKeyConfigured' | 'leaseHeld'> = { deviceKnown: !!machineId }
  let operation = 'inspect-directory'
  try {
    const stat = lstatSync(directory, { throwIfNoEntry: false })
    Object.assign(result, { directoryPresent: !!stat })
    if (!stat) return result
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Object.assign(new Error(), { code: 'ENOTDIR' })
    if (machineId) {
      const files = deviceFiles(directory, baseUrl, machineId)
      operation = 'inspect-lock'
      Object.assign(result, { lockPresent: !!lstatSync(files.lock, { throwIfNoEntry: false }) })
      operation = 'inspect-marker'
      Object.assign(result, { recoveryRecordPresent: !!lstatSync(files.marker, { throwIfNoEntry: false }) })
    }
  } catch (error) { Object.assign(result, { filesystemError: fileError(error, operation) }) }
  return result
}

export function acquireDeviceSession(directory: string, baseUrl: string, machineId: string) {
  const { root, lock, marker } = deviceFiles(directory, baseUrl, machineId)
  const ownerRecord = JSON.stringify({ pid: process.pid, nonce: randomUUID() })
  let held = false
  let releasing: Promise<void> | undefined
  let operation = 'create-directory'
  const failure = () => new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign device requires operator recovery; verify the previous owner and reset the dedicated signer before clearing local state', 'operator-recovery')
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    operation = 'inspect-lock'
    if (lstatSync(lock, { throwIfNoEntry: false })) throw new SigningError('DEVICE_IN_USE', 'QSign device lock already exists. Stop the previous owner before operator recovery', 'operator-recovery', { operation })
    operation = 'inspect-marker'
    if (lstatSync(marker, { throwIfNoEntry: false })) throw new SigningError('RECOVERY_RECORD_PRESENT', 'QSign recovery record exists. Verify the previous session before operator recovery', 'operator-recovery', { operation })
    operation = 'create-lock'
    const descriptor = openSync(lock, 'wx', 0o600)
    held = true
    try {
      operation = 'write-lock'
      writeFileSync(descriptor, ownerRecord)
      operation = 'sync-lock'
      fsyncSync(descriptor)
    } finally { closeSync(descriptor) }
    operation = 'inspect-marker'
    if (lstatSync(marker, { throwIfNoEntry: false })) throw new SigningError('RECOVERY_RECORD_PRESENT', 'QSign recovery record exists. Verify the previous session before operator recovery', 'operator-recovery', { operation })
    operation = 'create-marker'
    const state = openSync(marker, 'wx', 0o600)
    try {
      operation = 'write-marker'
      writeFileSync(state, activeRecord)
      operation = 'sync-marker'
      fsyncSync(state)
    } finally { closeSync(state) }
    if (process.platform !== 'win32') {
      operation = 'sync-directory'
      const directoryFd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY)
      try { fsyncSync(directoryFd) } finally { closeSync(directoryFd) }
    }
  } catch (error) {
    if (held) {
      try { unlinkSync(lock) } catch {}
    }
    if (error instanceof SigningError) throw error
    if (operation === 'create-lock' && (error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      throw new SigningError('DEVICE_IN_USE', 'QSign device lock already exists. Stop the previous owner before operator recovery', 'operator-recovery', { operation })
    }
    const details = fileError(error, operation)
    throw new SigningError('LOCAL_STATE_ERROR', `QSign local state operation failed (${operation}/${details.systemCode})`, held ? 'operator-recovery' : 'new-attempt', details)
  }

  async function releaseOwned(clean: boolean) {
    let removeMarker = clean
    for (let attempt = 0; ; attempt++) {
      let step = 'verify-lock'
      try {
        // Recheck after every wait. Keep the exclusive lock until the marker
        // is gone. If only unlocking failed, never delete another marker.
        if (readFileSync(lock, 'utf8') !== ownerRecord) throw failure()
        if (removeMarker) {
          step = 'verify-marker'
          if (readFileSync(marker, 'utf8') !== activeRecord) throw failure()
          step = 'remove-marker'
          unlinkSync(marker)
          removeMarker = false
        }
        step = 'remove-lock'
        unlinkSync(lock)
        return
      } catch (error) {
        if (error instanceof SigningError) throw error
        const code = (error as NodeJS.ErrnoException)?.code ?? ''
        if (!transient.has(code) || attempt >= releaseDelays.length) {
          const details = fileError(error, step)
          throw new SigningError('LOCAL_STATE_ERROR', `QSign device cleanup failed (${step}/${details.systemCode}), operator recovery required`, 'operator-recovery', details)
        }
        await new Promise<void>(resolve => setTimeout(resolve, releaseDelays[attempt]))
      }
    }
  }

  return {
    release(clean: boolean) { return releasing ??= releaseOwned(clean) },
  }
}

export type DeviceSession = ReturnType<typeof acquireDeviceSession>
