// GA OneBot QSign 版本配置文件（B5.6）的唯一校验规则。
// 纯 ESM：不导入 node:fs / node:crypto，WebUI、插件与 Docker 工具共用同一份实现。

export const PROFILE_SCHEMA_VERSION = 1
export const PROFILE_ADAPTER = 'qsign-linux'
export const PROFILE_ADAPTER_VERSION = 1
export const PROFILE_FILE_MAX_BYTES = 65536
// 内置 id `linux-3.2.36-55173` 含点号，因此标识允许小写字母、数字、点与连字符；id 不参与路径拼接。
export const PROFILE_ID_PATTERN = /^[a-z][a-z0-9.-]{0,63}$/
export const PROFILE_VERSION_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/
export const PROFILE_UINT_MAX = 4294967295
export const DEFAULT_PROFILE_ID = 'linux-3.2.36-55173'

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const ROOT_KEYS = ['schemaVersion', 'id', 'adapter', 'adapterVersion', 'qq']
const QQ_KEYS = ['version', 'build', 'appId', 'subAppId', 'appClientVersion', 'qua']

/** 可展示的配置错误：只包含字段名和预期约束，不回显文件内容。 */
export class ProfileDocumentError extends Error {
  constructor(code, field, message) {
    super(message)
    this.name = 'ProfileDocumentError'
    this.code = code
    this.field = field
  }
}

const fail = (field, message) => {
  throw new ProfileDocumentError('PROFILE_FIELD_INVALID', field, `配置字段 ${field} ${message}`)
}

function plainObject(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(field, '必须是普通 JSON 对象')
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) fail(field, '必须是普通 JSON 对象')
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail(field === 'root' ? key : `${field}.${key}`, '不允许出现')
  }
  return value
}

function exactKeys(value, expected, field) {
  for (const key of Object.keys(value)) {
    if (!expected.includes(key)) fail(field === 'root' ? key : `${field}.${key}`, '不是允许的字段')
  }
  for (const key of expected) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) fail(field === 'root' ? key : `${field}.${key}`, '缺失')
  }
}

function integer(value, field, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(field, `必须是 ${min} 至 ${max} 的整数`)
  }
  return value
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function buildDocument(id, qq) {
  return deepFreeze({
    schemaVersion: PROFILE_SCHEMA_VERSION,
    id,
    adapter: PROFILE_ADAPTER,
    adapterVersion: PROFILE_ADAPTER_VERSION,
    qq: { ...qq },
  })
}

/** 内置默认预设，唯一具有 B5.5 实测基础的配置。 */
export const DEFAULT_PROFILE_DOCUMENT = buildDocument(DEFAULT_PROFILE_ID, {
  version: '3.2.36',
  build: 55173,
  appId: 1600001615,
  subAppId: 537404842,
  appClientVersion: 13172,
  qua: 'V1_LNX_NQ_3.2.36_55173_GW_B',
})

/** runtime 统一由内容派生，不再接受与 JSON 独立变化的来源。 */
export function profileRuntime(document) {
  return `linux-${document.qq.version}-${document.qq.build}`
}

/** 协议指纹的散列输入数组；顺序即规范，id、来源和排版不参与。 */
export function profileProtocolTuple(document) {
  return [
    'ga-onebot/qsign-profile',
    PROFILE_SCHEMA_VERSION,
    document.adapter,
    document.adapterVersion,
    profileRuntime(document),
    document.qq.version,
    document.qq.build,
    document.qq.appId,
    document.qq.subAppId,
    document.qq.appClientVersion,
    document.qq.qua,
  ]
}

/** 单行紧凑 JSON；指纹固定向量测试与 Node 指纹实现共用。 */
export function serializeProfileProtocolTuple(document) {
  return JSON.stringify(profileProtocolTuple(document))
}

const DEFAULT_TUPLE = serializeProfileProtocolTuple(DEFAULT_PROFILE_DOCUMENT)

/**
 * 严格校验一份已解析的 JSON 文档，返回只读副本。
 * 拒绝缺字段、未知字段、数组、null、字符串数字、浮点与溢出。
 */
export function parseProfileDocument(input) {
  const root = plainObject(input, 'root')
  exactKeys(root, ROOT_KEYS, 'root')
  const schemaVersion = integer(root.schemaVersion, 'schemaVersion', PROFILE_SCHEMA_VERSION, PROFILE_SCHEMA_VERSION)
  if (typeof root.id !== 'string' || !PROFILE_ID_PATTERN.test(root.id)) fail('id', '必须匹配 ^[a-z][a-z0-9.-]{0,63}$，仅作选择标识')
  if (root.adapter !== PROFILE_ADAPTER) fail('adapter', `当前仅接受 ${PROFILE_ADAPTER}`)
  const adapterVersion = integer(root.adapterVersion, 'adapterVersion', PROFILE_ADAPTER_VERSION, PROFILE_ADAPTER_VERSION)
  const qq = plainObject(root.qq, 'qq')
  exactKeys(qq, QQ_KEYS, 'qq')
  if (typeof qq.version !== 'string' || qq.version.length > 32 || !PROFILE_VERSION_PATTERN.test(qq.version)) {
    fail('qq.version', '必须是三段非负十进制整数，例如 3.2.36')
  }
  const build = integer(qq.build, 'qq.build', 1, PROFILE_UINT_MAX)
  const appId = integer(qq.appId, 'qq.appId', 1, PROFILE_UINT_MAX)
  const subAppId = integer(qq.subAppId, 'qq.subAppId', 1, PROFILE_UINT_MAX)
  const appClientVersion = integer(qq.appClientVersion, 'qq.appClientVersion', 1, PROFILE_UINT_MAX)
  if (typeof qq.qua !== 'string' || qq.qua.length < 1 || qq.qua.length > 256 || !/^[\x21-\x7e]+$/.test(qq.qua)) {
    fail('qq.qua', '必须是 1 至 256 字节的可见 ASCII 字符串')
  }
  const expectedQua = `V1_LNX_NQ_${qq.version}_${build}_GW_B`
  if (qq.qua !== expectedQua) fail('qq.qua', `在 qsign-linux 适配器 v1 下必须等于 ${expectedQua}`)

  const document = buildDocument(root.id, { version: qq.version, build, appId, subAppId, appClientVersion, qua: qq.qua })
  if (document.id === DEFAULT_PROFILE_ID && serializeProfileProtocolTuple(document) !== DEFAULT_TUPLE) {
    throw new ProfileDocumentError('PROFILE_ID_CONFLICT', 'id', `内置 id ${DEFAULT_PROFILE_ID} 只能用于与内置配置完全一致的内容`)
  }
  return document
}

/** 说明性摘要，供界面展示；返回值不含任何密钥。 */
export function describeProfileDocument(document) {
  return {
    id: document.id,
    runtime: profileRuntime(document),
    adapter: document.adapter,
    adapterVersion: document.adapterVersion,
    version: document.qq.version,
    build: document.qq.build,
    appId: document.qq.appId,
    subAppId: document.qq.subAppId,
    appClientVersion: document.qq.appClientVersion,
    qua: document.qq.qua,
    builtin: serializeProfileProtocolTuple(document) === DEFAULT_TUPLE,
  }
}
