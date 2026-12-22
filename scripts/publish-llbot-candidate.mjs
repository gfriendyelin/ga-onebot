import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

function call(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
}

export function candidateBranch(tag) {
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) throw new Error('Invalid LLBot release tag')
  return 'sync/llbot-' + tag
}

function note(text) {
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n\n')
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY
  const ref = process.env.GITHUB_REF
  const base = process.env.GITHUB_SHA
  if (repo !== 'gfriendyelin/ga-onebot' || ref !== 'refs/heads/main' || !/^[0-9a-f]{40}$/.test(base)) {
    throw new Error('Only run from GA OneBot main')
  }
  const lock = JSON.parse(readFileSync('llbot.lock', 'utf8'))
  const branch = candidateBranch(lock.tag)
  const owner = repo.split('/')[0]
  const api = (path, ...args) => JSON.parse(call('gh', ['api', 'repos/' + repo + '/' + path, ...args]))
  const matches = api('pulls?state=all&base=main&head=' + encodeURIComponent(owner + ':' + branch))
    .filter(pr => pr.head?.repo?.full_name === repo && pr.head.ref === branch)
  if (matches.length) {
    const existing = matches[0]
    if (existing.state === 'closed' && !existing.merged_at) {
      throw new Error('This release candidate PR was closed without merge. It was left untouched for manual review: ' + existing.html_url)
    }
    note('LLBot 稳定版候选已存在，本次不重复创建：' + existing.html_url)
    return
  }
  if (call('git', ['rev-parse', 'HEAD']) !== base) throw new Error('main moved. Rerun from the latest commit.')
  const changed = call('git', ['diff', '--name-only'])
  if (changed !== 'llbot.lock') throw new Error('Only llbot.lock may be changed in a release candidate')
  const remoteBase = call('git', ['ls-remote', 'origin', 'refs/heads/main']).split(/\s+/)[0]
  if (remoteBase !== base) throw new Error('Remote main moved')
  if (call('git', ['ls-remote', '--heads', 'origin', 'refs/heads/' + branch])) {
    throw new Error('Candidate branch already exists without a matching PR. Review it manually. No force push.')
  }
  call('git', ['switch', '-c', branch])
  call('git', ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'add', 'llbot.lock'])
  call('git', ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-m', 'chore: update LLBot to ' + lock.tag])
  const head = call('git', ['rev-parse', 'HEAD'])
  call('git', ['push', 'origin', 'HEAD:' + branch])
  const url = 'https://github.com/' + repo
  const body = '[LLBot 版本锁](' + url + '/blob/' + head + '/llbot.lock)\n\n' +
    '[本次预检工作流](' + url + '/actions/runs/' + process.env.GITHUB_RUN_ID + ')\n\n' +
    '该 PR 只更新 LLBot 正式 Release 的版本锁和 SHA-256。创建 PR 前已使用该版本运行仓库测试、Compose 校验、Docker 构建和容器烟测，均已通过。请审核本次工作流结果后再合并。'
  call('gh', ['pr', 'create', '--draft', '--title', 'LLBot 稳定版更新 ' + lock.tag, '--head', branch, '--base', 'main', '--body', body])
  const pr = JSON.parse(call('gh', ['pr', 'view', branch, '--json', 'number,url']))
  note(pr.url)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'pr=' + pr.number + '\nsha=' + head + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
