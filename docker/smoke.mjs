import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

// The offline signer only acknowledges that a probe arrived. It never enables QQ login.
let probed = false
const server = createServer((req, res) => {
  if (req.url === '/healthz' && req.method === 'GET') probed = true
  res.writeHead(503, { 'content-type': 'application/json' }).end('{}')
})
server.listen(18080, '127.0.0.1')
await once(server, 'listening')
const child = spawn('/bin/sh', ['/opt/ga-onebot/entrypoint.sh'], {
  env: { ...process.env, QSIGN_BASE_URL: 'http://127.0.0.1:18080' },
  stdio: ['ignore', 'ignore', 'inherit'],
})
const exit = once(child, 'exit')
try {
  let ready = false
  for (let i = 0; i < 90 && child.exitCode === null; i++) {
    await wait(500)
    if (!probed) continue
    try {
      const res = await fetch('http://127.0.0.1:3080/', { signal: AbortSignal.timeout(1500) })
      await res.body?.cancel()
      if (res.ok) { ready = true; break }
    } catch {}
  }
  assert.ok(probed, 'QSign plugin did not probe the local fixture')
  assert.ok(ready, 'LLBot WebUI did not start')
  const uid = Number(process.env.PUID ?? 1000)
  const gid = Number(process.env.PGID ?? 1000)
  const descendants = readFileSync('/proc/' + child.pid + '/task/' + child.pid + '/children', 'utf8').trim().split(/\s+/).filter(Boolean)
  assert.equal(descendants.length, 1, 'The launcher must supervise one LLBot process')
  const appPid = Number(descendants[0])
  const status = readFileSync('/proc/' + appPid + '/status', 'utf8')
  // Verify real/effective/saved/fs credentials of the running LLBot process, not the fixture.
  for (const [field, id] of [['Uid', uid], ['Gid', gid]]) {
    const line = status.split('\n').find(s => s.startsWith(field + ':'))
    assert.deepEqual(line.trim().split(/\s+/).slice(1).map(Number), Array(4).fill(id))
    assert.notEqual(id, 0)
  }
  assert.match(status, /^Groups:[ \t]*$/m)
  assert.match(status, /^NoNewPrivs:\s+1$/m)
  assert.match(status, /^CapEff:\s+0+$/m)
  const data = process.env.LLBOT_DATA_DIR
  assert.ok(statSync(join(data, '.ga-instance.lock')).isFile())
  const contender = spawnSync('/bin/sh', ['/opt/ga-onebot/entrypoint.sh'], {
    env: { ...process.env, GA_LOCKED_CHILD: '', GA_INSTANCE_LOCK_FD: '', PUID: String(process.getuid() === 0 ? uid + 1 : uid), PGID: String(gid) },
    encoding: 'utf8', timeout: 5000,
  })
  assert.notEqual(contender.status, 0)
  assert.match(contender.stderr, /already locked/)
  assert.equal(statSync(data).uid, uid, 'The losing instance must not repair ownership')
  const file = join(data, 'instances/default/plugins.json')
  for (const path of [data, join(data, '.home'), join(data, 'instances'), file, join(data, 'plugins/nt-protocol-qsign/.ga-onebot-revision')]) {
    const stat = statSync(path)
    assert.equal(stat.uid, uid, path)
    assert.equal(stat.gid, gid, path)
  }
  console.log('LLBot runs as ' + uid + ':' + gid + ' without supplementary groups or effective capabilities')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  const matches = config.entries.filter(e => e.name === '@luckylillia-dev/plugin-nt-protocol')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].config.sign.provider, 'qsign')
  assert.ok(!matches[0].config.autoLoginUin)
  assert.equal(matches[0].config.sign.qsign.autoRecover, true)
  assert.equal(matches[0].config.sign.qsign.runtime, 'linux-3.2.36-55173')
  assert.equal(matches[0].config.sign.qsign.profile.schemaVersion, 1)
  assert.equal(matches[0].config.sign.qsign.profile.qq.build, 55173)
  const deviceState = join(data, 'plugin-data/@luckylillia-dev+plugin-nt-protocol/qsign-state')
  assert.ok(readdirSync(deviceState).some(name => /^[a-f0-9]{64}\.managed\.json$/.test(name)),
    'The real LLBot instance worker must verify the ancestor lock and register its device')
  const before = readFileSync(file, 'utf8')
  const diagnostic = spawnSync(process.execPath, ['/opt/ga-onebot/qsign-check.mjs'], {
    encoding: 'utf8', uid, gid, timeout: 5000,
    env: { ...process.env, LLBOT_DATA_DIR: data },
  })
  assert.equal(diagnostic.status, 0, 'Read-only QSign diagnosis failed')
  assert.ok(diagnostic.stdout.includes('API Key'))
  assert.ok(!diagnostic.stdout.includes('http://127.0.0.1:18080'))
  assert.equal(readFileSync(file, 'utf8'), before)
} finally {
  server.close()
  if (child.exitCode === null) child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000)
  const [code] = await exit
  clearTimeout(timeout)
  assert.equal(code, 0, 'LLBot did not shut down cleanly')
}
console.log('Offline QSign probe, WebUI and shutdown passed')
