import { test } from 'node:test'
import assert from 'node:assert/strict'
import { safeToMerge, getBranch } from '../scripts/publish-candidate.mjs'

const repo = 'gfriendyelin/ga-onebot'
const branch = getBranch('a'.repeat(40))
const main = 'b'.repeat(40), candidate = 'c'.repeat(40)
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
  assert.throws(() => getBranch('refs/heads/main'))
  assert.equal(branch, 'sync/ntqq-' + 'a'.repeat(40))
})
