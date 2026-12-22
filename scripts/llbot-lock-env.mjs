import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function lockEnvironment(text) {
  let lock
  try { lock = JSON.parse(text) } catch { throw new Error('Invalid llbot.lock JSON') }
  if (!lock || lock.repository !== 'LuckyLilliaDev/LuckyLilliaBot' ||
      typeof lock.tag !== 'string' || !/^v[0-9]+[.][0-9]+[.][0-9]+$/.test(lock.tag) ||
      lock.asset !== 'LuckyLillia.zip' || typeof lock.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(lock.sha256)) {
    throw new Error('Invalid llbot.lock fields')
  }
  return [lock.tag, lock.asset, lock.sha256]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] || 'llbot.lock'
  process.stdout.write(lockEnvironment(readFileSync(file, 'utf8')).join(' '))
}
