import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

const pkg = '@luckylillia-dev/plugin-nt-protocol'
const runtime = 'linux-3.2.36-55173'

export function initialize(data, image, env) {
  const configDir = join(data, 'instances', 'default')
  const config = join(configDir, 'plugins.json')
  const settings = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : { version: 1, hmr: false, entries: [], trusted: [] }
  const entry = settings.entries.find(item => item.name === pkg)
  if (existsSync(config) && (!entry || entry.config?.sign?.provider !== 'qsign' || entry.id !== 'b5300001')) {
    throw new Error('Existing instance is not managed by GA OneBot. Use a dedicated data volume.')
  }
  const previous = entry?.config.sign.qsign
  if (env.QSIGN_AUTO_RECOVER !== undefined && !['true', 'false'].includes(env.QSIGN_AUTO_RECOVER)) throw new Error('QSIGN_AUTO_RECOVER must be true or false')
  const autoRecover = env.QSIGN_AUTO_RECOVER === undefined ? previous?.autoRecover ?? true : env.QSIGN_AUTO_RECOVER === 'true'
  const baseUrl = (env.QSIGN_BASE_URL || previous?.baseUrl || '').replace(/\/$/, '')
  if (!/^https?:\/\/(?:\[[0-9a-fA-F:.]+\]|[^\s\\@:/?#]+)(?::[0-9]{1,5})?$/.test(baseUrl) || !URL.canParse(baseUrl)) {
    throw new Error('Set QSIGN_BASE_URL to the HTTP(S) origin of your dedicated QSign server')
  }
  if (env.QSIGN_API_KEY_FILE && env.QSIGN_API_KEY !== undefined) throw new Error('Use only one QSign key source')
  const apiKey = env.QSIGN_API_KEY_FILE
    ? readFileSync(env.QSIGN_API_KEY_FILE, 'utf8').replace(/\r?\n$/, '')
    : env.QSIGN_API_KEY ?? previous?.apiKey ?? ''
  if (!/^[\x21-\x7e]{0,512}$/.test(apiKey)) throw new Error('Invalid QSign API key format')
  if (previous && (previous.runtime !== runtime || new URL(previous.baseUrl).origin !== new URL(baseUrl).origin)) {
    throw new Error('QSign endpoint or runtime changed. Verify the old signing session and use a separate volume.')
  }

  const plugins = join(data, 'plugins')
  const dest = join(plugins, 'nt-protocol-qsign')
  const revision = readFileSync(join(image, 'revision'), 'utf8').trim()
  const marker = '.ga-onebot-revision'
  const current = join(dest, marker)
  if (existsSync(dest) && (lstatSync(dest).isSymbolicLink() || !existsSync(current))) {
    throw new Error('Refusing to overwrite an unmanaged plugin')
  }
  mkdirSync(configDir, { recursive: true })
  mkdirSync(plugins, { recursive: true })
  if (!existsSync(current) || readFileSync(current, 'utf8') !== revision) {
    const stage = join(data, '.ga-plugin-next')
    const backup = join(data, '.ga-plugin-old')
    if (existsSync(stage) || existsSync(backup)) throw new Error('Plugin update interrupted. Review staged files before retrying.')
    cpSync(join(image, 'plugin'), stage, { recursive: true, verbatimSymlinks: true })
    writeFileSync(join(stage, marker), revision)
    if (existsSync(dest)) renameSync(dest, backup)
    try { renameSync(stage, dest) } catch (error) {
      if (existsSync(backup)) renameSync(backup, dest)
      throw error
    }
    if (existsSync(backup)) rmSync(backup, { recursive: true })
  }
  if (!entry) {
    settings.entries.push({ id: 'b5300001', name: pkg, config: {
      mode: 'direct', protocol: 'linux', autoLoginUin: '',
      sign: { provider: 'qsign', qsign: { baseUrl, apiKey, runtime, requestTimeoutMs: 10000, autoRecover } },
    } })
    settings.trusted.push(pkg)
  } else if (apiKey === previous.apiKey && autoRecover === previous.autoRecover) {
    return
  } else {
    previous.apiKey = apiKey
    previous.autoRecover = autoRecover
  }
  const next = config + '.ga-next'
  writeFileSync(next, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(next, config)
  if (!entry && !existsSync(join(data, '.ga-managed-instance.json'))) {
    writeFileSync(join(data, '.ga-managed-instance.json'), JSON.stringify({ schemaVersion: 1, id: randomUUID() }) + '\n', { flag: 'wx', mode: 0o600 })
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  initialize(process.env.LLBOT_DATA_DIR, import.meta.dirname, process.env)
}
