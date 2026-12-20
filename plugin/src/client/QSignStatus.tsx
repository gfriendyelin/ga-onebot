import React from 'react'
import type { SigningStatus } from '../qqProtocol/direct-lib/signing/types'

const phases: Record<string, string> = {
  idle: '等待启动', preparing: '正在连接签名服务', ready: '签名服务已准备', 'waiting-connection': '等待QQ连接',
  prelogin: '签名服务已连接，可扫码登录', authenticating: '正在准备登录', 'channel-preparing': '正在建立安全通道',
  registering: '正在注册上线', online: '签名服务运行中', suspended: 'QQ连接已断开', error: '签名服务发生错误',
  'recovery-required': '签名服务需要人工恢复', closed: '签名服务已停止',
}
export default function QSignStatus({ status }: { status: SigningStatus }) {
  return <div className="mb-4 rounded-xl border border-theme-divider p-3 text-sm text-theme-secondary" role="status">
    <p>{status.provider === 'qsign' ? 'QSign · Linux 55173' : 'Native'}：{phases[status.phase] || status.phase}</p>
    {status.restartRequired && <p className="mt-1 text-amber-600">签名配置已保存，重启LLBot进程后生效。当前继续使用原配置。</p>}
    {status.recoveryRequired && <p className="mt-1 text-red-500">请先停止旧实例并恢复专用签名服务，再按交付文档检查本地恢复记录。</p>}
    {status.lastError && <p className="mt-1 text-red-500">{status.lastError.message}</p>}
  </div>
}
