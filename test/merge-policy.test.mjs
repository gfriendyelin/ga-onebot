import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { safeToMerge, getBranch, isCandidatePullRequest, publishCandidate } from '../scripts/publish-candidate.mjs'

const repo = 'gfriendyelin/ga-onebot'
const upstream = 'a'.repeat(40)
const main = 'b'.repeat(40), candidate = 'c'.repeat(40)
const branch = getBranch(upstream, main)
const ref = (ref, sha) => ({ repo: { full_name: repo }, ref, sha })
const pr = { user: { login: 'github-actions[bot]' }, draft: false, state: 'open',
  base: ref('main', main), head: ref(branch, candidate), mergeable: true, mergeable_state: 'clean' }
const allowed = changes => safeToMerge({ ...pr, ...changes }, repo, candidate, main, branch)
test('only the verified bot PR on the original base and head passes', () => {
  assert.equal(allowed({}), true)
  for (const change of [{ state: 'closed' }, { draft: true }, { mergeable: null }, { mergeable_state: 'blocked' },
    { base: ref('main', 'moved') }, { head: ref(branch, 'edited') }, { user: { login: 'other' } },
    { head: { ...pr.head, repo: { full_name: 'fork/project' } } }, { head: ref('unrelated', candidate) }]) {
    assert.equal(allowed(change), false)
  }
})
test('branch names cannot be supplied by upstream', () => {
  assert.throws(() => getBranch('refs/heads/main', main))
  assert.throws(() => getBranch(upstream, 'refs/heads/main'))
  assert.throws(() => getBranch(upstream))
  assert.equal(branch, 'sync/ntqq-' + upstream + '-' + main)
  assert.notEqual(getBranch(upstream, 'd'.repeat(40)), branch)
})

test('upstream PR records match legacy and every exact base-qualified branch', () => {
  const legacy = 'sync/ntqq-' + upstream
  for (const head of [legacy, branch, getBranch(upstream, 'd'.repeat(40))]) {
    for (const state of ['open', 'closed']) {
      assert.equal(isCandidatePullRequest({ ...pr, state, head: ref(head, candidate) }, repo, upstream), true)
    }
  }
  for (const change of [
    { head: ref(legacy + '-short', candidate) },
    { head: ref(branch + '-extra', candidate) },
    { head: ref(getBranch('e'.repeat(40), main), candidate) },
    { head: { ...pr.head, repo: { full_name: 'fork/project' } } },
    { head: { ...pr.head, repo: null } },
    { base: ref('other', main) },
    { base: { ...pr.base, repo: { full_name: 'fork/project' } } },
  ]) assert.equal(isCandidatePullRequest({ ...pr, ...change }, repo, upstream), false)
})

function publication(t) {
  const temp = mkdtempSync(join(tmpdir(), 'ga-publish-test-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const state = { main, checkout: main, tree: 'tree', refs: new Map(), pages: [[]],
    failCreate: false, commits: 0, calls: [] }
  const environment = (base = main) => {
    state.main = state.checkout = base
    const output = join(temp, base + '.output'), summary = join(temp, base + '.summary')
    writeFileSync(output, '')
    writeFileSync(summary, '')
    return { GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_SHA: base,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_RUN_ID: '42',
      UPSTREAM_HEAD: upstream, LANE: 'review' }
  }
  const call = (command, input) => {
    state.calls.push([command, [...input]])
    let args = [...input]
    if (command === 'git') {
      while (args[0] === '-c') args = args.slice(2)
      if (args[0] === 'rev-parse') {
        if (args[1] === 'HEAD') return state.checkout
        if (args[1] === 'FETCH_HEAD^{tree}') return state.fetched.tree
        if (args[1] === 'FETCH_HEAD^') return state.fetched.parent
        if (args[1] === 'FETCH_HEAD') return state.fetched.sha
      }
      if (args[0] === 'write-tree') return state.tree
      if (args[0] === 'ls-remote') {
        const ref = args.at(-1), found = state.refs.get(ref)
        return found ? found.sha + '\t' + ref : ''
      }
      if (args[0] === 'fetch') {
        state.fetched = state.refs.get(args.at(-1))
        assert.ok(state.fetched)
        return ''
      }
      if (args[0] === 'commit') {
        const sha = (++state.commits).toString(16).padStart(40, '0')
        state.pending = { parent: state.checkout, tree: state.tree, sha }
        state.checkout = sha
        return ''
      }
      if (args[0] === 'push') {
        assert.equal(args.length, 3, 'push must not receive force options')
        assert.equal(args[1], 'origin')
        assert.ok(args[2].startsWith('HEAD:refs/heads/'))
        const ref = args[2].slice('HEAD:'.length)
        assert.equal(state.refs.has(ref), false, 'published branches are never overwritten')
        state.refs.set(ref, { ...state.pending })
        return ''
      }
    } else if (command === 'gh' && args[0] === 'api') {
      const path = args[1].slice(('repos/' + repo + '/').length)
      if (path.startsWith('pulls?')) {
        assert.match(path, /state=all&base=main&per_page=100$/)
        assert.ok(args.includes('--paginate'))
        assert.ok(args.includes('--slurp'))
        return JSON.stringify(state.pages)
      }
      if (path === 'git/ref/heads/main') return JSON.stringify({ object: { sha: state.main } })
      if (path === 'pulls') {
        if (state.failCreate) throw new Error('PR creation failed')
        const head = args.find(arg => arg.startsWith('head=')).slice(5)
        assert.ok(state.refs.has('refs/heads/' + head))
        return JSON.stringify({ number: 7, html_url: 'https://github.com/' + repo + '/pull/7' })
      }
    }
    assert.fail('Unexpected command: ' + command + ' ' + args.join(' '))
  }
  const run = env => publishCandidate('propose', env, call)
  return { state, environment, run }
}

test('a pushed orphan is retained and PR creation recovers after main advances', t => {
  const { state, environment, run } = publication(t)
  state.failCreate = true
  const first = environment()
  assert.throws(() => run(first), /PR creation failed/)
  const oldRef = 'refs/heads/' + branch
  const oldCommit = { ...state.refs.get(oldRef) }
  assert.equal(oldCommit.parent, main)
  assert.equal(readFileSync(first.GITHUB_OUTPUT, 'utf8'), '')

  state.failCreate = false
  const next = environment('d'.repeat(40))
  run(next)
  const newBranch = getBranch(upstream, next.GITHUB_SHA)
  assert.equal(state.refs.size, 2)
  assert.deepEqual(state.refs.get(oldRef), oldCommit)
  assert.equal(state.refs.get('refs/heads/' + newBranch).parent, next.GITHUB_SHA)
  assert.match(readFileSync(next.GITHUB_OUTPUT, 'utf8'), /^pr=7\nsha=[0-9a-f]{40}\n$/)
})

test('a legacy orphan is preserved while a new base-qualified candidate is published', t => {
  const { state, environment, run } = publication(t)
  const legacyRef = 'refs/heads/sync/ntqq-' + upstream
  const oldCommit = { parent: 'd'.repeat(40), tree: 'old report', sha: candidate }
  state.refs.set(legacyRef, oldCommit)
  run(environment())
  assert.equal(state.refs.size, 2)
  assert.deepEqual(state.refs.get(legacyRef), oldCommit)
  assert.ok(state.refs.has('refs/heads/' + branch))
})

for (const oldBranch of ['sync/ntqq-' + upstream, getBranch(upstream, 'd'.repeat(40))]) {
  test('a closed PR on a later page prevents reopening ' + oldBranch, t => {
    const { state, environment, run } = publication(t)
    state.pages = [[{ ...pr, head: ref('unrelated', candidate) }],
      [{ ...pr, state: 'closed', head: ref(oldBranch, candidate), html_url: 'closed-record' }]]
    const env = environment()
    run(env)
    assert.equal(state.refs.size, 0)
    assert.equal(state.commits, 0)
    assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), '')
    assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'), /closed-record/)
    assert.equal(state.calls.filter(([cmd]) => cmd === 'gh').length, 1)
  })
}

for (const mismatch of [{ tree: 'different' }, { parent: 'd'.repeat(40) }]) {
  test('an existing current candidate with differing ' + Object.keys(mismatch)[0] + ' remains blocked', t => {
    const { state, environment, run } = publication(t)
    const ref = 'refs/heads/' + branch
    const existing = { parent: main, tree: state.tree, sha: candidate, ...mismatch }
    state.refs.set(ref, existing)
    assert.throws(() => run(environment()), /Existing candidate differs/)
    assert.equal(state.refs.size, 1)
    assert.deepEqual(state.refs.get(ref), existing)
    assert.equal(state.commits, 0)
  })
}

test('reusing a matching candidate cannot make it eligible for automatic merge', t => {
  const { state, environment, run } = publication(t)
  state.refs.set('refs/heads/' + branch, { parent: main, tree: state.tree, sha: candidate })
  const env = { ...environment(), LANE: 'ordinary' }
  run(env)
  assert.equal(state.commits, 0)
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), '')
})
