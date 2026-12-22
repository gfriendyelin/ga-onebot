import { Context } from 'cordis'
import { Hono } from 'hono'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { currentNativeQQ, getProtocol, isNativeQQMode } from './support/utils/environment'
import { getSupportedLoginMethods, isMobileProtocol } from './qqProtocol/direct-lib/profiles'
import { fetchSupportedProtocols } from './qqProtocol/direct-lib/supportedProtocols'
import { detectQQPath } from './qqPath'
import { getNativeQQUnsupportedReason } from './native'
import { getSavedSigningSelection, getSigningSelection, isQSignSelected, selectedSigningStatus } from './qqProtocol/direct-lib/signing/selection'
import { SigningError } from './qqProtocol/direct-lib/signing/types'
import { BUILTIN_PROFILE_DOCUMENTS, profileSummary, type ResolvedQSignProfile } from './qqProtocol/direct-lib/qsign/profile-adapters'
import { DEFAULT_PROFILE_DOCUMENT, profileRuntime } from './qqProtocol/direct-lib/qsign/profile-document'
import { previewProfileText, resolveProfileDocument } from './qqProtocol/direct-lib/qsign/profile-node'

/** The account and the login method as the NTQQ page shows them, and whether the protocol runs. */
export function createLoginInfoRoutes(ctx: Context): Hono {
  const router = new Hono()

  router.get('/login-info', async (c) => {
    const protocol = ctx.get('qqProtocol')
    const nativeQQ = isNativeQQMode()
    const activeProtocol = getProtocol()
    const nativeQQUnsupportedReason = isQSignSelected() ? undefined : getNativeQQUnsupportedReason()
    const nativeQQSupported = !nativeQQUnsupportedReason
    // The protocol's own record of the account: with the protocol off there is none
    const account = protocol?.selfInfo ?? { uid: '', uin: '', nick: '', online: false }
    // The bridge's state is NativeQQ's: its session, QQ's process, the account
    const status = nativeQQ ? await protocol?.bridgeStatus?.().catch(() => undefined) : undefined
    return c.json({
      success: true,
      data: {
        ...account,
        mode: nativeQQ ? 'native' : 'direct',
        ntProtocol: !!protocol,
        nativeQQSupported,
        ...nativeQQUnsupportedReason && { nativeQQUnsupportedReason },
        protocol: activeProtocol,
        sign: selectedSigningStatus(),
        loginMethod: !nativeQQ && isMobileProtocol(activeProtocol) ? 'password' : 'qr',
        loginMethods: nativeQQ ? ['qr'] : getSupportedLoginMethods(activeProtocol, getSigningSelection().provider),
        ...nativeQQ && { nativeQQ: { qqPath: currentNativeQQ().qqPath, connected: !!protocol?.get_is_connected(), ...status && { status } } },
      },
    })
  })

  return router
}

/** The QQ the bridge starts when no path is set, for the login method form; platform says what QQ's file is called */
export function createQQPathRoutes(): Hono {
  const router = new Hono()
  router.get('/nativeqq/qq-path', async (c) => {
    const unsupportedReason = getNativeQQUnsupportedReason()
    const supported = !unsupportedReason
    return c.json({
      success: true,
      data: {
        detected: supported ? (await detectQQPath() ?? null) : null,
        platform: process.platform,
        supported,
        ...unsupportedReason && { reason: unsupportedReason },
      },
    })
  })
  return router
}

/** Pure-protocol IDs allowed by the sign server's `GET /api/sign/info` QUA allowlist. */
export function createSupportedProtocolsRoutes(): Hono {
  const router = new Hono()
  router.get('/direct/supported-protocols', async (c) => {
    const refresh = c.req.query('refresh') === '1'
    const data = await fetchSupportedProtocols({ forceRefresh: refresh })
    c.header('Cache-Control', 'no-store')
    return c.json({ success: true, data })
  })
  return router
}

function dataDirectory(): string {
  return process.env.LLBOT_DATA_DIR || path.resolve('data')
}

/** 受管启动过程写入的来源标记；WebUI 用它决定是否禁用版本选择。 */
function managedProfile(): { managed: boolean; source?: string; profileId?: string; profileFingerprint?: string } {
  const file = path.join(dataDirectory(), 'instances', 'default', '.ga-managed-profile.json')
  if (!existsSync(file)) return { managed: false }
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    if (value?.schemaVersion !== 1 || !['preset', 'file'].includes(String(value.source))) return { managed: false }
    return {
      managed: true,
      source: String(value.source),
      profileId: typeof value.profileId === 'string' ? value.profileId : undefined,
      profileFingerprint: typeof value.profileFingerprint === 'string' ? value.profileFingerprint : undefined,
    }
  } catch {
    return { managed: false }
  }
}

/** 已保存值（磁盘期望配置），不代表当前进程生效快照。 */
function savedProfile(ctx?: Context): { profile?: ResolvedQSignProfile; error?: string } {
  const saved = getSavedSigningSelection()
  const qsign = saved?.provider === 'qsign'
    ? saved.qsign
    : (() => {
        const service = ctx?.get?.('config') as { get?: () => { sign?: { provider?: string; qsign?: Record<string, unknown> } } } | undefined
        const config = service?.get?.()
        return config?.sign?.provider === 'qsign' ? config.sign.qsign : undefined
      })()
  if (!qsign) return {}
  try {
    if (qsign.profile !== undefined) {
      // 规范化后的 SigningSelection 里已经是 ResolvedQSignProfile；原始配置仍是普通文档。
      const raw = qsign.profile as unknown as { document?: unknown; profileFingerprint?: unknown }
      const snapshot = raw && typeof raw === 'object' && raw.document !== undefined ? raw : undefined
      const resolved = resolveProfileDocument(snapshot ? snapshot.document : qsign.profile)
      if (snapshot && typeof snapshot.profileFingerprint === 'string' && snapshot.profileFingerprint !== resolved.profileFingerprint) {
        return { error: '已保存的 QSign 版本指纹与内容不一致' }
      }
      return { profile: resolved }
    }
    if (qsign.runtime === profileRuntime(DEFAULT_PROFILE_DOCUMENT)) return { profile: resolveProfileDocument(DEFAULT_PROFILE_DOCUMENT) }
    return { error: '已保存的 QSign runtime 不是已知的版本配置' }
  } catch (error) {
    return { error: error instanceof Error ? error.message : '已保存的 QSign 版本配置无效' }
  }
}

export function createSignProfileRoutes(ctx?: Context): Hono {
  const router = new Hono()
  router.get('/sign/profile', (c) => {
    c.header('Cache-Control', 'no-store')
    const selection = getSigningSelection()
    const effective = selection.provider === 'qsign' ? selection.qsign.profile : undefined
    const saved = savedProfile(ctx)
    const status = selectedSigningStatus()
    return c.json({
      success: true,
      data: {
        effective: effective ? profileSummary(effective) : null,
        saved: saved.profile ? profileSummary(saved.profile) : null,
        ...(saved.error ? { savedError: saved.error } : {}),
        managed: managedProfile(),
        presets: Object.keys(BUILTIN_PROFILE_DOCUMENTS).map(id => ({ id, runtime: profileRuntime(BUILTIN_PROFILE_DOCUMENTS[id]), document: BUILTIN_PROFILE_DOCUMENTS[id] })),
        restartRequired: status.restartRequired,
        // 当前 QSign 没有可证明远端 QQ 版本的接口。
        remoteVersion: 'unreported',
      },
    })
  })
  router.post('/sign/profile/preview', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.header('sec-fetch-site') === 'cross-site' || !c.req.header('content-type')?.startsWith('application/json')) {
      return c.json({ success: false, message: '请从 WebUI 预览版本配置' }, 403)
    }
    let body: { content?: unknown }
    try { body = await c.req.json() } catch { return c.json({ success: false, message: '请求格式错误' }, 400) }
    if (typeof body?.content !== 'string' || body.content.length === 0 || body.content.length > 65536) {
      return c.json({ success: false, message: '版本配置内容必须是 1 至 65536 字符的 JSON 文本' }, 400)
    }
    let resolved: ResolvedQSignProfile
    try {
      resolved = previewProfileText(body.content)
    } catch (error) {
      const code = (error as { code?: string })?.code ?? 'PROFILE_INVALID'
      const field = (error as { field?: string })?.field
      return c.json({ success: false, code, ...(field ? { field } : {}), message: error instanceof Error ? error.message : '版本配置无效' }, 400)
    }
    const selection = getSigningSelection()
    const effective = selection.provider === 'qsign' ? selection.qsign.profile : undefined
    const builtin = resolved.document.id === DEFAULT_PROFILE_DOCUMENT.id && resolved.profileFingerprint === resolveProfileDocument(DEFAULT_PROFILE_DOCUMENT).profileFingerprint
    return c.json({
      success: true,
      data: {
        profile: profileSummary(resolved),
        restartRequired: !effective || effective.profileFingerprint !== resolved.profileFingerprint,
        verification: builtin ? '与内置 55173 配置完全一致，来源仍是导入文件' : '自定义配置尚未实测，只证明配置机制可用',
        matchesBuiltin: builtin,
        remoteVersion: 'unreported',
      },
    })
  })
  return router
}

export function createSignStatusRoutes(ctx?: Context): Hono {
  return new Hono()
    .get('/sign/status', c => { c.header('Cache-Control', 'no-store'); return c.json({ success: true, data: selectedSigningStatus() }) })
    .post('/sign/recover', async c => {
      c.header('Cache-Control', 'no-store')
      if (!isQSignSelected() || !ctx) return c.json({ success: false, message: 'QSign 未启用' }, 409)
      if (c.req.header('x-ga-recovery') !== '1' || c.req.header('sec-fetch-site') === 'cross-site' ||
        !c.req.header('content-type')?.startsWith('application/json')) return c.json({ success: false, message: '请从 WebUI 操作恢复' }, 403)
      let body: { action?: string; confirmExclusive?: boolean }
      try { body = await c.req.json() } catch { return c.json({ success: false, message: '请求格式错误' }, 400) }
      if (!body || !['adopt', 'retry'].includes(body.action ?? '') || body.confirmExclusive !== true) return c.json({ success: false, message: '请先确认旧副本已停止且当前设备由本实例独占管理' }, 400)
      const protocol = ctx.get('qqProtocol') as unknown as { recoverSigning?(adopt: boolean): Promise<void> } | undefined
      if (!protocol?.recoverSigning) return c.json({ success: false, message: '协议尚未准备好' }, 409)
      try { await protocol.recoverSigning(body.action === 'adopt') }
      catch (error) { return c.json({ success: false, message: error instanceof SigningError ? error.message : '恢复检查失败，请查看本机状态' }, 409) }
      return c.json({ success: true, data: selectedSigningStatus() }, 202)
    })
}

/** Login metadata routes live with the enabled plugin and disappear when it is disabled. */
export const LoginInfoRoutes = {
  name: 'webui-nt-login-info-routes',
  inject: ['webuiServer'],
  apply(ctx: Context) {
    ctx.webuiServer.route('/api/sign/status', new Hono().route('/api', createSignStatusRoutes(ctx)))
    ctx.webuiServer.route('/api/sign/recover', new Hono().route('/api', createSignStatusRoutes(ctx)))
    ctx.webuiServer.route('/api/sign/profile', new Hono().route('/api', createSignProfileRoutes(ctx)))
    ctx.webuiServer.route('/api/sign/profile/preview', new Hono().route('/api', createSignProfileRoutes(ctx)))
    ctx.webuiServer.route('/api/login-info', new Hono().route('/api', createLoginInfoRoutes(ctx)))
    ctx.webuiServer.route('/api/nativeqq/qq-path', new Hono().route('/api', createQQPathRoutes()))
    ctx.webuiServer.route('/api/direct/supported-protocols', new Hono().route('/api', createSupportedProtocolsRoutes()))
  },
}
