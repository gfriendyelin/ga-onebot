import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadProfileModules } from './profile-modules.mjs'

const pkg = '@luckylillia-dev/plugin-nt-protocol'
const entryId = 'b5300001'
const managedProfileFile = '.ga-managed-profile.json'

function validManagedMarker(value, source, fingerprint) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    value.schemaVersion === 1 && (value.source === 'preset' || value.source === 'file') &&
    typeof value.profileId === 'string' && value.profileId.length > 0 &&
    typeof value.profileFingerprint === 'string' && value.profileFingerprint.length > 0 &&
    Number.isFinite(value.updatedAt) &&
    (source === undefined || value.source === source) &&
    (fingerprint === undefined || value.profileFingerprint === fingerprint)
}

/**
 * 实例锁内续写受管来源标记。中断留下的 .next 必须先校验：
 * - 同一来源与版本的完整暂存记录直接提交，避免反复 EEXIST；
 * - 部分写入或版本不同的暂存记录属于本程序自己的路径，回收后重写；
 * - 目录、符号链接等异常类型不触碰，直接拒绝。
 */
function writeManagedProfile(configDir, value) {
  const file = join(configDir, managedProfileFile)
  const next = file + '.next'
  const stat = lstatSync(next, { throwIfNoEntry: false })
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error('受管版本标记暂存文件类型异常，已拒绝覆盖')
    }
    let staged
    try { staged = JSON.parse(readFileSync(next, 'utf8')) } catch { staged = undefined }
    if (validManagedMarker(staged, value.source, value.profileFingerprint) && staged.profileId === value.profileId) {
      renameSync(next, file)
      return
    }
    unlinkSync(next)
  }
  writeFileSync(next, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(next, file)
}

/**
 * 主配置的可恢复提交。中断留下的 .ga-next 只有在结构合法且版本目标与本次候选一致时才直接提交；
 * 其余暂存文件一律经过校验后回收，避免固定名称导致后续启动持续 EEXIST。
 */
function writeSettings(config, settings, candidate) {
  const next = config + '.ga-next'
  const stat = lstatSync(next, { throwIfNoEntry: false })
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error('主配置暂存文件类型异常，已拒绝覆盖')
    }
    let staged
    try { staged = JSON.parse(readFileSync(next, 'utf8')) } catch { staged = undefined }
    const matchesTarget = !!staged && JSON.stringify(staged) === JSON.stringify(settings)
    if (matchesTarget) {
      renameSync(next, config)
      return
    }
    unlinkSync(next)
  }
  writeFileSync(next, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(next, config)
}

/** 已保存配置的完整版本快照；旧结构只有 runtime 时只能映射默认预设。 */
function savedProfile(previous, document, node) {
  if (!previous) return undefined
  let resolved
  if (previous.profile) {
    try { resolved = node.resolveProfileDocument(previous.profile) } catch (error) { throw new Error('已保存的 QSign 版本配置无效，拒绝覆盖：' + error.message) }
  } else if (previous.runtime === document.profileRuntime(document.DEFAULT_PROFILE_DOCUMENT)) {
    resolved = node.resolveBuiltinProfile(document.DEFAULT_PROFILE_ID)
  } else {
    throw new Error('已保存的 QSign runtime 不是已知的版本配置，拒绝覆盖')
  }
  if (previous.runtime !== undefined && previous.runtime !== resolved.runtime) {
    throw new Error('已保存配置的 runtime 与 profile 不一致，请先修复配置')
  }
  return resolved
}

/** 选择候选配置：环境变量 > 已保存完整文档 > 旧配置默认预设 > 新建默认预设。 */
function candidateProfile(previous, env, document, node) {
  const preset = typeof env.QSIGN_PROFILE === 'string' && env.QSIGN_PROFILE !== '' ? env.QSIGN_PROFILE : undefined
  const file = typeof env.QSIGN_PROFILE_FILE === 'string' && env.QSIGN_PROFILE_FILE !== '' ? env.QSIGN_PROFILE_FILE : undefined
  if (preset && file) throw new Error('QSIGN_PROFILE 与 QSIGN_PROFILE_FILE 只能使用一个')
  if (preset) {
    const resolved = node.resolveBuiltinProfile(preset)
    if (!resolved) throw new Error('未知的 QSIGN_PROFILE 内置预设：' + preset)
    return { resolved, source: 'preset' }
  }
  if (file) {
    if (!isAbsolute(file)) throw new Error('QSIGN_PROFILE_FILE 必须是容器内的绝对路径')
    return { resolved: node.readProfileFile(file), source: 'file' }
  }
  const saved = savedProfile(previous, document, node)
  if (saved) return { resolved: saved, source: 'saved' }
  return { resolved: node.resolveBuiltinProfile(document.DEFAULT_PROFILE_ID), source: 'default' }
}

/**
 * 旧状态只读检查：只有真正的 ENOENT 代表文件不存在。
 * 权限、读取、JSON 或结构错误必须中止切换，不能把损坏状态当成无状态。
 */
function readJsonFile(file, validation, kind) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) {
    throw new Error(`旧状态文件 ${file} 类型或大小异常，已拒绝覆盖原配置`)
  }
  let raw
  try { raw = readFileSync(file, 'utf8') } catch (cause) {
    throw new Error(`旧状态文件 ${file} 读取失败，已拒绝覆盖原配置：${cause.message}`)
  }
  let value
  try { value = JSON.parse(raw) } catch (cause) {
    throw new Error(`旧状态文件 ${file} 不是有效 JSON，已拒绝覆盖原配置：${cause.message}`)
  }
  try {
    if (kind === 'transaction') validation.validateTransaction(value)
    else if (value?.schemaVersion === 2) validation.validateManagedV2(value)
    else if (value?.schemaVersion === 1) validation.validateLegacyManaged(value)
    else throw new Error('Invalid QSign recovery metadata schema')
  } catch (cause) {
    throw new Error(`旧状态文件 ${file} 元数据非法，已拒绝覆盖原配置：${cause.message}`)
  }
  return value
}

/**
 * 只读检查旧版本是否仍有未结束的状态；只阻止提交，不迁移、不接管、不发远端请求。
 * 物理设备锁仍按签名服务 origin 与 GUID，与版本指纹无关。
 */
function inspectPreviousState({ data, origin, previous, candidate, validation }) {
  if (!previous || previous.fingerprint === candidate.profileFingerprint) return
  const host = join(data, 'plugin-data', pkg.replace('/', '+'))
  const guidFile = join(host, 'machine_guid.bin')
  const stat = lstatSync(guidFile, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== 16) {
    throw new Error('现有 QSign machine_guid.bin 损坏，已拒绝把设备状态当成新设备')
  }
  const guid = readFileSync(guidFile).toString('hex')
  const key = createHash('sha256').update(new URL(origin).origin + '\0' + guid).digest('hex')
  const state = join(host, 'qsign-state')
  const transaction = readJsonFile(join(state, key + '.transaction.json'), validation, 'transaction')
  const managed = readJsonFile(join(state, key + '.managed.json'), validation, 'managed')
  const lock = lstatSync(join(state, key + '.lock'), { throwIfNoEntry: false })
  const marker = lstatSync(join(state, key + '.recovery.json'), { throwIfNoEntry: false })
  const journalFile = join(state, '.profile-migration.json')
  const journalStat = lstatSync(journalFile, { throwIfNoEntry: false })
  if (journalStat) {
    if (!journalStat.isFile() || journalStat.isSymbolicLink() || journalStat.nlink !== 1 || journalStat.size > 65536) {
      throw new Error('QSign 迁移记录类型异常，已拒绝切换配置')
    }
    try { JSON.parse(readFileSync(journalFile, 'utf8')) } catch { throw new Error('QSign 迁移记录不是有效 JSON，已拒绝切换配置') }
  }
  const bound = managed?.schemaVersion === 2 ? managed.activeProfile?.profileFingerprint : undefined
  const identity = validation.transactionIdentity(transaction, candidate)
  const pending = !!transaction && transaction.stage !== 'recovered'
  // 目标正是设备实际绑定的旧版本时，是“按提示切回旧配置”，应进入该版本自己的恢复流程。
  // 终态历史不阻止；未结事务必须属于目标版本，异版本仍未结时必须拒绝。
  if (managed?.schemaVersion === 2 && bound === candidate.profileFingerprint && managed.activeProfile.runtime !== candidate.runtime) {
    throw new Error('QSign 设备归属记录的 runtime 与当前版本指纹不一致，已拒绝切换配置')
  }
  if (transaction?.schemaVersion === 2 && transaction.profileFingerprint === candidate.profileFingerprint && transaction.runtime !== candidate.runtime) {
    throw new Error('QSign 恢复事务的 runtime 与当前版本指纹不一致，已拒绝切换配置')
  }
  // B5.5 schema 1 记录没有版本字段。显式回到默认 55173 时可以继续由受管启动完成迁移。
  if (managed?.schemaVersion === 1 && candidate.runtime === 'linux-3.2.36-55173') return
  if (bound === candidate.profileFingerprint && (!pending || identity === 'owned')) return
  if (!lock && !marker && !pending) return
  const stage = transaction?.stage ?? '未记录'
  throw new Error(
    `旧版本 ${previous.runtime} 在该设备上仍有未结束状态（阶段 ${stage}），已拒绝切换到 ${candidate.runtime}。` +
    `请先用旧配置启动并完成收尾，或按恢复手册处理；不要删除 qsign-state。`,
  )
}

export async function initialize(data, image, env) {
  const { document, node, validation } = await loadProfileModules()
  const configDir = join(data, 'instances', 'default')
  const config = join(configDir, 'plugins.json')
  const settings = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : { version: 1, hmr: false, entries: [], trusted: [] }
  const entry = settings.entries.find(item => item.name === pkg)
  if (existsSync(config) && (!entry || entry.config?.sign?.provider !== 'qsign' || entry.id !== entryId)) {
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
  if (previous && new URL(previous.baseUrl).origin !== new URL(baseUrl).origin) {
    throw new Error('QSign endpoint changed. Verify the old signing session and use a separate volume.')
  }

  const saved = savedProfile(previous, document, node)
  const { resolved: candidate, source } = candidateProfile(previous, env, document, node)
  if (saved && saved.profileFingerprint !== candidate.profileFingerprint) {
    inspectPreviousState({ data, origin: baseUrl, previous: { runtime: saved.runtime, fingerprint: saved.profileFingerprint }, candidate, validation })
  }
  const requestTimeoutMs = previous?.requestTimeoutMs ?? 10000
  // 旧配置只有 runtime 时也补写完整 profile，避免每次启动都停留在旧结构。
  // “文档是否需要保存”与“协议身份是否变化”分开比较：仅 id 等展示字段不同也要按值落盘，
  // 但指纹相同意味着会话、设备锁与凭据不需要重新生成。
  const profileChanged = !previous?.profile || !saved ||
    saved.profileFingerprint !== candidate.profileFingerprint ||
    JSON.stringify(saved.document) !== JSON.stringify(candidate.document)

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

  // 受管启动过程决定“是否由 Docker 环境管理版本”；用户上传的 JSON 不能声明来源。
  const managedMarker = join(configDir, managedProfileFile)

  if (!entry) {
    settings.entries.push({ id: entryId, name: pkg, config: {
      mode: 'direct', protocol: 'linux', autoLoginUin: '',
      sign: { provider: 'qsign', qsign: { baseUrl, apiKey, runtime: candidate.runtime, profile: candidate.document, requestTimeoutMs, autoRecover } },
    } })
    settings.trusted.push(pkg)
  } else if (apiKey === previous.apiKey && autoRecover === previous.autoRecover && requestTimeoutMs === previous.requestTimeoutMs &&
    !profileChanged && previous.baseUrl === baseUrl) {
    // Configuration is already current. Continue through marker reconciliation below.
  } else {
    previous.apiKey = apiKey
    previous.autoRecover = autoRecover
    previous.requestTimeoutMs = requestTimeoutMs
    previous.baseUrl = baseUrl
    previous.runtime = candidate.runtime
    previous.profile = candidate.document
  }
  // 首次安装的实例登记先于配置提交：任何中断后重试都能识别这笔已知的新安装事务并补齐登记。
  const registration = join(data, '.ga-managed-instance.json')
  if (!entry) {
    if (existsSync(registration)) {
      let value
      try { value = JSON.parse(readFileSync(registration, 'utf8')) } catch { throw new Error('现有安装登记损坏，已拒绝继续初始化') }
      if (value?.schemaVersion !== 1 || typeof value.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.id)) {
        throw new Error('现有安装登记损坏，已拒绝继续初始化')
      }
    } else {
      writeFileSync(registration, JSON.stringify({ schemaVersion: 1, id: randomUUID() }) + '\n', { flag: 'wx', mode: 0o600 })
    }
  }
  writeSettings(config, settings, candidate)

  // 配置提交成功后再发布来源标记，避免配置暂存失败时 marker 先指向新版本。
  if (source === 'preset' || source === 'file') {
    writeManagedProfile(configDir, {
      schemaVersion: 1,
      source,
      profileId: candidate.document.id,
      profileFingerprint: candidate.profileFingerprint,
      updatedAt: Date.now(),
    })
  } else if (existsSync(managedMarker)) {
    unlinkSync(managedMarker)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await initialize(process.env.LLBOT_DATA_DIR, import.meta.dirname, process.env)
}
