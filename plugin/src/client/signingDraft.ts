import type { NTProtocolConfig } from '../support/types'
import { DEFAULT_PROFILE_DOCUMENT, type QSignProfileDocument } from '../qqProtocol/direct-lib/qsign/profile-document'

export interface QSignDraftFields {
  baseUrl: string
  apiKey?: string
  runtime?: string
  profile?: QSignProfileDocument
  requestTimeoutMs?: number
  autoRecover?: boolean
}

/**
 * 版本由 Docker 环境管理时，表单只渲染连接与恢复字段。
 * 序列化后的 schemastery schema 中 qsign 对象按 `baseUrl` / `profile` 键识别。
 */
export function hideVersionFields(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema
  try {
    const clone = JSON.parse(JSON.stringify(schema)) as { refs?: Record<string, { dict?: Record<string, unknown> }> }
    if (clone?.refs) {
      for (const ref of Object.values(clone.refs)) {
        if (ref?.dict && 'baseUrl' in ref.dict && 'profile' in ref.dict) {
          delete ref.dict.profile
          delete ref.dict.runtime
        }
      }
    }
    return clone
  } catch { return schema }
}

/**
 * 构造主保存按钮提交的完整配置。
 * - 草稿从 Native 切到 QSign 时补齐合法的默认或受管版本，runtime 始终由版本内容派生；
 * - 版本由环境管理时，保留已保存的受管 profile/runtime，只应用连接与恢复设置；
 * - Native 草稿按原值保存。
 */
export function buildSigningSavePayload(base: NTProtocolConfig, draft: NTProtocolConfig, managed: boolean): NTProtocolConfig {
  if (draft.sign?.provider !== 'qsign') return { ...base, sign: draft.sign }
  const draftQsign = draft.sign.qsign as unknown as QSignDraftFields
  const savedQsign = base.sign?.provider === 'qsign' ? base.sign.qsign : undefined
  const managedProfile = savedQsign?.profile
  const profileDoc = managed
    ? managedProfile ?? DEFAULT_PROFILE_DOCUMENT
    : draftQsign.profile ?? managedProfile ?? DEFAULT_PROFILE_DOCUMENT
  const runtime = managed && savedQsign ? savedQsign.runtime : `linux-${profileDoc.qq.version}-${profileDoc.qq.build}`
  return {
    ...base,
    mode: 'direct',
    protocol: 'linux',
    sign: { provider: 'qsign', qsign: { ...draftQsign, profile: profileDoc, runtime } },
  } as NTProtocolConfig
}
