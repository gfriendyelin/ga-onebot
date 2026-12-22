import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const clean = value => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/

export function buildEmail({ repository, runId, system, lane, inspect, verify, propose, merge, head, pr, targetUrl, targetLabel }) {
  const repo = clean(repository)
  const run = clean(runId)
  const result = clean(lane || 'workflow-failure')
  const name = clean(system || '上游检查')
  const subject = '[GA OneBot] ' + name + '需要处理 · ' + result
  const runUrl = 'https://github.com/' + repo + '/actions/runs/' + run
  const inferredTarget = name.includes('LLBot')
    ? (head ? 'https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/tag/' + clean(head) : '未取得版本')
    : (head ? 'https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/commit/' + clean(head) : '未取得目标提交')
  const target = clean(targetUrl) || inferredTarget
  const label = clean(targetLabel) || (name.includes('LLBot') ? 'LLBot Release' : '上游提交')
  const lines = [
    'GA OneBot 的' + name + '检查需要处理。',
    '',
    '结果：' + result,
    (name.includes('LLBot') ? 'LLBot 版本：' : (name.includes('Docker') ? '构建提交：' : '上游目标提交：')) + (clean(head) || '未取得'),
    'inspect：' + clean(inspect),
    'verify：' + clean(verify),
    'propose：' + clean(propose),
    'merge：' + clean(merge),
    '候选 PR：' + (clean(pr) || '无'),
    '',
    '工作流：' + runUrl,
    label + '：' + target,
    '',
    '邮件由 GitHub Actions 自动发送。请在 Actions 运行摘要中查看完整报告，不要在此邮件中粘贴令牌或登录会话。'
  ]
  return { subject, encodedSubject: encodeSubject(subject), body: lines.join('\n') }
}

export function encodeSubject(text) {
  const chunks = Buffer.from(text, 'utf8').toString('base64').match(/.{1,60}/g) || []
  return chunks.map(chunk => '=?UTF-8?B?' + chunk + '?=').join('\r\n ')
}

export function validateMailSettings(env) {
  const host = clean(env.ALERT_SMTP_HOST)
  if (!/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$/.test(host)) {
    throw new Error('ALERT_SMTP_HOST must be a hostname without a scheme or port')
  }
  const secureValue = clean(env.ALERT_SMTP_SECURE || 'true').toLowerCase()
  if (secureValue !== 'true' && secureValue !== 'false') throw new Error('ALERT_SMTP_SECURE must be true or false')
  const secure = secureValue === 'true'
  const portText = clean(env.ALERT_SMTP_PORT || (secure ? '465' : '587'))
  const port = Number(portText)
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ALERT_SMTP_PORT must be between 1 and 65535')
  const from = clean(env.ALERT_MAIL_FROM)
  if (!emailPattern.test(from)) throw new Error('ALERT_MAIL_FROM must be a single email address')
  const recipients = clean(env.ALERT_MAIL_TO).split(/[;,]/).map(clean).filter(Boolean)
  if (!recipients.length || recipients.some(address => !emailPattern.test(address))) throw new Error('ALERT_MAIL_TO must contain comma- or semicolon-separated email addresses')
  for (const key of ['ALERT_SMTP_USERNAME', 'ALERT_SMTP_PASSWORD']) {
    const value = String(env[key] ?? '')
    if (!value || /[\s"#\\\x00-\x1f\x7f]/.test(value)) throw new Error(key + ' must be non-empty and contain no whitespace, quotes, #, backslashes, or control characters')
  }
  return { host, port, secure, from, recipients }
}

export function encodeBodyBase64(text) {
  return Buffer.from(text, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || ''
}

function required(env) {
  return ['ALERT_SMTP_HOST', 'ALERT_SMTP_USERNAME', 'ALERT_SMTP_PASSWORD', 'ALERT_MAIL_FROM', 'ALERT_MAIL_TO'].every(key => clean(env[key]))
}

function main() {
  if (!required(process.env)) {
    console.log('SMTP Secrets 未完整配置，跳过异常邮件发送。')
    return
  }
  const settings = validateMailSettings(process.env)
  const email = buildEmail({
    repository: process.env.GITHUB_REPOSITORY, runId: process.env.GITHUB_RUN_ID,
    system: process.env.ALERT_SYSTEM, lane: process.env.ALERT_LANE,
    inspect: process.env.ALERT_INSPECT_RESULT, verify: process.env.ALERT_VERIFY_RESULT,
    propose: process.env.ALERT_PROPOSE_RESULT, merge: process.env.ALERT_MERGE_RESULT,
    head: process.env.ALERT_UPSTREAM_HEAD, pr: process.env.ALERT_PR,
    targetUrl: process.env.ALERT_TARGET_URL, targetLabel: process.env.ALERT_TARGET_LABEL
  })
  const dir = mkdtempSync(join(tmpdir(), 'ga-onebot-mail-'))
  const bodyFile = join(dir, 'message.eml')
  const netrcFile = join(dir, '.netrc')
  try {
    writeFileSync(bodyFile, [
      'From: ' + settings.from, 'To: ' + settings.recipients.join(',\r\n '),
      'Subject: ' + email.encodedSubject, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      encodeBodyBase64(email.body), ''
    ].join('\r\n'))
    writeFileSync(netrcFile, 'machine ' + settings.host + '\nlogin ' + process.env.ALERT_SMTP_USERNAME + '\npassword ' + process.env.ALERT_SMTP_PASSWORD + '\n')
    chmodSync(netrcFile, 0o600)
    const args = ['--fail-with-body', '--silent', '--show-error', '--connect-timeout', '20', '--url', (settings.secure ? 'smtps' : 'smtp') + '://' + settings.host + ':' + settings.port, '--netrc-file', netrcFile, '--mail-from', settings.from, '--upload-file', bodyFile]
    if (!settings.secure) args.push('--ssl-reqd')
    for (const recipient of settings.recipients) args.push('--mail-rcpt', recipient)
    execFileSync('curl', args, { stdio: 'inherit', windowsHide: true })
    console.log('异常邮件已发送。')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
