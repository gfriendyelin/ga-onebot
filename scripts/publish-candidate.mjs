import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function safeToMerge(pr, repo, head, base, branch) {
  return pr.state === 'open' && pr.draft === false &&
    pr.user?.login === 'github-actions[bot]' &&
    pr.base?.repo?.full_name === repo && pr.head?.repo?.full_name === repo &&
    pr.base.ref === 'main' && pr.base.sha === base &&
    pr.head.ref === branch && pr.head.sha === head &&
    pr.mergeable === true && pr.mergeable_state === 'clean'
}

export function getBranch(head, base) {
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error('Invalid upstream revision')
  if (!/^[0-9a-f]{40}$/.test(base)) throw new Error('Invalid local base revision')
  return 'sync/ntqq-' + head + '-' + base
}

export function isCandidatePullRequest(pr, repo, head) {
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error('Invalid upstream revision')
  const legacy = 'sync/ntqq-' + head
  const branch = pr.head?.ref
  return pr.base?.repo?.full_name === repo && pr.base.ref === 'main' &&
    pr.head?.repo?.full_name === repo && typeof branch === 'string' &&
    (branch === legacy || (branch.startsWith(legacy + '-') &&
      /^[0-9a-f]{40}$/.test(branch.slice(legacy.length + 1))))
}

export function publishCandidate(mode, env = process.env, call = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore','pipe','inherit'] }).trim()) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: base, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
    UPSTREAM_HEAD, LANE, PR, EXPECTED_SHA } = env
  if (repo !== 'gfriendyelin/ga-onebot' || env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Only run from GA OneBot main')
  }
  const branch = getBranch(UPSTREAM_HEAD, base)
  const git = (...args) => call('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', ...args])
  const api = (path, ...args) => JSON.parse(call('gh', ['api', 'repos/' + repo + '/' + path, ...args]))
  const note = text => { console.log(text); appendFileSync(summary, text + '\n\n') }
  if (mode === 'merge') {
    if (LANE !== 'ordinary' || env.ELIGIBLE !== 'true' ||
        !/^[1-9]\d*$/.test(PR) || !/^[0-9a-f]{40}$/.test(EXPECTED_SHA)) throw new Error('Invalid merge request')
    const pr = api('pulls/' + PR)
    if (!safeToMerge(pr, repo, EXPECTED_SHA, base, branch)) {
      note('合并条件不满足，保留 PR 待复核。')
      return
    }
    const result = api('pulls/' + PR + '/merge', '--method', 'PUT', '-f', 'merge_method=squash', '-f', 'sha=' + EXPECTED_SHA)
    if (!result.merged) throw new Error('GitHub declined this merge')
    note('普通资料已合并：' + result.sha)
    call('gh', ['workflow','run','docker.yml','--repo',repo,'--ref','main'])
    return
  }
  if (mode !== 'propose' || !['conflict','review','ordinary'].includes(LANE) || git('rev-parse','HEAD') !== base) {
    throw new Error('Invalid proposal context')
  }

  // A closed PR rejects the upstream target across all local bases, including legacy names.
  const matches = api('pulls?state=all&base=main&per_page=100', '--paginate', '--slurp')
    .flat().filter(p => isCandidatePullRequest(p, repo, UPSTREAM_HEAD))
  if (matches.length) {
    note('该目标已有记录，本次不重复推送或重开。' + matches[0].html_url)
    return
  }
  if (api('git/ref/heads/main').object.sha !== base) throw new Error('main moved. Rerun from the latest commit.')
  const kind = { ordinary:'普通更新', review:'需人工审核', conflict:'冲突暂停' }[LANE]
  const title = 'NTQQ ' + kind + ' ' + UPSTREAM_HEAD.slice(0,12)
  const ref = 'refs/heads/' + branch
  let head
  const existing = git('ls-remote', '--heads', 'origin', ref)
  if (existing) {
    git('fetch', '--no-tags', 'origin', ref)
    if (git('rev-parse','FETCH_HEAD^{tree}') !== git('write-tree') || git('rev-parse','FETCH_HEAD^') !== base) {
      throw new Error('Existing candidate differs. Review it manually. No force push.')
    }
    head = git('rev-parse','FETCH_HEAD')
  } else {
    git('-c','user.name=github-actions[bot]', '-c','user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit','-m',title)
    head = git('rev-parse','HEAD')
    git('push','origin','HEAD:' + ref)
  }
  const url = 'https://github.com/' + repo
  note('[候选分支与差异](' + url + '/compare/main...' + branch + '?expand=1)')
  const body = '[上游差异、冲突及调用线索](' + url + '/blob/' + head +
    '/docs/qsign-integration/UPSTREAM_CANDIDATE.md)\n\n[本次检查](' + url + '/actions/runs/' + env.GITHUB_RUN_ID +
    ')\n\n' + (LANE === 'conflict' ? '仅有报告，基线未推进。请解决冲突后重新测试，勿直接合并。' :
      '请检查完整更新范围及兼容性结果。涉及签名、依赖和覆盖文件的变动必须人工审核。')
  let pr
  try {
    pr = api('pulls','-f','title=' + title,'-f','head=' + branch,'-f','base=main','-f','body=' + body,
      '-F','draft=' + (LANE !== 'ordinary'))
  } catch (error) {
    note('建 PR 失败。分支已保留，请检查仓库 Actions 创建 PR 权限，也可使用上面的比较链接。')
    throw error
  }
  note(pr.html_url)
  // Never auto-merge a pre-existing branch, even when its tree matches.
  if (!existing) appendFileSync(output, 'pr=' + pr.number + '\nsha=' + head + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) publishCandidate(process.argv[2])
