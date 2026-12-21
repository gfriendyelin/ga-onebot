import React from 'react'
import type { SigningStatus } from '../qqProtocol/direct-lib/signing/types'
import { signingAdvice } from '../qqProtocol/direct-lib/signing/advice'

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
    {status.lastError && <p className="mt-1 text-red-500">{status.lastError.message}</p>}
    {status.provider === 'qsign' && <div className="mt-2 space-y-1">
      <p>{signingAdvice(status)}</p>
      {status.lastError?.details && <p>错误位置 {status.lastError.details.endpoint || status.lastError.details.operation}
        {status.lastError.details.httpStatus && ` · HTTP ${status.lastError.details.httpStatus}`}
        {status.lastError.details.systemCode && ` · ${status.lastError.details.systemCode}`}</p>}
      {status.diagnostics && <details className="mt-2">
        <summary className="cursor-pointer">本机只读检查</summary>
        <p>生效中的 API Key {status.diagnostics.apiKeyConfigured ? '已设置，尚未核对是否匹配' : '为空，请确认服务端是否启用认证'}</p>
        <p>状态目录 {status.diagnostics.directoryPresent === undefined ? '无法确认' : status.diagnostics.directoryPresent ? '存在' : '未找到'}</p>
        <p>当前进程持有设备锁 {status.diagnostics.leaseHeld ? '是' : '否'}</p>
        <p>当前设备的锁文件 {status.diagnostics.lockPresent === undefined ? '尚未确认' : status.diagnostics.lockPresent ? '存在' : '未找到'}</p>
        <p>当前设备的恢复记录 {status.diagnostics.recoveryRecordPresent === undefined ? '尚未确认' : status.diagnostics.recoveryRecordPresent ? '存在' : '未找到'}</p>
        {status.diagnostics.filesystemError && <p>读取失败 {status.diagnostics.filesystemError.operation} · {status.diagnostics.filesystemError.systemCode}</p>}
        <p>检查不发起登录或远端请求。运行中存在锁和恢复记录属于正常情况。</p>
      </details>}
    </div>}
  </div>
}
