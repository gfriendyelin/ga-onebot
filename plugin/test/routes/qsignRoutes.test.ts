import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { createAuthTokenRoutes } from '../../src/authTokenRoutes'
import { createLoginInfoRoutes, createSignProfileRoutes, createSignStatusRoutes, createSupportedProtocolsRoutes } from '../../src/loginInfoRoutes'
import { mountSigningSelection, normalizeSigningSelection, setSavedSigningSelection, signingUpdateRequiresRestart } from '../../src/qqProtocol/direct-lib/signing/selection'
import { DEFAULT_PROFILE_DOCUMENT } from '../../src/qqProtocol/direct-lib/qsign/profile-document'
import { authTokenUtil } from '../../src/support/authToken'
import { getProtocol } from '../../src/support/utils/environment'

vi.mock('../../src/native', () => ({ getNativeQQUnsupportedReason: () => { throw new Error('QSign should not inspect Native addon') } }))
vi.mock('../../src/support/authToken', () => ({ authTokenUtil: { setToken: vi.fn(), reload: vi.fn(() => { throw new Error('QSign should not read official tokens') }) } }))
const key = Symbol.for('@luckylillia/plugin-nt-protocol/signing-selection')
const roots: string[] = []
afterEach(() => { Reflect.deleteProperty(globalThis, key); setSavedSigningSelection({ sign: { provider: 'native' } }); vi.unstubAllGlobals(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  vi.mocked(getProtocol).mockReturnValue('linux')
  const owner = mountSigningSelection(normalizeSigningSelection({ sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'private-key', runtime: 'linux-3.2.36-55173' } } }))
  owner.setStatus(() => ({ provider: 'qsign', phase: 'prelogin', channelPending: 0, restartRequired: false, recoveryRequired: false }))
  const protocol = { selfInfo: { online: false, uin: '', uid: '', nick: '' }, authTokenStatus: { loginError: '' }, checkAuthToken: vi.fn(), recoverSigning: vi.fn(async () => {}) }
  const ctx = { qqProtocol: protocol, get: () => protocol } as unknown as Context
  const app = new Hono().route('/', createAuthTokenRoutes(ctx)).route('/', createLoginInfoRoutes(ctx)).route('/', createSupportedProtocolsRoutes()).route('/', createSignStatusRoutes(ctx)).route('/', createSignProfileRoutes(ctx))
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
  it('reports the effective profile, built-in presets and unreported remote version', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ga-profile-routes-')); roots.push(root)
    vi.stubEnv('LLBOT_DATA_DIR', root)
    const { app } = fixture()
    const first = await (await app.request('/sign/profile')).json()
    expect(first.data.effective).toMatchObject({ id: 'linux-3.2.36-55173', runtime: 'linux-3.2.36-55173', builtin: true })
    expect(first.data.managed).toEqual({ managed: false })
    expect(first.data.remoteVersion).toBe('unreported')
    expect(first.data.presets[0]).toMatchObject({ id: 'linux-3.2.36-55173', runtime: 'linux-3.2.36-55173', document: { schemaVersion: 1 } })
    expect(JSON.stringify(first)).not.toContain('private-key')

    const instance = path.join(root, 'instances', 'default')
    mkdirSync(instance, { recursive: true })
    writeFileSync(path.join(instance, '.ga-managed-profile.json'), JSON.stringify({ schemaVersion: 1, source: 'preset', profileId: 'linux-3.2.36-55173', profileFingerprint: 'a'.repeat(64) }))
    const managed = await (await app.request('/sign/profile')).json()
    expect(managed.data.managed).toMatchObject({ managed: true, source: 'preset', profileId: 'linux-3.2.36-55173' })
  })
  it('previews an uploaded JSON without saving, logging in or trusting its claimed identity', async () => {
    const { app, protocol } = fixture()
    const qsignConfig = { sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', apiKey: 'private-key', runtime: 'linux-3.2.36-55173' } } }
    const before = signingUpdateRequiresRestart(qsignConfig)
    const headers = { 'content-type': 'application/json' }
    const body = JSON.stringify({ content: JSON.stringify(DEFAULT_PROFILE_DOCUMENT) })
    const preview = await app.request('/sign/profile/preview', { method: 'POST', headers, body })
    expect(preview.status).toBe(200)
    const data = await preview.json()
    expect(data.data).toMatchObject({ matchesBuiltin: true, remoteVersion: 'unreported', restartRequired: false })
    expect(data.data.verification).toContain('内置 55173')
    expect(data.data.profile).toMatchObject({ id: 'linux-3.2.36-55173', profileFingerprintShort: '8ca30689359b' })
    expect(JSON.stringify(data)).not.toContain('private-key')
    expect(signingUpdateRequiresRestart(qsignConfig)).toBe(before)
    expect(protocol.recoverSigning).not.toHaveBeenCalled()

    const invalid = await app.request('/sign/profile/preview', { method: 'POST', headers, body: JSON.stringify({ content: '{bad' }) })
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).code).toBe('PROFILE_JSON_INVALID')
    const cross = await app.request('/sign/profile/preview', { method: 'POST', headers: { ...headers, 'sec-fetch-site': 'cross-site' }, body })
    expect(cross.status).toBe(403)
    const huge = await app.request('/sign/profile/preview', { method: 'POST', headers, body: JSON.stringify({ content: 'x'.repeat(65537) }) })
    expect(huge.status).toBe(400)
    const wrongType = await app.request('/sign/profile/preview', { method: 'POST', headers: { 'content-type': 'text/plain' }, body })
    expect(wrongType.status).toBe(403)
  })
  it('rejects a custom profile that reuses the built-in id with different content', async () => {
    const { app } = fixture()
    const tampered = { ...DEFAULT_PROFILE_DOCUMENT, qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, build: 60000, qua: 'V1_LNX_NQ_3.2.36_60000_GW_B' } }
    const response = await app.request('/sign/profile/preview', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: JSON.stringify(tampered) }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ success: false, code: 'PROFILE_ID_CONFLICT', field: 'id' })
  })
  it('displays a normalized saved selection without re-parsing it as a raw document', async () => {
    const { app } = fixture()
    const custom = {
      ...DEFAULT_PROFILE_DOCUMENT, id: 'linux-3.2.40-60000',
      qq: { ...DEFAULT_PROFILE_DOCUMENT.qq, version: '3.2.40', build: 60000, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
    }
    setSavedSigningSelection({ mode: 'direct', protocol: 'linux', sign: { provider: 'qsign', qsign: { baseUrl: 'http://127.0.0.1:18080', profile: custom } } })
    const result = await (await app.request('/sign/profile')).json()
    expect(result.data.savedError).toBeUndefined()
    expect(result.data.saved).toMatchObject({ id: 'linux-3.2.40-60000', runtime: 'linux-3.2.40-60000', adapter: 'qsign-linux', adapterVersion: 1 })
  })
})
