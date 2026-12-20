// Build stage only. Resolve exactly as the official plugin would. No init, account or server.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(resolve('package.json'))
const { resolveNativeRoot } = require('./native/platform.cjs')
const { loadNative, detectTarget } = require('./native/production/loader.cjs')
const root = resolveNativeRoot(process.cwd(), resolve('native/production'))
const addon = loadNative(root, { directLoad: true })
const info = addon.getNativeBuildInfo()
assert.equal(info.target, detectTarget())
assert.equal(info.variant, 'production')
for (const name of ['init', 'preflight', 'signRequest', 'acquireSignToken', 'setAuthToken', 'postEnvelope']) {
  assert.equal(typeof addon[name], 'function', 'Native export missing: ' + name)
}
if (process.platform === 'linux') assert.equal(typeof addon.getLinuxSAToken, 'function')
console.log('Native bundle, loader, ping and interface OK:', info.target, info.version)
