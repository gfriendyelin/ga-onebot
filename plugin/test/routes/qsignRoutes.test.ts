import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { createAuthTokenRoutes } from '../../src/authTokenRoutes'
import { createLoginInfoRoutes, createSignStatusRoutes, createSupportedProtocolsRoutes } from '../../src/loginInfoRoutes'
import { mountSigningSelection, normalizeSigningSelection, signingUpdateRequiresRestart } from '../../src/qqProtocol/direct-lib/signing/selection'
import { authTokenUtil } from '../../src/support/authToken'
import { getProtocol } from '../../src/support/utils/environment'

vi.mock('../../src/native', () => ({ getNativeQQUnsupportedReason: () => { throw new Error('QSign should not inspect Native addon') } }))
vi.mock('../../src/support/authToken', () => ({ authTokenUtil: { setToken: vi.fn(), reload: vi.fn(() => { throw new Error('QSign should not read official tokens') }) } }))
const key = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')
afterEach(() => { Reflect.deleteProperty(globalThis, key); vi.unstubAllGlobals() })
function fixture() {
  vi.mocked(getProtocol).mockReturnValue('linux')
  const owner = mountSigningSelection(normalizeSigningSelection({ sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'private-key', runtime: 'linux-3.2.36-55173' } } }))
  owner.setStatus(() => ({ provider: 'qsign', phase: 'prelogin', channelPending: 0, restartRequired: false, recoveryRequired: false }))
  const protocol = { selfInfo: { online: false, uin: '', uid: '', nick: '' }, authTokenStatus: { loginError: '' }, checkAuthToken: vi.fn(), recoverSigning: vi.fn(async () => {}) }
  const ctx = { qqProtocol: protocol, get: () => protocol } as unknown as Context
  const app = new Hono().route('/', createAuthTokenRoutes(ctx)).route('/', createLoginInfoRoutes(ctx)).route('/', createSupportedProtocolsRoutes()).route('/', createSignStatusRoutes(ctx))
  return { app, protocol }
}

describe('QSign login routes', () => {
  it('requires a WebUI JSON request and explicit exclusive-device acknowledgement before adoption', async () => {
    const { app, protocol } = fixture()
    const body = JSON.stringify({ action: 'adopt', confirmExclusive: true })
    expect((await app.request('/sign/recover', { method: 'POST', body })).status).toBe(403)
    const headers = { 'content-type': 'application/json', 'x-ga-recovery': '1' }
    expect((await app.request('/sign/recover', { method: 'POST', headers: { ...headers, 'sec-fetch-site': 'cross-site' }, body })).status).toBe(403)
    expect((await app.request('/sign/recover', { method: 'POST', headers, body: '{bad' })).status).toBe(400)
    expect((await app.request('/sign/recover', { method: 'POST', headers, body: JSON.stringify({ action: 'adopt' }) })).status).toBe(400)
    expect(protocol.recoverSigning).not.toHaveBeenCalled()
    const accepted = await app.request('/sign/recover', { method: 'POST', headers, body })
    expect(accepted.status).toBe(202)
    expect(accepted.headers.get('cache-control')).toBe('no-store')
    expect(protocol.recoverSigning).toHaveBeenCalledExactlyOnceWith(true)
  })
  it('marks official credentials inapplicable and rejects writes before parsing or touching files', async () => {
    const { app, protocol } = fixture()
    const status = await (await app.request('/auth-token/status')).json()
    expect(status.data).toMatchObject({ applicable: false, hasToken: false, online: false })
    const posted = await app.request('/auth-token', { method: 'POST', body: '{invalid-json' })
    expect(posted.status).toBe(400)
    expect(authTokenUtil.setToken).not.toHaveBeenCalled()
    expect(protocol.checkAuthToken).not.toHaveBeenCalled()
  })
  it('offers only Linux QR and exposes status without secrets or official manager calls', async () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No official HTTP allowed') }))
    const { app } = fixture()
    const login = await (await app.request('/login-info')).json()
    expect(login.data).toMatchObject({ protocol: 'linux', loginMethod: 'qr', loginMethods: ['qr'], sign: { provider: 'qsign', phase: 'prelogin' }, online: false })
    const capabilities = await (await app.request('/direct/supported-protocols?refresh=1')).json()
    expect(capabilities.data).toMatchObject({ source: 'qsign', protocols: ['linux'] })
    expect(fetch).not.toHaveBeenCalled()
    signingUpdateRequiresRestart({ provider: 'native' })
    const status = await app.request('/sign/status')
    expect(status.headers.get('cache-control')).toBe('no-store')
    const data = await status.json()
    expect(data.data).toMatchObject({ provider: 'qsign', restartRequired: true, phase: 'prelogin' })
    expect(JSON.stringify(data)).not.toContain('private-key')
  })
})
