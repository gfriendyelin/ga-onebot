import React, { useEffect, useMemo, useState } from 'react'
import { SchemaForm, usePluginContext, type PluginConfigState } from '@luckylillia-dev/plugin-sdk/webui'
import type { NTProtocolConfig } from '../support/types'
import { PROFILE_FILE_MAX_BYTES, type QSignProfileDocument } from '../qqProtocol/direct-lib/qsign/profile-document'
import { buildSigningSavePayload, hideVersionFields } from './signingDraft'

interface ProfileSummary {
  id: string
  runtime: string
  profileFingerprint: string
  profileFingerprintShort: string
  sessionNamespace: string
  adapter: string
  adapterVersion: number
  version: string
  build: number
  builtin: boolean
}
interface Preset { id: string; runtime: string; document: QSignProfileDocument }
interface ProfileInfo {
  effective: ProfileSummary | null
  saved: ProfileSummary | null
  savedError?: string
  managed: { managed: boolean; source?: string; profileId?: string }
  presets: Preset[]
  restartRequired: boolean
  remoteVersion: 'unreported'
}
interface PreviewInfo {
  profile: ProfileSummary
  restartRequired: boolean
  verification: string
  matchesBuiltin: boolean
  remoteVersion: 'unreported'
}

const MAX_PROFILE_BYTES = PROFILE_FILE_MAX_BYTES

export default function SigningSettings({ config }: { config: PluginConfigState<NTProtocolConfig> }) {
  const ctx = usePluginContext()
  const [draft, setDraft] = useState<NTProtocolConfig | null>(null)
  const [info, setInfo] = useState<ProfileInfo | null>(null)
  const [infoError, setInfoError] = useState('')
  const [candidate, setCandidate] = useState<{ document: QSignProfileDocument; preview: PreviewInfo } | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [busy, setBusy] = useState(false)
  // 请求代次：只有最后一次选择/保存产生的响应才能更新界面，避免旧响应覆盖新状态。
  const [sequence] = useState({ preview: 0, info: 0 })

  const fetchInfo = async (): Promise<ProfileInfo | undefined> => {
    const seq = ++sequence.info
    try {
      const response = await ctx.fetch('/api/sign/profile')
      const result = await response.json()
      if (seq !== sequence.info) return undefined
      if (!response.ok || !result.success) throw new Error(result.message || '无法读取版本配置状态')
      return result.data as ProfileInfo
    } catch (cause) {
      if (seq !== sequence.info) return undefined
      throw cause
    }
  }
  const refreshInfo = () => { void fetchInfo().then(data => { if (data) { setInfo(data); setInfoError('') } }).catch(cause => setInfoError(cause instanceof Error ? cause.message : '无法读取版本配置状态')) }
  const applyInfo = (data: ProfileInfo) => { setInfo(data); setInfoError('') }
  const reportInfoError = (cause: unknown) => setInfoError(cause instanceof Error ? cause.message : '无法读取版本配置状态')

  useEffect(() => {
    let stopped = false
    void fetchInfo().then(data => { if (!stopped && data) applyInfo(data) }).catch(cause => { if (!stopped) reportInfoError(cause) })
    return () => { stopped = true }
  }, [])

  // 状态未加载或读取失败时，版本字段保持锁定，避免一次慢请求期间把本地草稿改成不可验证的版本。
  const versionLocked = info === null || !!infoError || !!info?.managed.managed
  const managed = !!info?.managed.managed
  const formSchema = useMemo(() => (versionLocked ? hideVersionFields(config.schema) : config.schema), [config.schema, versionLocked])
  if (!config.value) return null

  const preview = async (text: string, selectedSequence?: number) => {
    const seq = selectedSequence ?? ++sequence.preview
    if (seq !== sequence.preview) return
    setPreviewError(''); setCandidate(null)
    if (new TextEncoder().encode(text).length > MAX_PROFILE_BYTES) {
      setPreviewError(`版本配置文件不能超过 ${MAX_PROFILE_BYTES} 字节`)
      return
    }
    let document: QSignProfileDocument
    try { document = JSON.parse(text) as QSignProfileDocument } catch { setPreviewError('不是有效的标准 JSON'); return }
    setBusy(true)
    try {
      const response = await ctx.fetch('/api/sign/profile/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text }),
      })
      const result = await response.json()
      if (seq !== sequence.preview) return
      if (!response.ok || !result.success) throw new Error([result.field, result.message].filter(Boolean).join('：') || '版本配置校验失败')
      setCandidate({ document, preview: result.data })
    } catch (error) {
      if (seq !== sequence.preview) return
      setPreviewError(error instanceof Error ? error.message : '版本配置校验失败')
    } finally {
      if (seq === sequence.preview) setBusy(false)
    }
  }

  const saveProfile = async (document: QSignProfileDocument) => {
    // 以最新配置为基底，只合并当前面板编辑过的签名字段，避免覆盖面板打开后保存的账号等字段。
    const base = config.value!
    const latest = base.sign?.provider === 'qsign' ? base.sign.qsign : undefined
    const edited = draft?.sign?.provider === 'qsign' ? draft.sign.qsign : undefined
    const current = { baseUrl: '', apiKey: '', runtime: '', requestTimeoutMs: 10000, autoRecover: true, ...latest, ...edited }
    ++sequence.preview
    const payload = {
      ...base,
      mode: 'direct' as const,
      protocol: 'linux' as const,
      sign: { provider: 'qsign' as const, qsign: { ...current, runtime: document.qq ? `linux-${document.qq.version}-${document.qq.build}` : current.runtime, profile: document } },
    }
    if (await config.save(payload, { message: '版本配置已保存，请重启LLBot进程后生效；重启前继续使用原快照' })) {
      // 同步草稿生命周期，避免底部“保存”把旧草稿版本覆盖回去；同时刷新已保存版本状态。
      setDraft(payload)
      setCandidate(null)
      ++sequence.preview
      refreshInfo()
    }
  }

  const selectPreset = (preset: Preset) => {
    ++sequence.preview
    setPreviewError('')
    setBusy(false)
    setCandidate({ document: preset.document, preview: {
      profile: {
        id: preset.document.id, runtime: preset.runtime, profileFingerprint: '', profileFingerprintShort: '',
        sessionNamespace: '', adapter: preset.document.adapter, adapterVersion: preset.document.adapterVersion,
        version: preset.document.qq.version, build: preset.document.qq.build, builtin: true,
      },
      restartRequired: true,
      verification: '内置预设，具有 B5.5 实测基础',
      matchesBuiltin: true,
      remoteVersion: 'unreported',
    } })
  }

  const saveDraft = async () => {
    if (!draft) return
    ++sequence.preview
    if (await config.save(buildSigningSavePayload(config.value!, draft, versionLocked), { message: '签名设置已保存，请重启LLBot进程后使用' })) {
      setDraft(null)
      setCandidate(null)
      ++sequence.preview
      refreshInfo()
    }
  }

  if (!draft) return <div className="mb-4 text-right"><button type="button" className="btn-glass px-3 py-1.5 text-sm" onClick={() => setDraft(config.value)}>签名设置</button></div>
  return <div className="mb-4 rounded-xl border border-theme-divider p-4 space-y-3">
    <p className="text-sm text-theme-secondary">修改签名设置后需重启LLBot进程。QSign仅支持Linux扫码登录，首次使用需要单独扫码。</p>
    <div className="rounded-lg border border-theme-divider p-3 space-y-2 text-sm">
      {infoError && <p className="text-red-500">{infoError}</p>}
      {!info && !infoError && <p className="text-theme-secondary">正在读取版本配置...</p>}
      {info && <>
        <p>当前生效版本 {info.effective ? `${info.effective.id}（${info.effective.runtime}）` : '未启用 QSign'}</p>
        <p>已保存待应用 {info.saved ? `${info.saved.id}（${info.saved.runtime}）` : '与生效版本相同'}{info.restartRequired ? ' · 需要重启进程' : ''}</p>
        {info.savedError && <p className="text-red-500">{info.savedError}</p>}
        <p>远端版本 未报告（当前签名服务没有可证明 QQ 运行时版本的接口）</p>
        {info.managed.managed && <p className="text-amber-600">
          版本配置由 Docker 环境管理（{info.managed.source === 'file' ? '外部 JSON 文件' : '内置预设'}），版本选择已锁定；下方仍可修改连接与恢复设置。
        </p>}
        {!managed && <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="ga-profile-preset">内置版本</label>
          <select id="ga-profile-preset" className="rounded border border-theme-divider bg-transparent px-2 py-1" defaultValue=""
            onChange={(event) => { const preset = info.presets.find(item => item.id === event.target.value); if (preset) selectPreset(preset) }}>
            <option value="" disabled>选择内置预设</option>
            {info.presets.map(preset => <option key={preset.id} value={preset.id}>{preset.id}（{preset.runtime}）</option>)}
          </select>
          <span className="text-xs text-theme-muted">内置预设与导入内容完全一致时复用原有默认会话</span>
        </div>}
        {/* 受管模式只禁止保存目标版本，候选文件的只读预览入口必须保留。 */}
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="ga-profile-file">导入版本 JSON</label>
          <input id="ga-profile-file" type="file" accept=".json,application/json" className="text-xs"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              ++sequence.preview
              const selectedSequence = sequence.preview
              setPreviewError('')
              setCandidate(null)
              setBusy(false)
              if (!file) return
              if (file.size > MAX_PROFILE_BYTES) { setPreviewError(`版本配置文件不能超过 ${MAX_PROFILE_BYTES} 字节`); return }
              void file.text().then(text => preview(text, selectedSequence)).catch(() => {
                if (selectedSequence === sequence.preview) setPreviewError('读取文件失败')
              })
            }} />
        </div>
        {previewError && <p className="text-red-500">{previewError}</p>}
        {candidate && <div className="rounded border border-theme-divider p-2 space-y-1">
          <p>候选版本 {candidate.preview.profile.id}（{candidate.preview.profile.runtime}）</p>
          <p>适配器 {candidate.preview.profile.adapter} v{candidate.preview.profile.adapterVersion} · QQ {candidate.preview.profile.version} build {candidate.preview.profile.build}</p>
          {candidate.preview.profile.profileFingerprintShort && <p>协议配置指纹 {candidate.preview.profile.profileFingerprintShort}… · 会话命名空间 {candidate.preview.profile.sessionNamespace}</p>}
          <p className="text-xs text-theme-muted">{candidate.preview.verification}</p>
          {candidate.preview.restartRequired && <p className="text-amber-600">保存后需要重启进程才会生效</p>}
          {!managed && <div className="flex justify-end">
            <button type="button" disabled={busy || config.saving} className="btn-primary px-3 py-1.5 text-sm" onClick={() => void saveProfile(candidate.document)}>保存此版本</button>
          </div>}
        </div>}
      </>}
    </div>
    <SchemaForm schema={formSchema} value={draft} fields={['sign']} errors={config.errors}
      onChange={value => setDraft(value.sign?.provider === 'qsign' ? { ...value, mode: 'direct', protocol: 'linux' } : value)}
      onClearSecret={path => config.clearSecret(path)} />
    {config.error && <p className="text-sm text-red-500">{config.error}</p>}
    <div className="flex justify-end gap-2">
      <button type="button" disabled={config.saving} className="btn-glass px-3 py-1.5" onClick={() => { ++sequence.preview; setCandidate(null); setPreviewError(''); setBusy(false); setDraft(null) }}>取消</button>
      <button type="button" disabled={config.saving} className="btn-primary px-3 py-1.5" onClick={() => void saveDraft()}>保存</button>
    </div>
  </div>
}
