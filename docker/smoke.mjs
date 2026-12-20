import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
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
  stdio: 'ignore',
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
  const config = JSON.parse(readFileSync(join(process.env.LLBOT_DATA_DIR, 'instances/default/plugins.json'), 'utf8'))
  const matches = config.entries.filter(e => e.name === '@luckylillia-dev/plugin-nt-protocol')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].config.sign.provider, 'qsign')
  assert.ok(!matches[0].config.autoLoginUin)
} finally {
  server.close()
  if (child.exitCode === null) child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000)
  const [code] = await exit
  clearTimeout(timeout)
  assert.equal(code, 0, 'LLBot did not shut down cleanly')
}
console.log('Offline QSign probe, WebUI and shutdown passed')
