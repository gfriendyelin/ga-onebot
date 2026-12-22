// QSign 版本配置的 Node 侧入口：文件读取、SHA-256 指纹与完整解析结果。
// Docker 工具、插件与测试共用这一份实现，避免各自复制校验规则。

import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { PROFILE_FILE_MAX_BYTES, PROFILE_ID_PATTERN, parseProfileDocument, profileProtocolTuple } from './profile-document.js'
import { resolveProfile, BUILTIN_PROFILE_DOCUMENTS } from './profile-adapters.js'

/** 协议配置指纹：SHA-256(单行紧凑 JSON 数组)，输出 64 位小写十六进制。 */
export function profileFingerprint(document) {
  return createHash('sha256').update(JSON.stringify(profileProtocolTuple(document)), 'utf8').digest('hex')
}

/** 校验原始 JSON 值并给出完整解析结果（文档、runtime、指纹、命名空间、能力）。 */
export function resolveProfileDocument(input) {
  const document = parseProfileDocument(input)
  return resolveProfile(document, profileFingerprint(document))
}

/** 按 id 解析内置预设；未知 id 返回 null，调用方必须报错而不是回退默认。 */
export function resolveBuiltinProfile(id) {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(BUILTIN_PROFILE_DOCUMENTS, id)) return null
  return resolveProfile(BUILTIN_PROFILE_DOCUMENTS[id], profileFingerprint(BUILTIN_PROFILE_DOCUMENTS[id]))
}

export class ProfileFileError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ProfileFileError'
    this.code = code
  }
}

const fileError = (code, message) => new ProfileFileError(code, message)

/** 只读检查一个文件描述符，拒绝目录、FIFO、设备与符号链接。 */
function readRegularFile(file) {
  let stat
  try {
    stat = lstatSync(file, { throwIfNoEntry: false })
  } catch {
    throw fileError('PROFILE_FILE_UNREADABLE', '无法读取版本配置文件')
  }
  if (!stat) throw fileError('PROFILE_FILE_MISSING', '版本配置文件不存在')
  if (stat.isSymbolicLink()) throw fileError('PROFILE_FILE_TYPE', '版本配置文件不能是符号链接')
  if (!stat.isFile()) throw fileError('PROFILE_FILE_TYPE', '版本配置文件必须是普通文件')
  if (stat.size > PROFILE_FILE_MAX_BYTES) throw fileError('PROFILE_FILE_TOO_LARGE', `版本配置文件不能超过 ${PROFILE_FILE_MAX_BYTES} 字节`)

  let descriptor
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch (error) {
    const code = error?.code
    if (code === 'ENOENT') throw fileError('PROFILE_FILE_MISSING', '版本配置文件不存在')
    if (code === 'ELOOP') throw fileError('PROFILE_FILE_TYPE', '版本配置文件不能是符号链接')
    throw fileError('PROFILE_FILE_UNREADABLE', '版本配置文件不可读')
  }
  try {
    let opened
    try {
      opened = fstatSync(descriptor)
    } catch {
      throw fileError('PROFILE_FILE_UNREADABLE', '版本配置文件不可读')
    }
    if (!opened.isFile()) throw fileError('PROFILE_FILE_TYPE', '版本配置文件必须是普通文件')
    if (opened.size > PROFILE_FILE_MAX_BYTES) throw fileError('PROFILE_FILE_TOO_LARGE', `版本配置文件不能超过 ${PROFILE_FILE_MAX_BYTES} 字节`)
    try {
      return readFileSync(descriptor)
    } catch {
      throw fileError('PROFILE_FILE_UNREADABLE', '版本配置文件不可读')
    }
  } finally {
    closeSync(descriptor)
  }
}

/** 解析 JSON 文本；拒绝注释、尾逗号与多个文档，错误不回显文件内容。 */
export function parseProfileJson(text) {
  if (typeof text !== 'string') throw fileError('PROFILE_JSON_INVALID', '版本配置文件必须是 UTF-8 文本')
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw fileError('PROFILE_JSON_INVALID', '版本配置文件不是有效的标准 JSON')
  }
  return value
}

/** 按文件读取：先限制字节数，再按同一描述符读取与解析。 */
export function readProfileFile(file) {
  if (typeof file !== 'string' || !file) throw fileError('PROFILE_FILE_UNREADABLE', '版本配置文件路径无效')
  const bytes = readRegularFile(file)
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw fileError('PROFILE_JSON_INVALID', '版本配置文件不是有效的 UTF-8 文本')
  }
  return resolveProfileDocument(parseProfileJson(text))
}

/** 供界面与工具校验浏览器上传的有限大小 JSON 文本。 */
export function previewProfileText(text) {
  const value = parseProfileJson(text)
  return resolveProfileDocument(value)
}

/** 内置预设 id 列表；用于严格拒绝未知预设。 */
export function isBuiltinProfileId(id) {
  return typeof id === 'string' && PROFILE_ID_PATTERN.test(id) && Object.prototype.hasOwnProperty.call(BUILTIN_PROFILE_DOCUMENTS, id)
}
