import React, { useState } from 'react'
import type { SigningStatus } from '../qqProtocol/direct-lib/signing/types'
import { signingAdvice } from '../qqProtocol/direct-lib/signing/advice'

const phases: Record<string, string> = {
  idle: '等待启动', preparing: '正在连接签名服务', ready: '签名服务已准备', 'waiting-connection': '等待QQ连接',
  prelogin: '签名服务已连接，可扫码登录', authenticating: '正在准备登录', 'channel-preparing': '正在建立安全通道',
  registering: '正在注册上线', online: '签名服务运行中', suspended: 'QQ连接已断开', error: '签名服务发生错误',
  'recovery-required': '签名服务需要人工恢复', closed: '签名服务已停止',
}
const recoveryStages: Record<string, string> = {
  disabled: '自动恢复未启用或未取得数据卷进程锁', unmanaged: '当前设备尚未接管', ready: '自动恢复已准备',
  'closing-client': '正在释放旧客户端',
  'waiting-network': '正在等待签名服务', prepared: '已备份恢复记录', closing: '正在重建当前设备会话',
  closed: '正在替换旧设备记录', initializing: '正在恢复 QQ 登录', 'awaiting-login': '等待扫码登录',
  verifying: '正在验证上线和心跳', uncertain: '关闭请求结果不明确，请确认旧请求已结束', paused: '恢复已暂停，请检查原因', recovered: '已自动恢复并验证上线',
}
export default function QSignStatus({ status, onRecover, onRefresh }: { status: SigningStatus; onRecover?: (adopt: boolean) => Promise<void>; onRefresh?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const recover = async (adopt: boolean) => {
    if (!window.confirm(adopt ? '确认旧容器和其他主机上的副本已停止，当前设备由本实例独占管理，并开始恢复？' : '确认当前设备没有其他使用者、上一次关闭请求已结束，并重新尝试恢复？')) return
    setBusy(true); setError('')
    try { await onRecover?.(adopt); onRefresh?.() }
    catch (error) { setError(error instanceof Error ? error.message : '恢复请求失败') }
    finally { setBusy(false) }
  }
  return <div className="mb-4 rounded-xl border border-theme-divider p-3 text-sm text-theme-secondary" role="status">
    <p>{status.provider === 'qsign' ? `QSign · ${status.profile ? status.profile.runtime : '已选择'}` : 'Native'}：{phases[status.phase] || status.phase}</p>
    {status.profile && <div className="mt-1 space-y-0.5 text-xs">
      <p>版本配置 {status.profile.id} · 适配器 {status.profile.adapter} v{status.profile.adapterVersion}
        {status.profile.builtin ? ' · 内置预设' : ' · 自定义配置（未实测）'}</p>
      <p>协议配置指纹 {status.profile.profileFingerprintShort}… · 会话命名空间 {status.profile.sessionNamespace}</p>
      <p>远端版本 未报告：签名服务没有可证明 QQ 运行时版本的接口，不据此声称版本匹配。</p>
    </div>}
    {status.restartRequired && <p className="mt-1 text-amber-600">签名配置已保存，重启LLBot进程后生效。当前继续使用原配置。</p>}
    {status.recovery?.profileMismatch && <p className="mt-1 text-red-500">
      当前设备仍绑定旧版本 {status.recovery.profileMismatch.oldRuntime || '（未记录）'}
      {status.recovery.profileMismatch.stage ? `（恢复阶段 ${status.recovery.profileMismatch.stage}）` : ''}，请先切回旧配置完成收尾后再使用 {status.recovery.profileMismatch.newRuntime}。
    </p>}
    {status.lastError && <p className="mt-1 text-red-500">{status.lastError.message}</p>}
    {status.recovery && <div className="mt-2 space-y-1">
      <p>{recoveryStages[status.recovery.stage] || status.recovery.stage} · 恢复尝试 {status.recovery.attempt}/3</p>
      {status.recovery.lastError && <p className="text-red-500">恢复错误 {status.recovery.lastError}</p>}
      <div className="flex gap-2">
        {onRefresh && <button type="button" className="btn-glass px-3 py-1.5" onClick={onRefresh}>重新检查</button>}
        {onRecover && status.recovery.canAdopt && <button type="button" disabled={busy} className="btn-primary px-3 py-1.5" onClick={() => void recover(true)}>接管并恢复当前设备</button>}
        {onRecover && status.recovery.canRetry && ['paused', 'uncertain'].includes(status.recovery.stage) && <button type="button" disabled={busy} className="btn-primary px-3 py-1.5" onClick={() => void recover(false)}>重试当前设备恢复</button>}
      </div>
      {error && <p className="text-red-500">{error}</p>}
    </div>}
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
