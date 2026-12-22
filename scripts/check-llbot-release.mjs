import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_REPOSITORY = 'LuckyLilliaDev/LuckyLilliaBot'
export const DEFAULT_ASSET = 'LuckyLillia.zip'
const TAG = /^v([0-9]+)\.([0-9]+)\.([0-9]+)$/
const SHA256 = /^[0-9a-f]{64}$/

function fail(message) { throw new Error(message) }

export function parseLock(text) {
  let lock
  try { lock = JSON.parse(text) } catch { fail('Invalid llbot.lock JSON') }
  if (!lock || lock.repository !== DEFAULT_REPOSITORY || lock.asset !== DEFAULT_ASSET ||
      typeof lock.tag !== 'string' || !TAG.test(lock.tag) ||
      typeof lock.sha256 !== 'string' || !SHA256.test(lock.sha256)) {
    fail('Invalid llbot.lock fields')
  }
  return { repository: lock.repository, tag: lock.tag, asset: lock.asset, sha256: lock.sha256 }
}

export function compareTags(left, right) {
  const a = TAG.exec(left), b = TAG.exec(right)
  if (!a || !b) fail('Stable LLBot tags must use vMAJOR.MINOR.PATCH')
  for (let i = 1; i <= 3; i++) {
    const delta = Number(a[i]) - Number(b[i])
    if (delta) return delta
  }
  return 0
}

export function verifiedRelease(release, digest) {
  const { tag, asset } = releaseAsset(release)
  if (!SHA256.test(digest)) fail('Downloaded LLBot asset has an invalid SHA-256')
  if (asset.digest && asset.digest !== 'sha256:' + digest) fail('Downloaded LLBot asset differs from GitHub digest')
  return { repository: DEFAULT_REPOSITORY, tag, asset: DEFAULT_ASSET, sha256: digest, url: asset.browser_download_url }
}

export function releaseAsset(release) {
  if (!release || release.draft === true || release.prerelease === true) fail('Latest LLBot release is not stable')
  const tag = release.tag_name
  if (typeof tag !== 'string' || !TAG.test(tag)) fail('Latest LLBot release has an unsupported tag')
  const expectedUrl = 'https://github.com/' + DEFAULT_REPOSITORY + '/releases/download/' + tag + '/' + DEFAULT_ASSET
  const asset = Array.isArray(release.assets) ? release.assets.find(item => item?.name === DEFAULT_ASSET) : null
  if (!asset || asset.browser_download_url !== expectedUrl) fail('Latest LLBot release has no trusted LuckyLillia.zip asset')
  return { tag, asset, expectedUrl }
}

export function lockText(lock) {
  return JSON.stringify({ repository: lock.repository, tag: lock.tag, asset: lock.asset, sha256: lock.sha256 }, null, 2) + '\n'
}

async function getJson(url) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'ga-onebot-llbot-release-check' }
  const response = await fetch(url, { headers })
  if (!response.ok) throw new Error('GitHub release API returned HTTP ' + response.status)
  return response.json()
}

async function downloadDigest(url) {
  const headers = { accept: 'application/octet-stream', 'user-agent': 'ga-onebot-llbot-release-check' }
  const response = await fetch(url, { headers, redirect: 'follow' })
  if (!response.ok || !response.body) throw new Error('LLBot release asset download failed with HTTP ' + response.status)
  const hash = createHash('sha256')
  for await (const chunk of response.body) hash.update(chunk)
  return hash.digest('hex')
}

function output(values) {
  const file = process.env.GITHUB_OUTPUT
  if (!file) return
  writeFileSync(file, Object.entries(values).map(([key, value]) => key + '=' + value).join('\n') + '\n', { flag: 'a' })
}

async function main() {
  const root = resolve(process.cwd())
  const lockPath = join(root, 'llbot.lock')
  const current = parseLock(readFileSync(lockPath, 'utf8'))
  const release = await getJson('https://api.github.com/repos/' + DEFAULT_REPOSITORY + '/releases/latest')
  const { expectedUrl } = releaseAsset(release)
  const digest = await downloadDigest(expectedUrl)
  const next = verifiedRelease(release, digest)
  const order = compareTags(next.tag, current.tag)
  if (order < 0) {
    output({ changed: 'false', status: 'remote-older', tag: current.tag, sha256: current.sha256 })
    console.log('LLBot release is older than the locked version. No change.')
    return
  }
  if (order === 0) {
    if (next.sha256 !== current.sha256) fail('The locked LLBot release asset changed at the same tag')
    output({ changed: 'false', status: 'current', tag: current.tag, sha256: current.sha256 })
    console.log('LLBot stable release is current: ' + current.tag)
    return
  }
  if (process.argv.includes('--write-lock')) writeFileSync(lockPath, lockText(next))
  output({ changed: 'true', status: 'new', tag: next.tag, sha256: next.sha256, url: next.url })
  console.log('New LLBot stable release: ' + next.tag + ' (' + next.sha256 + ')')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
