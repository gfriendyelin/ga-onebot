import type { SigningStatus } from './types'

/** Local status only. Never probes or resets the signer. */
export function signingAdvice(status: SigningStatus): string {
  switch (status.lastError?.code) {
    case 'AUTH_REJECTED':
      return '核对 QSIGN_API_KEY 与签名服务 API Token 是否一致，并检查反向代理的认证规则和 Authorization 转发。修改容器环境变量后需重建容器并沿用原数据目录。'
    case 'DEVICE_IN_USE':
      return '当前设备已有锁。先正常停止旧容器、重复实例和其他主机上的副本，再检查对应设备记录。不能只凭 PID 判断或直接删锁。'
    case 'RECOVERY_RECORD_PRESENT':
      return '检测到当前设备的恢复记录。先停止所有旧实例，备份数据并核实专用签名会话状态，确认恢复后再移走对应记录。'
    case 'LOCAL_STATE_ERROR':
      return '检查数据卷是否可写、PUID/PGID、NAS ACL、剩余空间与配额。修正后检查当前设备记录，保留登录凭据。'
    default:
      return status.recoveryRequired
        ? '上一次操作结果尚未确认。先停止旧实例并核实专用签名会话，再按 README 检查本地记录。'
        : '运行中的实例通常同时持有锁和恢复记录。这些检查无法确认远端会话或实际写权限。'
  }
}
