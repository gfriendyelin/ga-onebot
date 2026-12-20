import React, { useState } from 'react'
import { SchemaForm, type PluginConfigState } from '@luckylillia-dev/plugin-sdk/webui'
import type { NTProtocolConfig } from '../support/types'

export default function SigningSettings({ config }: { config: PluginConfigState<NTProtocolConfig> }) {
  const [draft, setDraft] = useState<NTProtocolConfig | null>(null)
  if (!config.value) return null
  if (!draft) return <div className="mb-4 text-right"><button type="button" className="btn-glass px-3 py-1.5 text-sm" onClick={() => setDraft(config.value)}>签名设置</button></div>
  return <div className="mb-4 rounded-xl border border-theme-divider p-4 space-y-3">
    <p className="text-sm text-theme-secondary">修改签名设置后需重启LLBot进程。QSign仅支持Linux 55173扫码登录，首次使用需要单独扫码。</p>
    <SchemaForm schema={config.schema} value={draft} fields={['sign']} errors={config.errors}
      onChange={value => setDraft(value.sign?.provider === 'qsign' ? { ...value, mode: 'direct', protocol: 'linux' } : value)}
      onClearSecret={path => config.clearSecret(path)} />
    {config.error && <p className="text-sm text-red-500">{config.error}</p>}
    <div className="flex justify-end gap-2">
      <button type="button" disabled={config.saving} className="btn-glass px-3 py-1.5" onClick={() => setDraft(null)}>取消</button>
      <button type="button" disabled={config.saving} className="btn-primary px-3 py-1.5" onClick={async () => {
        const selected = draft.sign?.provider === 'qsign' ? { mode: 'direct' as const, protocol: 'linux' as const } : {}
        if (await config.save({ ...config.value!, sign: draft.sign, ...selected }, { message: '签名设置已保存，请重启LLBot进程后使用' })) setDraft(null)
      }}>保存</button>
    </div>
  </div>
}
