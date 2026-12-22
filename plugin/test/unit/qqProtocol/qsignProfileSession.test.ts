import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SessionInfo } from '../../../src/qqProtocol/direct-lib/client'
import { getSessionFilePathForUin, listAvailableSessions, loadSession, saveSession, deleteSession, persistedToSessionInfo, type QSignSessionScope } from '../../../src/qqProtocol/direct-lib/session'
import { DEFAULT_SESSION_NAMESPACE, DEFAULT_PROFILE_FINGERPRINT } from '../../../src/qqProtocol/direct-lib/qsign/profile-identity'
import { resolveProfileDocument } from '../../../src/qqProtocol/direct-lib/qsign/profile-node'
import { DEFAULT_PROFILE_DOCUMENT } from '../../../src/qqProtocol/direct-lib/qsign/profile-document'
import { getProtocol, isDockerEnvironment } from '../../../src/support/utils/environment'

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({ loadMachineGuidSync: () => Buffer.alloc(16, 0x11) }))

const guid = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
const custom = {
  schemaVersion: 1,
  id: 'linux-3.2.40-60000',
  adapter: 'qsign-linux',
  adapterVersion: 1,
  qq: { version: '3.2.40', build: 60000, appId: 1600001615, subAppId: 537404842, appClientVersion: 13172, qua: 'V1_LNX_NQ_3.2.40_60000_GW_B' },
} as const
const customResolved = resolveProfileDocument(custom)
const customScope: QSignSessionScope = {
  sessionProfile: customResolved.sessionNamespace as QSignSessionScope['sessionProfile'],
  profileFingerprint: customResolved.profileFingerprint,
  runtime: customResolved.runtime,
}
const defaultScope: QSignSessionScope = {
  sessionProfile: DEFAULT_SESSION_NAMESPACE,
  profileFingerprint: DEFAULT_PROFILE_FINGERPRINT,
  runtime: 'linux-3.2.36-55173',
}
let account = 0
let uin = ''
const sessions: string[] = []
const session = (): SessionInfo => ({
  uin, uid: 'u_profile', d2: Buffer.from('112233', 'hex'), d2Key: Buffer.alloc(16, 0x22),
  tgt: Buffer.from('445566', 'hex'), a2: Buffer.from('445566', 'hex'), a2Key: Buffer.alloc(16), sKey: Buffer.alloc(0),
})
const save = (scope: QSignSessionScope, value = session()) => saveSession(value, Buffer.alloc(16, 0x44), guid, Buffer.from('aabbcc', 'hex'), 'fixture', scope)
const read = (scope: QSignSessionScope) => JSON.parse(readFileSync(getSessionFilePathForUin(uin, scope), 'utf8'))
const write = (scope: QSignSessionScope, data: object) => writeFileSync(getSessionFilePathForUin(uin, scope), JSON.stringify(data))

beforeEach(() => {
  vi.mocked(getProtocol).mockReturnValue('linux')
  vi.mocked(isDockerEnvironment).mockReturnValue(true)
  account += 1
  uin = String(7000000 + (Date.now() % 100000) + account)
  sessions.push(uin)
})
afterEach(() => {
  for (const value of sessions.splice(0)) {
    for (const scope of [defaultScope, customScope]) { try { deleteSession(value, scope) } catch {} }
  }
})

describe('QSign session namespaces', () => {
  it('keeps the B5.5 default file name, metadata and associated data format', () => {
    save(defaultScope)
    expect(path.basename(getSessionFilePathForUin(uin, defaultScope))).toBe(`qq-session-${uin}-qsign-linux-55173.json`)
    expect(getSessionFilePathForUin(uin, 'qsign-linux-55173')).toBe(getSessionFilePathForUin(uin, defaultScope))
    const data = read(defaultScope)
    expect(Object.keys(data).sort()).toEqual(['enc', 'guid', 'nick', 'savedAt', 'sessionProfile', 'uid', 'uin'])
    expect(data.sessionProfile).toBe(DEFAULT_SESSION_NAMESPACE)
    expect(data.profileFingerprint).toBeUndefined()
    expect(loadSession(uin, defaultScope)).toMatchObject({ uin, uid: 'u_profile', guid: guid.toString('hex') })
    expect(loadSession(uin, 'qsign-linux-55173')).not.toBeNull()
    expect(loadSession(uin, 'linux')).toBeNull()
    expect(persistedToSessionInfo(loadSession(uin, defaultScope)!, defaultScope)).toMatchObject({ uin, d2: session().d2 })
  })

  it('isolates a custom fingerprint in its own file, metadata and associated data', () => {
    save(customScope)
    expect(path.basename(getSessionFilePathForUin(uin, customScope))).toBe(`qq-session-${uin}-${customResolved.sessionNamespace}.json`)
    const data = read(customScope)
    expect(data.sessionProfile).toBe(customResolved.sessionNamespace)
    expect(data.profileFingerprint).toBe(customResolved.profileFingerprint)
    expect(data.runtime).toBe('linux-3.2.40-60000')
    expect(loadSession(uin, customScope)).not.toBeNull()
    expect(loadSession(uin, defaultScope)).toBeNull()
    expect(loadSession(uin, 'linux')).toBeNull()
    expect(listAvailableSessions(customScope).some(item => item.uin === uin)).toBe(true)
    expect(listAvailableSessions(defaultScope).some(item => item.uin === uin)).toBe(false)
  })

  it('rejects tampered namespace, fingerprint, runtime, account or device metadata', () => {
    save(customScope)
    const original = read(customScope)
    const changes = [
      { profileFingerprint: 'f'.repeat(64) },
      { runtime: 'linux-3.2.36-55173' },
      { uin: String(Number(uin) + 1) },
      { guid: '11'.repeat(16) },
      { uid: 'u_other' },
      { sessionProfile: DEFAULT_SESSION_NAMESPACE },
    ]
    for (const change of changes) {
      write(customScope, { ...original, ...change })
      expect(loadSession(uin, customScope)).toBeNull()
    }
    write(customScope, original)
    expect(loadSession(uin, customScope)).not.toBeNull()
  })

  it('never decrypts a default file as a custom namespace and vice versa', () => {
    save(defaultScope)
    const defaultData = read(defaultScope)
    write(customScope, {
      ...defaultData,
      sessionProfile: customResolved.sessionNamespace,
      profileFingerprint: customResolved.profileFingerprint,
      runtime: 'linux-3.2.40-60000',
    })
    expect(loadSession(uin, customScope)).toBeNull()
    save(customScope)
    const { sessionProfile: _profile, profileFingerprint: _fingerprint, runtime: _runtime, ...customRest } = read(customScope)
    write(defaultScope, { ...customRest, sessionProfile: DEFAULT_SESSION_NAMESPACE })
    expect(loadSession(uin, defaultScope)).toBeNull()
  })

  it('requires the matching scope when converting decrypted credentials', () => {
    save(customScope); save(defaultScope)
    expect(() => persistedToSessionInfo(loadSession(uin, customScope)!, defaultScope)).toThrow('Invalid QSign restored session')
    expect(() => persistedToSessionInfo(loadSession(uin, defaultScope)!, customScope)).toThrow('Invalid QSign restored session')
  })

  it('maps identical protocol content with another id to the legacy namespace', () => {
    const copy = resolveProfileDocument({ ...DEFAULT_PROFILE_DOCUMENT, id: 'copy-of-default' })
    expect(copy.sessionNamespace).toBe(DEFAULT_SESSION_NAMESPACE)
    expect(copy.profileFingerprint).toBe(DEFAULT_PROFILE_FINGERPRINT)
  })
})
