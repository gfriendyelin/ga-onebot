import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_ASSET, DEFAULT_REPOSITORY, lockText, parseLock } from '../scripts/check-llbot-release.mjs'
import { candidateBranch, publishLLBot } from '../scripts/publish-llbot-candidate.mjs'

const repo = 'gfriendyelin/ga-onebot'
const base = 'a'.repeat(40), tree = 'b'.repeat(40), head = 'c'.repeat(40)
const tag = 'v9.2.1', branch = candidateBranch(tag), digest = 'd'.repeat(64)
const ref = (ref, sha) => ({ repo: { full_name: repo }, ref, sha })

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ga-llbot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const lock = join(root, 'llbot.lock'), output = join(root, 'output')
  writeFileSync(lock, lockText({ repository: DEFAULT_REPOSITORY, asset: DEFAULT_ASSET, tag: 'v9.1.1', sha256: 'e'.repeat(64) }))
  writeFileSync(output, '')
  const env = { GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_SHA: base, GITHUB_RUN_ID: '42',
    GITHUB_OUTPUT: output, LLBOT_AUTO_MERGE: 'true', LLBOT_TAG: tag, LLBOT_SHA256: digest, LLBOT_TREE: tree }
  const pr = { number: 7, html_url: 'https://github.com/' + repo + '/pull/7', state: 'open', draft: false,
    user: { login: 'github-actions[bot]' }, head: ref(branch, head), base: ref('main', base),
    mergeable: true, mergeable_state: 'clean', changed_files: 1, commits: 1 }
  const release = { tag_name: tag, draft: false, prerelease: false, assets: [{
    name: DEFAULT_ASSET, digest: 'sha256:' + digest,
    browser_download_url: 'https://github.com/' + DEFAULT_REPOSITORY + '/releases/download/' + tag + '/' + DEFAULT_ASSET,
  }] }
  const state = { env, pr, release, matches: [], main: base, local: base, branch: '', staged: 'llbot.lock',
    waitCount: 0, commits: [], pushes: [], creates: [], merges: [], result: { merged: true, sha: 'f'.repeat(40) } }
  const call = (cmd, args) => {
    if (cmd === 'git') {
      while (args[0] === '-c') args = args.slice(2)
      if (args[0] === 'rev-parse') return { HEAD: state.local, 'HEAD^': base, 'HEAD^{tree}': tree }[args[1]]
      if (args[0] === 'status') return ''
      if (args[0] === 'ls-remote') return state.branch
      if (args[0] === 'switch' || args[0] === 'add') return ''
      if (args[0] === 'diff') { assert.ok(args.includes('--cached')); return state.staged }
      if (args[0] === 'write-tree') return tree
      if (args[0] === 'commit') { state.commits.push(args); state.local = head; return '' }
      if (args[0] === 'push') { state.pushes.push(args); return '' }
    }
    if (cmd === 'gh' && args[0] === 'api') {
      if (args[1] === 'repos/' + DEFAULT_REPOSITORY + '/releases/latest') return JSON.stringify(release)
      const path = args[1].slice(('repos/' + repo + '/').length)
      if (path.startsWith('pulls?')) return JSON.stringify(state.matches)
      if (path === 'git/ref/heads/main') return JSON.stringify({ object: { sha: state.main } })
      if (path === 'pulls') { state.creates.push(args); return JSON.stringify(pr) }
      if (path === 'pulls/7') return JSON.stringify(pr)
      if (path === 'pulls/7/merge') { state.merges.push(args); return JSON.stringify(state.result) }
    }
    assert.fail('Unexpected command ' + cmd + ' ' + args.join(' '))
  }
  state.run = () => publishLLBot({ env, root, call, log: () => {}, wait: async () => { state.waitCount++; state.onWait?.() } })
  state.output = () => readFileSync(output, 'utf8')
  state.lock = () => parseLock(readFileSync(lock, 'utf8'))
  return state
}

test('only a new, verified bot PR is squash-merged with the tested head', async t => {
  const s = fixture(t)
  Object.assign(s.pr, { mergeable: null, mergeable_state: 'unknown' })
  s.onWait = () => Object.assign(s.pr, { mergeable: true, mergeable_state: 'clean' })
  await s.run()
  assert.equal(s.waitCount, 1)
  assert.deepEqual(s.lock(), { repository: DEFAULT_REPOSITORY, asset: DEFAULT_ASSET, tag, sha256: digest })
  assert.deepEqual(s.pushes, [['push', 'origin', 'HEAD:refs/heads/' + branch]])
  assert.ok(s.creates[0].includes('draft=false'))
  assert.equal(s.merges.length, 1)
  assert.ok(s.merges[0].includes('sha=' + head))
  assert.ok(s.merges[0].includes('merge_method=squash'))
  assert.equal(s.output(), 'pr=7\nmerged=true\n')
})

test('only the preflighted automatic branch suppresses duplicate PR runs, never the main commit', async t => {
  const s = fixture(t)
  await s.run()
  assert.equal(s.commits.length, 1)
  assert.match(s.commits[0].join(' '), /\[skip ci\]/)
  assert.doesNotMatch(s.creates[0].join(' '), /\[skip ci\]/)
  assert.ok(s.merges[0].includes('commit_title=chore: update LLBot to ' + tag + ' (#7)'))
  assert.ok(s.merges[0].includes('commit_message=Verified by https://github.com/' + repo + '/actions/runs/42'))
  assert.doesNotMatch(s.merges[0].join(' '), /\[skip ci\]/)
})

test('opt-out preserves draft review, and existing PRs are never merged or reopened', async t => {
  const manual = fixture(t)
  manual.env.LLBOT_AUTO_MERGE = 'false'
  await manual.run()
  assert.ok(manual.creates[0].includes('draft=true'))
  assert.doesNotMatch(manual.commits[0].join(' '), /\[skip ci\]/)
  assert.deepEqual(manual.merges, [])
  assert.equal(manual.output(), 'pr=7\n')
  for (const status of ['open', 'closed']) {
    const s = fixture(t)
    s.matches.push({ ...s.pr, state: status })
    if (status === 'open') await s.run()
    else await assert.rejects(s.run(), /closed without merging/)
    assert.deepEqual([s.commits, s.pushes, s.creates, s.merges], [[], [], [], []])
  }
})

test('untrusted context, stale releases, orphan branches and additional files stop before push', async t => {
  for (const [change, reason] of [
    [s => { s.env.GITHUB_REF = 'refs/heads/other' }, /Only run/],
    [s => { s.env.LLBOT_SHA256 = '' }, /Missing verified/],
    [s => { s.env.LLBOT_TAG = 'v9.1.1' }, /newer/],
    [s => { s.env.LLBOT_TAG = 'v9.0.1' }, /newer/],
    [s => { s.env.LLBOT_TAG = 'v9.1.9' }, /release changed/],
    [s => { s.env.LLBOT_SHA256 = '0'.repeat(64) }, /differs/],
    [s => { s.release.prerelease = true }, /not stable/],
    [s => { s.env.LLBOT_TREE = '0'.repeat(40) }, /tested llbot.lock/],
    [s => { s.staged = 'llbot.lock\nupstream.lock' }, /tested llbot.lock/],
    [s => { s.branch = head }, /already exists/],
    [s => { s.main = head }, /main moved/],
  ]) {
    const s = fixture(t)
    change(s)
    await assert.rejects(s.run(), reason)
    assert.deepEqual([s.pushes, s.creates, s.merges], [[], [], []])
    if (s.main === base) assert.deepEqual(s.commits, [])
  }
})

test('changed, blocked, unverified or non-bot PRs never trigger a merge or Docker release', async t => {
  for (const changes of [
    { head: ref(branch, base) }, { head: ref('other', head) }, { base: ref('main', head) },
    { base: ref('other', base) }, { head: { ...ref(branch, head), repo: { full_name: 'other/repo' } } },
    { user: { login: 'someone' } }, { draft: true }, { state: 'closed' }, { commits: 2 },
    { changed_files: 2 }, { mergeable: false }, { mergeable_state: 'blocked' }, { mergeable_state: 'unstable' },
  ]) {
    const s = fixture(t)
    Object.assign(s.pr, changes)
    await assert.rejects(s.run(), /Left for review|changed when opening PR/)
    assert.deepEqual(s.merges, [])
    assert.doesNotMatch(s.output(), /merged=true/)
  }
  const denied = fixture(t)
  denied.result = { merged: false }
  await assert.rejects(denied.run(), /declined/)
  assert.doesNotMatch(denied.output(), /merged=true/)
})

test('an intervening push to main stops a previously clean lock update', async t => {
  const s = fixture(t)
  s.pr.mergeable = null
  s.onWait = () => { s.pr.mergeable = true; s.main = 'f'.repeat(40) }
  await assert.rejects(s.run(), /Left for review/)
  assert.equal(s.waitCount, 1)
  assert.deepEqual(s.merges, [])
  assert.doesNotMatch(s.output(), /merged=true/)
})
