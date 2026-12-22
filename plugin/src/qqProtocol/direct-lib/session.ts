import { readdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { execSync } from 'node:child_process'
import { getHostDataDir } from '../../support/globalVars'
import { isDockerEnvironment, getProtocol, type ProtocolId } from '../../support/utils/environment'
import { loadMachineGuidSync } from './machineGuid'
import type { SessionInfo } from './client'
import type { SessionProfile } from './profiles/types'
import {
  isNativeSessionProfile,
  parseSessionNamespace,
  qsignSessionFileName,
  sessionFileSuffix,
  type QSignSessionNamespace,
} from './qsign/profile-identity'

/** QSign 动态命名空间保存时需要 runtime；字符串形式只够读取旧默认格式。 */
export interface QSignSessionScope {
  readonly sessionProfile: QSignSessionNamespace
  readonly profileFingerprint: string
  readonly runtime: string
}
export type SessionScope = SessionProfile | QSignSessionScope

const RUNTIME_PATTERN = /^linux-(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-[1-9][0-9]*$/

export interface PersistedSession {
  sessionProfile?: QSignSessionNamespace
  /** 动态命名空间必填：完整 64 位协议指纹。默认旧格式不写。 */
  profileFingerprint?: string
  /** 动态命名空间必填：由内容派生的 runtime。默认旧格式不写。 */
  runtime?: string
  uin: string
  uid: string
  guid: string      // hex, 明文存储, 不能当加密密钥
  nick?: string
  savedAt: number
  // 凭证只以加密形式落盘
  enc?: string      // base64(iv[12] + tag[16] + AES-256-GCM ciphertext)
  // 以下不落盘, loadSession 解密 enc 后填充
  d2?: string       // hex
  d2Key?: string    // hex
  tgt?: string      // hex
  tempPassword?: string // hex
  tgtgtKey?: string // hex
}

// 凭证密钥取自 OS machine id (不随 session 文件走), 不能用明文存着的 session.guid。容器的 /etc/machine-id
// 随重建而变, 改用 data 卷里的 machine_guid.bin: 代价是它与 guid 同值, 防线实际是整个 data 卷的访问权限
let _machineKey: Buffer | null = null
function getMachineKey(): Buffer {
  if (_machineKey) return _machineKey
  let machineId = ''
  try {
    if (isDockerEnvironment() || process.platform === 'android') {
      machineId = loadMachineGuidSync().toString('hex')
    } else if (process.platform === 'win32') {
      const out = execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid', { encoding: 'utf-8', windowsHide: true })
      const m = out.match(/MachineGuid\s+REG_SZ\s+([^\s]+)/)
      machineId = m ? m[1].trim() : ''
    } else if (process.platform === 'linux') {
      machineId = readFileSync('/etc/machine-id', 'utf-8').trim()
    } else if (process.platform === 'darwin') {
      const out = execSync('ioreg -rd1 -c IOPlatformExpertDevice', { encoding: 'utf-8' })
      const m = out.match(/IOPlatformUUID"\s*=\s*"([^"]+)"/)
      machineId = m ? m[1].trim() : ''
    }
  } catch {
    // 取不到 machine id 时降级到主机名 (弱, 但仍非明文)
  }
  if (!machineId) machineId = process.env.COMPUTERNAME || process.env.HOSTNAME || 'luckylillia-fallback'
  _machineKey = createHash('sha256').update('luckylillia-session-v1|' + machineId).digest()
  return _machineKey
}

type SensitiveFields = { d2: string; d2Key: string; tgt: string; tempPassword: string; tgtgtKey: string }

function encryptSensitive(fields: SensitiveFields, associatedData?: Buffer): string {
  const key = getMachineKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  if (associatedData) cipher.setAAD(associatedData)
  const enc = Buffer.concat([cipher.update(JSON.stringify(fields), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString('base64')
}

function decryptSensitive(b64: string, associatedData?: Buffer): SensitiveFields {
  const key = getMachineKey()
  const data = Buffer.from(b64, 'base64')
  const iv = data.subarray(0, 12)
  const tag = data.subarray(12, 28)
  const enc = data.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  if (associatedData) decipher.setAAD(associatedData)
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
  return JSON.parse(plain) as SensitiveFields
}

function scopeParts(profile: SessionScope): { profile: SessionProfile; identity: ReturnType<typeof parseSessionNamespace>; runtime?: string } {
  if (typeof profile === 'string') return { profile, identity: parseSessionNamespace(profile) }
  const identity = parseSessionNamespace(profile.sessionProfile)
  if (!identity || identity.profileFingerprint !== profile.profileFingerprint || !RUNTIME_PATTERN.test(profile.runtime)) {
    throw new Error('Invalid QSign session scope')
  }
  return { profile: profile.sessionProfile, identity, runtime: profile.runtime }
}

/** 凭证不跨协议通用, 所以按协议分文件; linux 不带后缀是为了兼容老文件。 */
export function getSessionFilePathForUin(uin: string, profile: SessionScope = getProtocol()): string {
  const { profile: name, identity } = scopeParts(profile)
  if (identity) {
    if (!validQSignUin(uin)) throw new Error('Invalid QSign session account')
    return join(getHostDataDir(), qsignSessionFileName(uin, identity.namespace))
  }
  if (!isNativeSessionProfile(name)) throw new Error('Unsupported session profile')
  return join(getHostDataDir(), `qq-session-${uin}${sessionFileSuffix(name)}.json`)
}

function validQSignUin(uin: unknown): uin is string {
  return typeof uin === 'string' && /^[1-9][0-9]{0,9}$/.test(uin) && Number(uin) <= 0xffffffff
}

/**
 * 校验 QSign 会话元数据：命名空间、指纹、runtime、账号、设备都必须与命名空间一致；
 * 默认旧格式不写指纹与 runtime，继续读取 B5.5 的文件。
 */
function validQSignMetadata(data: PersistedSession, uin: string, identity: NonNullable<ReturnType<typeof parseSessionNamespace>>): boolean {
  if (!(data && typeof data === 'object')) return false
  if (data.sessionProfile !== identity.namespace || data.uin !== uin || !validQSignUin(data.uin)) return false
  if (typeof data.guid !== 'string' || !/^[0-9a-f]{32}$/.test(data.guid) || /^0+$/.test(data.guid)) return false
  if (typeof data.uid !== 'string' || data.uid.length === 0 || !Number.isFinite(data.savedAt) || data.savedAt < 0) return false
  if (data.nick !== undefined && typeof data.nick !== 'string') return false
  if (identity.legacy) return data.profileFingerprint === undefined && data.runtime === undefined
  return data.profileFingerprint === identity.profileFingerprint
    && typeof data.runtime === 'string' && RUNTIME_PATTERN.test(data.runtime)
}

function validQSignSensitive(fields: SensitiveFields): boolean {
  return Boolean(fields && typeof fields === 'object'
    && ['d2', 'd2Key', 'tgt', 'tempPassword', 'tgtgtKey'].every(key => {
      const value = fields[key as keyof SensitiveFields]
      return typeof value === 'string' && value.length > 0 && value.length % 2 === 0 && /^[0-9a-f]+$/.test(value)
    }) && fields.d2Key.length === 32 && fields.tgtgtKey.length === 32)
}

/** 默认命名空间沿用 v1 关联数据，保证 B5.5 的有效加密凭据可读取；动态命名空间使用 v2 绑定。 */
function sessionAssociatedData(data: PersistedSession): Buffer | undefined {
  const identity = parseSessionNamespace(data.sessionProfile)
  if (!identity) return undefined
  return identity.legacy
    ? Buffer.from(['luckylillia-qsign-session-v1', identity.namespace, data.uin, data.guid, data.uid].join('\0'))
    : Buffer.from(['luckylillia-qsign-session-v2', identity.namespace, identity.profileFingerprint, data.runtime, data.uin, data.guid, data.uid].join('\0'))
}

/** uin / uid / guid / nick 保持明文, 快速登录列表要展示 */
export function saveSession(
  session: SessionInfo,
  tgtgtKey: Buffer,
  guid: Buffer,
  tempPassword: Buffer,
  nick: string = '',
  profile: SessionScope = getProtocol(),
): void {
  const { identity, runtime } = scopeParts(profile)
  if (identity && !identity.legacy && !runtime) throw new Error('QSign runtime is required for a dynamic session profile')
  const sensitive: SensitiveFields = {
    d2: session.d2.toString('hex'),
    d2Key: session.d2Key.toString('hex'),
    tgt: session.tgt.toString('hex'),
    tempPassword: tempPassword.toString('hex'),
    tgtgtKey: tgtgtKey.toString('hex'),
  }
  const data: PersistedSession = {
    uin: session.uin,
    uid: session.uid,
    guid: guid.toString('hex'),
    nick,
    savedAt: Date.now(),
    ...(identity ? { sessionProfile: identity.namespace } : {}),
    ...(identity && !identity.legacy ? { profileFingerprint: identity.profileFingerprint, runtime } : {}),
  }
  const path = getSessionFilePathForUin(session.uin, profile)
  if (identity && (!validQSignMetadata(data, session.uin, identity) || !validQSignSensitive(sensitive))) throw new Error('Invalid QSign session credentials')
  data.enc = encryptSensitive(sensitive, sessionAssociatedData(data))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data, null, 2))
}

/** 没指定 uin、文件不存在、解不开 (换了机器) 都返回 null, 调用方走扫码 */
export function loadSession(uinArg?: string, profile: SessionScope = getProtocol()): PersistedSession | null {
  const specifiedUin = uinArg
  if (!specifiedUin) return null
  const { identity } = scopeParts(profile)
  let path: string
  try { path = getSessionFilePathForUin(specifiedUin, profile) } catch { return null }
  if (!existsSync(path)) return null
  try {
    const raw = readFileSync(path, 'utf-8')
    const data = JSON.parse(raw) as PersistedSession
    if (identity ? !validQSignMetadata(data, specifiedUin, identity) : data?.sessionProfile !== undefined) return null
    // 只认加密格式, 旧的明文 session 也当无效
    if (!data.enc) return null
    try {
      const s = decryptSensitive(data.enc, sessionAssociatedData(data))
      if (identity && !validQSignSensitive(s)) return null
      data.d2 = s.d2
      data.d2Key = s.d2Key
      data.tgt = s.tgt
      data.tempPassword = s.tempPassword
      data.tgtgtKey = s.tgtgtKey
    } catch {
      return null
    }
    if (!data.uin || !data.d2 || !data.d2Key) return null
    return data
  } catch {
    return null
  }
}

/** 只列有 enc 的 session, 不试解密: 换了机器的也会列出来, 选了再失败退回扫码 */
export function listAvailableSessions(profile: SessionScope = getProtocol()): Array<{ uin: string; uid: string; nick: string; savedAt: number; protocol: ProtocolId; sessionProfile?: QSignSessionNamespace }> {
  const dir = getHostDataDir()
  const { profile: active, identity: activeIdentity } = scopeParts(profile)
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const out: Array<{ uin: string; uid: string; nick: string; savedAt: number; protocol: ProtocolId; sessionProfile?: QSignSessionNamespace }> = []
  for (const name of entries) {
    // 无后缀 = linux; 带后缀 = 对应协议或 QSign 命名空间
    const m = /^qq-session-(\d+)(?:-(linux|windows|macos|watch|ipad|iphone|harmonypad|harmony|qsign-linux-55173|qsign-p1-[0-9a-f]{64}))?\.json$/.exec(name)
    if (!m) continue
    const fileProfile = (m[2] as SessionProfile) || 'linux'
    const fileIdentity = parseSessionNamespace(fileProfile)
    if (activeIdentity ? fileIdentity?.namespace !== activeIdentity.namespace : fileProfile !== active) continue
    const fileProtocol: ProtocolId = fileIdentity ? 'linux' : fileProfile as ProtocolId
    try {
      const raw = readFileSync(join(dir, name), 'utf-8')
      const data = JSON.parse(raw) as PersistedSession
      if (fileIdentity ? !validQSignMetadata(data, m[1], fileIdentity) : data?.sessionProfile !== undefined) continue
      if (!data.enc || !data.uin) continue
      out.push({
        uin: data.uin,
        uid: data.uid || '',
        nick: data.nick || '',
        savedAt: data.savedAt || 0,
        protocol: fileProtocol,
        ...(fileIdentity ? { sessionProfile: fileIdentity.namespace } : {}),
      })
    } catch {
      // skip malformed
    }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt)
}

export function deleteSession(uin: string, profile: SessionScope = getProtocol()): void {
  try { unlinkSync(getSessionFilePathForUin(uin, profile)) } catch {}
}

export function persistedToSessionInfo(persisted: PersistedSession, profile: SessionScope = getProtocol()): SessionInfo {
  const { identity } = scopeParts(profile)
  if (identity) {
    if (!validQSignMetadata(persisted, persisted.uin, identity) || !validQSignSensitive(persisted as SensitiveFields)) throw new Error('Invalid QSign restored session')
  } else if (persisted.sessionProfile !== undefined) throw new Error('Session profile mismatch')
  return {
    uin: persisted.uin,
    uid: persisted.uid,
    d2: Buffer.from(persisted.d2 ?? '', 'hex'),
    d2Key: Buffer.from(persisted.d2Key ?? '', 'hex'),
    tgt: Buffer.from(persisted.tgt ?? '', 'hex'),
    a2: Buffer.from(persisted.tgt ?? '', 'hex'),
    a2Key: Buffer.alloc(16),
    sKey: Buffer.alloc(0),
  }
}
