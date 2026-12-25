import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { buildEmail, encodeBodyBase64, encodeSubject, validateMailSettings } from '../scripts/send-alert-email.mjs'
import { candidateBranch } from '../scripts/publish-llbot-candidate.mjs'
import { compareTags, lockText, parseLock, releaseAsset, verifiedRelease } from '../scripts/check-llbot-release.mjs'

test('a report-only conflict cannot pass the release or PR check', () => {
  const file = 'docs/qsign-integration/UPSTREAM_CANDIDATE.md'
  if (existsSync(file)) assert.doesNotMatch(readFileSync(file, 'utf8'), /^结果：conflict$/m)
  assert.match(readFileSync('upstream.lock','utf8').trim(), /^[0-9a-f]{40}$/)
})

test('LLBot lock is a reproducible stable release descriptor', () => {
  const lock = parseLock(readFileSync('llbot.lock', 'utf8'))
  assert.equal(lock.repository, 'LuckyLilliaDev/LuckyLilliaBot')
  assert.equal(lock.asset, 'LuckyLillia.zip')
  assert.match(lock.tag, /^v[0-9]+\.[0-9]+\.[0-9]+$/)
  assert.match(lock.sha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(parseLock(lockText(lock)), lock)
})

test('LLBot versions are ordered numerically, independently of the installed release', () => {
  for (const [older, newer] of [
    ['v9.1.1', 'v9.1.2'],
    ['v9.1.1', 'v9.2.1'],
    ['v9.2.9', 'v9.2.10'],
    ['v9.9.9', 'v9.10.0'],
    ['v9.10.0', 'v10.0.0'],
  ]) {
    assert.ok(compareTags(newer, older) > 0)
    assert.ok(compareTags(older, newer) < 0)
    assert.equal(compareTags(newer, newer), 0)
  }
  assert.throws(() => compareTags('v9.2.1-rc.1', 'v9.2.0'), /Stable LLBot tags/)
})

test('LLBot release verification rejects untrusted assets and prereleases', () => {
  const digest = 'a'.repeat(64)
  const release = {
    tag_name: 'v9.1.2',
    draft: false,
    prerelease: false,
    assets: [{ name: 'LuckyLillia.zip', browser_download_url: 'https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/download/v9.1.2/LuckyLillia.zip', digest: 'sha256:' + digest }]
  }
  assert.equal(verifiedRelease(release, digest).tag, 'v9.1.2')
  assert.equal(releaseAsset(release).expectedUrl, release.assets[0].browser_download_url)
  assert.throws(() => verifiedRelease({ ...release, draft: true }, digest), /not stable/)
  assert.throws(() => verifiedRelease(release, 'b'.repeat(64)), /differs from GitHub digest/)
  assert.throws(() => releaseAsset({ ...release, assets: [{ ...release.assets[0], browser_download_url: 'https://attacker.invalid/file.zip' }] }), /trusted/)
  assert.throws(() => verifiedRelease({ ...release, prerelease: true }, digest), /not stable/)
  assert.throws(() => verifiedRelease({ ...release, assets: [{ ...release.assets[0], browser_download_url: 'https://example.invalid/LuckyLillia.zip' }] }, digest), /trusted/)
})

test('LLBot candidates and alert emails carry stable identifiers', () => {
  assert.equal(candidateBranch('v9.1.2'), 'sync/llbot-v9.1.2')
  assert.throws(() => candidateBranch('latest'), /Invalid/)
  const email = buildEmail({ repository: 'gfriendyelin/ga-onebot', runId: '42', lane: 'conflict', inspect: 'success', verify: 'skipped', propose: 'skipped', head: 'a'.repeat(40), pr: '' })
  assert.match(email.subject, /conflict/)
  assert.match(email.encodedSubject, /^=\?UTF-8\?B\?[\s\S]+\?=$/)
  const words = email.encodedSubject.match(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g) || []
  assert.ok(words.length > 1)
  assert.ok(email.encodedSubject.split('\r\n ').every(word => word.length <= 75))
  assert.equal(Buffer.from(words.map(word => word.slice(10, -2)).join(''), 'base64').toString('utf8'), email.subject)
  assert.equal(encodeSubject('ok'), '=?UTF-8?B?b2s=?=')
  assert.match(email.body, /actions\/runs\/42/)
  assert.doesNotMatch(email.body, /undefined/)
  const docker = buildEmail({ repository: 'gfriendyelin/ga-onebot', runId: '42', system: 'Docker 镜像构建', head: 'b'.repeat(40), targetUrl: 'https://github.com/gfriendyelin/ga-onebot/commit/' + 'b'.repeat(40), targetLabel: 'GA OneBot commit' })
  assert.match(docker.body, /构建提交：b{40}/)
  assert.match(docker.body, /gfriendyelin\/ga-onebot\/commit/)
  assert.doesNotMatch(docker.body, /linyuchen\/lucky-lillia-plugin-ntqq-protocol/)
  assert.ok(encodeBodyBase64('错误').length > 0)
})

test('mail settings validate addresses, ports, and netrc-safe credentials', () => {
  const base = { ALERT_SMTP_HOST: 'smtp.example.com', ALERT_SMTP_USERNAME: 'mailer-user', ALERT_SMTP_PASSWORD: 'xY!42', ALERT_MAIL_FROM: 'bot@example.com', ALERT_MAIL_TO: 'one@example.com; two@example.net' }
  assert.deepEqual(validateMailSettings(base), { host: 'smtp.example.com', port: 465, secure: true, from: 'bot@example.com', recipients: ['one@example.com', 'two@example.net'] })
  assert.equal(validateMailSettings({ ...base, ALERT_SMTP_SECURE: 'false' }).port, 587)
  assert.throws(() => validateMailSettings({ ...base, ALERT_SMTP_HOST: 'https://smtp.example.com' }), /hostname/)
  assert.throws(() => validateMailSettings({ ...base, ALERT_SMTP_PORT: '70000' }), /between/)
  assert.throws(() => validateMailSettings({ ...base, ALERT_MAIL_TO: 'bot@example.com\nBcc: bad@example.com' }), /email addresses/)
  assert.throws(() => validateMailSettings({ ...base, ALERT_SMTP_PASSWORD: 'bad\nlogin injected' }), /whitespace/)
  assert.throws(() => validateMailSettings({ ...base, ALERT_SMTP_PASSWORD: 'bad#secret' }), /#/)
})

test('Dockerfile reads the LLBot lock instead of a floating release URL', () => {
  const dockerfile = readFileSync('Dockerfile', 'utf8')
  assert.match(dockerfile, /COPY llbot\.lock \/tmp\/llbot\.lock/)
  assert.match(dockerfile, /sha256sum -c/)
  assert.doesNotMatch(dockerfile, /releases\/download\/v9\.0\.13\/LuckyLillia\.zip/)
})
