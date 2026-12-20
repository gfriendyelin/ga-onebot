import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { SigningError } from '../signing/types'

// Local file contention only. Total scheduled wait is 1,575 ms, independent of
// the channel drain. Never retry a network operation or take over a stale lease.
const releaseDelays = [25, 50, 100, 200, 400, 800]
const transient = new Set(['EACCES', 'EBUSY', 'EPERM', 'EINTR'])
const activeRecord = JSON.stringify({ schemaVersion: 1, reason: 'active-session' })

export function acquireDeviceSession(directory: string, baseUrl: string, machineId: string) {
  const key = createHash('sha256').update(baseUrl + '\0' + machineId).digest('hex')
  const root = path.resolve(directory)
  const lock = path.join(root, key + '.lock')
  const marker = path.join(root, key + '.recovery.json')
  const ownerRecord = JSON.stringify({ pid: process.pid, nonce: randomUUID() })
  let held = false
  let releasing: Promise<void> | undefined
  const failure = () => new SigningError('REMOTE_STATE_UNCERTAIN', 'QSign device requires operator recovery; verify the previous owner and reset the dedicated signer before clearing local state', 'operator-recovery')
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (existsSync(marker)) throw failure()
    const descriptor = openSync(lock, 'wx', 0o600)
    held = true
    try {
      writeFileSync(descriptor, ownerRecord)
      fsyncSync(descriptor)
    } finally { closeSync(descriptor) }
    if (existsSync(marker)) throw failure()
    const state = openSync(marker, 'wx', 0o600)
    try {
      writeFileSync(state, activeRecord)
      fsyncSync(state)
    } finally { closeSync(state) }
  } catch {
    if (held) {
      try { unlinkSync(lock) } catch {}
    }
    throw failure()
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
          const reason = transient.has(code) || code === 'ENOENT' ? code : 'IO_ERROR'
          throw new SigningError('REMOTE_STATE_UNCERTAIN', `QSign device cleanup failed (${step}/${reason}), operator recovery required`, 'operator-recovery')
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
