import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { plan, prepare, report } from '../scripts/upstream-sync.mjs'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
function put(root, name, value) {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
}
function commit(dir) {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'fixture')
  return git(dir, 'rev-parse', 'HEAD')
}

const entry = 'src/index.ts'
const provider = 'src/qqProtocol/direct-lib/qsign/provider.ts'
const business = 'src/universal/message.ts'
const cmd = 'src/qqProtocol/direct-lib/cmd.ts'
const json = 'src/ntqqapi/helper/face_config.json'
const original = 'first\n2\n3\n4\n5\nlast\n'
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'ga-sync-test-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'ga'), source = join(temp, 'source')
  for (const dir of [root,source]) {
    mkdirSync(dir)
    git(dir, 'init', '-q')
    git(dir, 'config', 'core.autocrlf', 'false')
    git(dir, 'config', 'user.name', 'Test')
    git(dir, 'config', 'user.email', 'fixture@example.invalid')
    git(dir, 'config', 'commit.gpgsign', 'false')
  }
  put(source, 'README.md', 'v1\n')
  put(source, business, 'const size = 1\n')
  put(source, cmd, 'function handler() { return 1 }\n')
  put(source, entry, original)
  put(source, json, '{"sysface":[{"id":1}],"emoji":[{"id":2}]}')
  const base = commit(source)
  put(root, 'upstream.lock', base + '\n')
  put(root, 'plugin/' + entry, original.replace('first', 'local'))
  put(root, 'plugin/' + provider, 'ours\n')
  commit(root)
  const edit = (name,value) => put(source,name,value)
  return { source, root, base, edit, compute: () => { commit(source); return plan(root, source) } }
}

test('no update changes nothing, including in stage mode', t => {
  const { root, source } = fixture(t)
  assert.equal(prepare(root, source, true).result.lane, 'current')
  assert.equal(git(root, 'status', '--porcelain'), '')
})
test('ordinary business creates a candidate but never merges executable code automatically', t => {
  const { edit, compute } = fixture(t)
  edit(business, 'const size = 2\n')
  const result = compute()
  assert.equal(result.lane, 'ordinary')
  assert.equal(result.eligible, false)
  assert.equal(result.edits.get('upstream.lock'), result.head + '\n')
})
test('only isolated, valid low risk data and documentation can pass the opt-in gate', t => {
  const { root, source, edit } = fixture(t)
  edit('README.md', 'v2\n')
  edit(json, '{"sysface":[{"id":3}],"emoji":[{"id":4}]}')
  const head = commit(source)
  const { result } = prepare(root, source, true)
  assert.equal(result.eligible, true)
  assert.equal(readFileSync(join(root, 'upstream.lock'), 'utf8').trim(), head)
  assert.deepEqual(git(root, 'diff', '--cached', '--name-only').split('\n'),
    ['docs/qsign-integration/UPSTREAM_CANDIDATE.md', 'upstream.lock'])
})
test('mixed updates and indirect sensitive calls need review without a text conflict', t => {
  const { edit, compute } = fixture(t)
  edit(business, 'const size = sendPacket()\n')
  edit(cmd, 'function handler() { return acquireSignToken() }\n')
  edit('README.md', 'v2')
  const result = compute()
  assert.equal(result.lane, 'review')
  assert.match(report(result), /acquireSignToken/)
  assert.match(result.rows.find(r => r.path === business).reason, /依赖/)
  assert.equal(result.eligible, false)
})
test('sensitive changes reverted inside the range still require review', t => {
  const { edit, source, compute } = fixture(t)
  edit(cmd, 'changed\n')
  commit(source)
  edit(cmd, 'function handler() { return 1 }\n')
  edit('README.md', 'v2')
  assert.equal(compute().lane, 'review')
})
test('non-overlapping edits preserve both sides but require review', t => {
  const { edit, compute } = fixture(t)
  edit(entry, original.replace('last', 'upstream'))
  const result = compute()
  assert.equal(result.lane, 'review')
  assert.equal(result.edits.get('plugin/' + entry), 'local\n2\n3\n4\n5\nupstream\n')
})
for (const [name, content] of [['LF', 'same\n'], ['CRLF', 'same\r\n']]) {
  test('an identical upstream addition already in the overlay needs review (' + name + ')', t => {
    const { root, source, base, edit, compute } = fixture(t)
    const added = 'src/universal/event/notice.ts'
    put(root, 'plugin/' + added, content)
    commit(root)
    edit(added, 'same\n')
    const result = compute()
    assert.equal(result.lane, 'review')
    assert.equal(result.eligible, false)
    assert.equal(result.rows.find(row => row.path === added).blocked, false)
    assert.match(result.rows.find(row => row.path === added).reason, /新增覆盖文件已包含/)
    assert.deepEqual([...result.edits], [['upstream.lock', result.head + '\n']])
    assert.equal(readFileSync(join(root, 'plugin', added), 'utf8'), content)
    assert.equal(readFileSync(join(root, 'upstream.lock'), 'utf8').trim(), base)
    assert.equal(git(root, 'status', '--porcelain'), '')
    assert.equal(git(source, 'rev-parse', 'HEAD'), result.head)
  })
}

test('different add/add contents still stage only a conflict report', t => {
  const { root, source, base, edit } = fixture(t)
  const added = 'src/universal/event/notice.ts'
  put(root, 'plugin/' + added, 'local\n')
  commit(root)
  edit(added, 'upstream\n')
  commit(source)
  const { result } = prepare(root, source, true)
  assert.equal(result.lane, 'conflict')
  assert.equal(result.edits.size, 0)
  assert.equal(result.rows.find(row => row.path === added).blocked, true)
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'docs/qsign-integration/UPSTREAM_CANDIDATE.md')
  assert.equal(readFileSync(join(root, 'plugin', added), 'utf8'), 'local\n')
  assert.equal(readFileSync(join(root, 'upstream.lock'), 'utf8').trim(), base)
})

for (const [name, content] of [['NUL', Buffer.from([0x61, 0x00, 0x0a])], ['invalid UTF-8', Buffer.from([0xff, 0x0a])]]) {
  test('identical additions containing ' + name + ' remain blocked', t => {
    const { root, edit, compute } = fixture(t)
    const added = 'src/data.bin'
    put(root, 'plugin/' + added, content)
    commit(root)
    edit(added, content)
    const result = compute()
    assert.equal(result.lane, 'conflict')
    assert.equal(result.rows.find(row => row.path === added).blocked, true)
    assert.equal(result.edits.size, 0)
  })
}

test('identical additions with different path casing remain blocked', t => {
  const { root, edit, compute } = fixture(t)
  put(root, 'plugin/src/New.ts', 'same\n')
  commit(root)
  edit('src/new.ts', 'same\n')
  assert.equal(compute().lane, 'conflict')
})

test('duplicate overlay paths differing only in case remain blocked', t => {
  const { root, edit, compute } = fixture(t)
  const added = 'src/new.ts', file = 'plugin/' + added
  put(root, file, 'same\n')
  commit(root)
  git(root, 'config', 'core.ignorecase', 'false')
  const blob = git(root, 'rev-parse', 'HEAD:' + file)
  // Construct both index paths even on a case-insensitive Windows filesystem.
  git(root, 'update-index', '--add', '--cacheinfo', '100644,' + blob + ',plugin/src/New.ts')
  edit(added, 'same\n')
  const result = compute()
  assert.equal(result.lane, 'conflict')
  assert.equal(result.rows.find(row => row.path === added).blocked, true)
})

for (const side of ['source', 'root']) {
  test('identical additions with executable mode on ' + side + ' remain blocked', t => {
    const f = fixture(t)
    const added = 'src/new.ts'
    put(f.root, 'plugin/' + added, 'same\n')
    commit(f.root)
    f.edit(added, 'same\n')
    const dir = f[side], file = (side === 'root' ? 'plugin/' : '') + added
    git(dir, 'config', 'core.filemode', 'false')
    git(dir, 'add', '--', file)
    git(dir, 'update-index', '--chmod=+x', '--', file)
    const result = f.compute()
    assert.equal(result.lane, 'conflict')
    assert.equal(result.rows.find(row => row.path === added).blocked, true)
  })
}

test('a local symlink index entry cannot qualify as an identical addition', t => {
  const { root, edit, compute } = fixture(t)
  const added = 'src/new.ts', file = 'plugin/' + added
  put(root, file, 'same\n')
  commit(root)
  const blob = git(root, 'rev-parse', 'HEAD:' + file)
  // Also covers Windows checkouts that materialize symlink blobs as ordinary files.
  git(root, 'update-index', '--cacheinfo', '120000,' + blob + ',' + file)
  edit(added, 'same\n')
  assert.equal(compute().lane, 'conflict')
})

test('a local working-tree symlink cannot qualify as an identical addition', t => {
  const { root, edit, compute } = fixture(t)
  const added = 'src/new.ts', file = join(root, 'plugin', added)
  put(root, 'plugin/' + added, 'same\n')
  put(root, 'target.txt', 'same\n')
  commit(root)
  rmSync(file)
  try {
    symlinkSync(join(root, 'target.txt'), file, 'file')
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('Creating file symlinks is not permitted')
    throw error
  }
  edit(added, 'same\n')
  assert.equal(compute().lane, 'conflict')
})

test('upstream deletion of a local overlay remains blocked', t => {
  const { root, source, base, compute } = fixture(t)
  git(source, 'rm', '--', entry)
  const result = compute()
  assert.equal(result.lane, 'conflict')
  assert.equal(result.edits.size, 0)
  assert.equal(readFileSync(join(root, 'upstream.lock'), 'utf8').trim(), base)
})

test('a real conflict stages a report alone and never advances the pin', t => {
  const { root, source, base, edit } = fixture(t)
  edit(entry, original.replace('first', 'upstream'))
  commit(source)
  const { result, body } = prepare(root, source, true)
  assert.equal(result.lane, 'conflict')
  assert.equal(result.edits.size, 0)
  assert.match(body, /冲突/)
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'docs/qsign-integration/UPSTREAM_CANDIDATE.md')
  assert.equal(readFileSync(join(root, 'upstream.lock'), 'utf8').trim(), base)
})
test('upstream cannot add its own Provider or replace our adapters', t => {
  const { edit, compute } = fixture(t)
  edit(provider, 'ours\n')
  edit('src/qqProtocol/direct-lib/signing/new.ts', 'upstream\n')
  const result = compute()
  assert.equal(result.lane, 'conflict')
  assert.equal(result.rows.find(row => row.path === provider).blocked, true)
  assert.match(result.rows.find(row => row.path === provider).reason, /Provider 保留区/)
})
test('a file cannot replace a parent directory of the local Provider', t => {
  const { edit, compute } = fixture(t)
  edit('src/qqProtocol/direct-lib/qsign', 'collision\n')
  assert.equal(compute().lane, 'conflict')
})
test('staging never overwrites uncommitted local changes', t => {
  const { root, edit, source } = fixture(t)
  edit('README.md', 'v2')
  commit(source)
  put(root, 'plugin/' + entry, 'pending edits')
  assert.throws(() => prepare(root, source, true), /clean checkout/)
  assert.equal(readFileSync(join(root, 'plugin', entry), 'utf8'), 'pending edits')
})
test('renames of modified files never silently recreate deleted upstream paths', t => {
  const { source, compute } = fixture(t)
  git(source, 'mv', entry, 'src/entry.ts')
  assert.equal(compute().lane, 'conflict')
})
test('unknown additions, malformed data and dependency edits fail closed', t => {
  const { edit, compute } = fixture(t)
  edit('src/unknown.ts', 'new call\n')
  edit(json, '{')
  edit('package-lock.json', '{}')
  const result = compute()
  assert.equal(result.lane, 'review')
  assert.ok(result.rows.every(row => row.reason))
})
test('divergent history and invalid pins fail before staging', t => {
  const { root, source, edit, base } = fixture(t)
  edit('README.md', 'v2')
  put(root, 'upstream.lock', commit(source))
  assert.throws(() => plan(root,source,base), /merge-base/)
  put(root, 'upstream.lock', 'HEAD')
  assert.throws(() => plan(root,source), /Invalid revision/)
})
