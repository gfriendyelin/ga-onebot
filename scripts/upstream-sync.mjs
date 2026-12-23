import { spawnSync } from 'node:child_process'
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const SOURCE = 'https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol'
const REPORT = 'docs/qsign-integration/UPSTREAM_CANDIDATE.md'
const sha = /^[0-9a-f]{40}$/
const owned = /^src\/qqProtocol\/direct-lib\/(?:qsign\/|signing\/|profiles\/qsign-linux\.ts$)/i
const business = /^src\/(?:universal\/(?:message|utils)|ntqqapi\/helper\/(?:messageBuilding|messageParsing|forwardReference))\.ts$/
const boundary = /(?:sign|token|auth|esk\b|\bsa\b|native|session|channel|login|register|sso|profile|sendPacket|sendCommand|direct-lib|qqProtocol|process|global|eval|fetch|require|import|export|https?:|child_process|constructor|prototype)/i
const safePath = /^(?:[\w.-]+\/)*[\w.-]+$/
const valid = path => safePath.test(path) && !path.split('/').some(p => ['.', '..', '.git'].includes(p.toLowerCase()))
const normalize = text => text.replaceAll('\r\n', '\n')

function run(cwd, args, allowConflict = false) {
  const p = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' } })
  if (p.error || (p.status !== 0 && !(allowConflict && p.status > 0 && p.status < 128))) {
    throw new Error('Git ' + args[0] + ' failed. Sync stopped. ' + (p.error?.message ?? p.status))
  }
  return p
}
const git = (cwd, ...args) => run(cwd, args).stdout
const paths = raw => raw.split('\0').filter(Boolean)
function entries(repo, ref) {
  const tree = new Map()
  for (const line of paths(git(repo, 'ls-tree', '-r', '-z', ref))) {
    const i = line.indexOf('\t')
    const [mode, , id] = line.slice(0, i).split(' ')
    tree.set(line.slice(i + 1), { mode, id })
  }
  return tree
}

// No side is discarded. Temp names never contain upstream-controlled paths.
function mergeText(local, base, next) {
  const temp = mkdtempSync(join(tmpdir(), 'ga-merge-'))
  try {
    for (const [file, text] of Object.entries({ local, base, next })) {
      if (/[\0\ufffd]/.test(text)) return null
      writeFileSync(join(temp, file), normalize(text))
    }
    const p = run(temp, ['merge-file', '-p', 'local', 'base', 'next'], true)
    return p.status === 0 ? p.stdout : null
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function changes(diff) {
  return diff.split('\n').filter(l => /^[+-]/.test(l) && !/^(?:\+\+\+ b\/|--- a\/)/.test(l))
}
function hints(diff) {
  const symbols = new Set()
  for (const line of diff.split('\n')) {
    if (!/^(@@|[+-])/.test(line)) continue
    for (const match of line.matchAll(/(?:function\s+|class\s+|interface\s+|type\s+|const\s+)([A-Za-z_]\w*)|([A-Za-z_]\w*(?:\.\w+){0,3})\s*\(/g)) {
      const name = match[1] || match[2]
      if (!['if','for','while','switch','return','catch'].includes(name)) symbols.add(name.slice(0, 60))
    }
    if (symbols.size >= 8) break
  }
  return [...symbols].slice(0, 8).join(', ') || '—'
}

function classify(path, diff, before, after, read) {
  if (!before || !after) return '增删或改名'
  if (before.mode !== '100644' || after.mode !== '100644') return '文件类型或权限'
  if (before.id === after.id) return '中间提交触及'
  if (/^(README(?:\.[\w-]+)?\.md|docs\/[\w./-]+\.md)$/.test(path)) return ''
  if (path === 'src/ntqqapi/helper/face_config.json') {
    try {
      const data = JSON.parse(read(after))
      if (Object.keys(data).sort().join(',') === 'emoji,sysface' &&
          [data.sysface,data.emoji].every(list => Array.isArray(list) && list.length > 0 &&
            list.every(item => item && typeof item === 'object' && !Array.isArray(item) &&
              Object.keys(item).every(key => /^\w+$/.test(key) && !['__proto__','prototype','constructor'].includes(key) &&
                ['string','number','boolean'].includes(typeof item[key]))))) return ''
    } catch { /* Malformed business data must be reviewed. */ }
    return '表情数据结构异常'
  }
  if (business.test(path)) {
    const lines = changes(diff)
    if (lines.length && !lines.some(l => boundary.test(l))) return ''
    return '业务文件涉及权限、调用或依赖'
  }
  if (/^(src\/(?:qqProtocol|native|client)\/|native\/|src\/(?:index|settings|.*Routes)\.|package(?:-lock)?\.json)/.test(path)) return '协议、配置、Native 或依赖'
  return '未列入普通范围'
}

// The checkout and upstream object store are separate. Never check out or execute upstream in this step.
export function plan(root, upstream, target = 'HEAD') {
  const base = readFileSync(join(root, 'upstream.lock'), 'utf8').trim()
  if (!sha.test(base) || !(target === 'HEAD' || sha.test(target))) throw new Error('Invalid revision')
  const head = git(upstream, 'rev-parse', '--verify', target + '^{commit}').trim()
  if (!sha.test(head)) throw new Error('Invalid upstream commit')
  git(upstream, 'merge-base', '--is-ancestor', base, head)
  const result = { base, head, lane: 'current', edits: new Map(), rows: [], eligible: false }
  if (base === head) return result

  const oldTree = entries(upstream, base)
  const newTree = entries(upstream, head)
  const overlay = paths(git(root, 'ls-files', '-z', 'plugin/')).map(p => p.slice(7))
  const local = new Map(overlay.map(p => [p.toLowerCase(), p]))
  const read = item => git(upstream, 'cat-file', 'blob', item.id)
  const range = base + '..' + head
  const history = paths(git(upstream, 'log', '-m', '--format=', '--no-renames', '--name-only', '-z', range))
  const final = paths(git(upstream, 'diff', '--no-renames', '--name-only', '-z', base, head))
  const touched = [...new Set([...history, ...final])].sort()
  let conflict = false
  for (const path of touched) {
    if (!valid(path)) throw new Error('Unsupported upstream path. Inspect the complete commit range manually.')
    const before = oldTree.get(path), after = newTree.get(path)
    const ours = local.get(path.toLowerCase())
    const diff = /\.[cm]?[jt]sx?$/.test(path)
      ? git(upstream, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', base, head, '--', path) : ''
    let reason = classify(path, diff, before, after, read)
    let blocked = false
    const collision = overlay.some(file => file.toLowerCase().startsWith(path.toLowerCase() + '/') ||
      path.toLowerCase().startsWith(file.toLowerCase() + '/'))
    if (collision || (after && ['120000','160000'].includes(after.mode))) {
      reason = '目录冲突、符号链接或子模块'
      blocked = true
    } else if (owned.test(path)) {
      reason = '本地 Provider 保留区'
      blocked = true
    } else if (ours) {
      reason = '覆盖文件三方合并'
      if (!after || ours !== path || (before && before.mode !== '100644') || after.mode !== '100644') {
        blocked = true
      } else if (!before) {
        // An upstream addition may already have been cherry-picked into our overlay.
        // Accept only identical regular text files; all other add/add cases stay blocked.
        const file = join(root, 'plugin', path)
        const index = git(root, 'ls-files', '--stage', '-z', '--', 'plugin/' + path)
        if (overlay.filter(file => file.toLowerCase() === path.toLowerCase()).length !== 1 ||
            !/^100644 [0-9a-f]{40} 0\t/.test(index) || !lstatSync(file).isFile()) {
          blocked = true
        } else {
          const content = normalize(readFileSync(file, 'utf8'))
          const next = normalize(read(after))
          if (/[\0\ufffd]/.test(content + next) || content !== next) blocked = true
          else reason = '新增覆盖文件已包含，内容一致，需人工审核'
        }
      } else {
        const content = normalize(readFileSync(join(root, 'plugin', path), 'utf8'))
        const merged = mergeText(content, read(before), read(after))
        if (merged === null) blocked = true
        else if (merged !== content) result.edits.set('plugin/' + path, merged)
      }
    }
    if (blocked) conflict = true
    result.rows.push({ path, reason, blocked, symbols: hints(diff) })
  }
  result.lane = conflict ? 'conflict' : !touched.length || result.rows.some(row => row.reason) ? 'review' : 'ordinary'
  // Even an ordinary TypeScript patch needs a human. Only data/docs can enter unattended merging.
  result.eligible = result.lane === 'ordinary' && touched.every(p => !business.test(p))
  if (conflict) result.edits.clear()
  else result.edits.set('upstream.lock', head + '\n')
  return result
}

export function report(result) {
  const { base, head, lane, rows, edits, eligible } = result
  const lines = ['# NTQQ 上游检查', '', '结果：' + lane, '',
    '[查看完整差异](' + SOURCE + '/compare/' + base + '...' + head + ')',
    '', '基线 ' + base, '', '目标 ' + head, '',
    '本次涉及 ' + rows.length + ' 个路径。' + (eligible ? '允许进入普通资料合并检查。' : '禁止自动合并。')]
  if (lane === 'conflict') lines.push('', '**暂停。仅保留报告，基线和覆盖文件均未改动。请勿直接合并此分支。**')
  if (lane === 'current') return lines.join('\n') + '\n'
  lines.push('', '整批检查，包含中间提交。函数和调用名取自差异行及上下文，仅作为审查线索。', '',
    '| 路径 | 判断 | 符号或调用 |', '| --- | --- | --- |')
  for (const row of rows) {
    lines.push('| `' + row.path + '` | ' + (row.blocked ? '**冲突** ' : '') + (row.reason || '普通') +
      (edits.has('plugin/' + row.path) ? '，已合入候选' : '') + ' | ' + row.symbols + ' |')
  }
  return lines.join('\n') + '\n'
}

export function prepare(root, upstream, apply) {
  const result = plan(root, upstream)
  const body = report(result)
  if (apply && result.lane !== 'current') {
    if (git(root, 'status', '--porcelain').trim()) throw new Error('A clean checkout is required')
    const files = new Map([...result.edits, [REPORT, body]])
    for (const [file, value] of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), value)
    }
    git(root, 'add', '--', ...files.keys())
  }
  return { result, body }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/upstream-sync.mjs <upstream.git> [--stage]')
  const { result, body } = prepare(process.cwd(), resolve(process.argv[2]), process.argv[3] === '--stage')
  console.log(body)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    'lane=' + result.lane + '\nhead=' + result.head + '\neligible=' + result.eligible + '\n')
}
