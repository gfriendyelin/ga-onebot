import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { compareTags, DEFAULT_REPOSITORY, lockText, parseLock, verifiedRelease } from './check-llbot-release.mjs'
import { safeToMerge } from './publish-candidate.mjs'

const revision = /^[0-9a-f]{40}$/

export function candidateBranch(tag) {
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) throw new Error('Invalid LLBot release tag')
  return 'sync/llbot-' + tag
}

export async function publishLLBot({
  env = process.env, root = process.cwd(), wait = delay, log = console.log,
  call = (command, args) => execFileSync(command, args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim(),
} = {}) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: base, LLBOT_TAG: tag, LLBOT_SHA256: digest, LLBOT_TREE: tree } = env
  if (repo !== 'gfriendyelin/ga-onebot' || env.GITHUB_REF !== 'refs/heads/main' || !revision.test(base)) {
    throw new Error('Only run from GA OneBot main')
  }
  if (!revision.test(tree) || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('Missing verified LLBot candidate')
  const branch = candidateBranch(tag)
  const auto = env.LLBOT_AUTO_MERGE === 'true'
  const git = (...args) => call('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', ...args])
  const api = (path, ...args) => JSON.parse(call('gh', ['api', 'repos/' + repo + '/' + path, ...args]))
  const note = text => {
    log(text)
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n\n')
  }
  const output = text => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text + '\n')
  }

  // A fresh checkout gets only the validated tag, digest and tree from the read-only build job.
  if (git('rev-parse', 'HEAD') !== base || git('status', '--porcelain')) throw new Error('Expected a clean checkout of main')
  const file = join(root, 'llbot.lock')
  const current = parseLock(readFileSync(file, 'utf8'))
  if (compareTags(tag, current.tag) <= 0) throw new Error('LLBot release must be newer than the current lock')
  const release = JSON.parse(call('gh', ['api', 'repos/' + DEFAULT_REPOSITORY + '/releases/latest']))
  const lock = verifiedRelease(release, digest)
  if (lock.tag !== tag) throw new Error('LLBot release changed during preflight. Rerun the check.')

  const owner = repo.split('/')[0]
  const matches = api('pulls?state=all&base=main&head=' + encodeURIComponent(owner + ':' + branch))
    .filter(pr => pr.head?.repo?.full_name === repo && pr.head.ref === branch)
  if (matches.length) {
    const existing = matches[0]
    if (existing.state === 'closed' && !existing.merged_at) {
      throw new Error('LLBot release was closed without merging. Review it manually: ' + existing.html_url)
    }
    note('该版本已有 PR，保留原记录。' + existing.html_url)
    return
  }
  if (git('ls-remote', '--heads', 'origin', 'refs/heads/' + branch)) {
    throw new Error('Candidate branch already exists without a matching PR. Review it manually. No force push.')
  }

  git('switch', '-c', branch)
  writeFileSync(file, lockText(lock))
  git('add', '--', 'llbot.lock')
  if (git('diff', '--cached', '--name-only') !== 'llbot.lock' || git('write-tree') !== tree) {
    throw new Error('Only the tested llbot.lock change may be published')
  }
  const title = 'chore: update LLBot to ' + tag
  const url = 'https://github.com/' + repo
  const preflight = url + '/actions/runs/' + env.GITHUB_RUN_ID
  // GITHUB_TOKEN-created PR runs require a human to start them. Only the exact
  // lock-only tree tested by release can omit this duplicate on the bot branch.
  git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit', '-m', title, ...(auto ? ['-m', '[skip ci]'] : []))
  const head = git('rev-parse', 'HEAD')
  if (!revision.test(head) || git('rev-parse', 'HEAD^') !== base || git('rev-parse', 'HEAD^{tree}') !== tree) {
    throw new Error('Candidate commit differs from preflight')
  }
  if (api('git/ref/heads/main').object.sha !== base) throw new Error('Remote main moved. Rerun the check.')
  git('push', 'origin', 'HEAD:refs/heads/' + branch)

  const body = '[LLBot 版本锁](' + url + '/blob/' + head + '/llbot.lock) · ' +
    '[预检结果](' + preflight + ')\n\n' +
    '仅更新 LLBot 正式版和 SHA-256。仓库测试、Compose 校验、Docker 构建和容器烟测已通过。' +
    (auto ? '候选提交不重复触发 PR 测试。工作流将复核提交并按仓库规则合并。' : '已关闭 LLBot 自动合并，请人工审核。')
  const created = api('pulls', '--method', 'POST', '-f', 'title=' + title,
    '-f', 'head=' + branch, '-f', 'base=main', '-f', 'body=' + body, '-F', 'draft=' + String(!auto))
  if (!Number.isSafeInteger(created.number) || created.number < 1) throw new Error('Invalid LLBot PR response')
  note(created.html_url)
  output('pr=' + created.number)
  if (!auto) return
  if (created.head?.sha !== head || created.base?.sha !== base) throw new Error('Candidate changed when opening PR')

  // GitHub computes mergeability asynchronously. Never approve a PR or override branch protection.
  const path = 'pulls/' + created.number
  for (let attempt = 0; attempt < 48; attempt++) {
    const pr = api(path)
    if (pr.head?.sha !== head || pr.base?.sha !== base || pr.draft || pr.state !== 'open') break
    if (pr.mergeable === null || ['unknown', 'unstable'].includes(pr.mergeable_state)) {
      await wait(5000)
      continue
    }
    if (!safeToMerge(pr, repo, head, base, branch) || pr.changed_files !== 1 || pr.commits !== 1) break
    if (api('git/ref/heads/main').object.sha !== base) break
    // Keep the branch-only skip instruction out of the squash commit on main.
    const result = api(path + '/merge', '--method', 'PUT', '-f', 'merge_method=squash', '-f', 'sha=' + head,
      '-f', 'commit_title=' + title + ' (#' + created.number + ')', '-f', 'commit_message=Verified by ' + preflight)
    if (!result.merged || !revision.test(result.sha)) throw new Error('GitHub declined the LLBot merge')
    note('LLBot ' + tag + ' 已合并。' + result.sha)
    output('merged=true')
    return
  }
  throw new Error('LLBot PR changed or was not clean. Left for review: ' + created.html_url)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await publishLLBot()
