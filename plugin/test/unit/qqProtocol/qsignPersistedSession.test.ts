import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '../../../src/qqProtocol/direct-lib/client'
import { QSIGN_SESSION_PROFILE as profile } from '../../../src/qqProtocol/direct-lib/profiles/qsign-linux'
import { deleteSession, getSessionFilePathForUin, listAvailableSessions, loadSession, persistedToSessionInfo, saveSession } from '../../../src/qqProtocol/direct-lib/session'
import { getProtocol, isDockerEnvironment } from '../../../src/support/utils/environment'

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({ loadMachineGuidSync: () => Buffer.alloc(16, 0x11) }))

const guid = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
let account = 10000
let session: SessionInfo
const save = (backend: 'linux' | 'windows' | typeof profile = profile, current = session) => saveSession(current, Buffer.alloc(16, 0x44), guid, Buffer.from('aabbcc', 'hex'), 'fixture', backend)
const raw = (backend: 'linux' | typeof profile = profile) => JSON.parse(readFileSync(getSessionFilePathForUin(session.uin, backend), 'utf8'))
const write = (data: object, backend: 'linux' | typeof profile = profile) => writeFileSync(getSessionFilePathForUin(session.uin, backend), JSON.stringify(data))

beforeEach(() => {
  vi.mocked(getProtocol).mockReturnValue('linux')
  vi.mocked(isDockerEnvironment).mockReturnValue(true)
  session = { uin: String(++account), uid: 'u_fixture', d2: Buffer.from('112233', 'hex'), d2Key: Buffer.alloc(16, 0x22), tgt: Buffer.from('445566', 'hex'), a2: Buffer.from('445566', 'hex'), a2Key: Buffer.alloc(16), sKey: Buffer.alloc(0) }
})

describe('QSign login credential isolation', () => {
  it('saves encrypted credentials separately and round-trips the selected profile', () => {
    save('linux'); save('windows'); save()
    expect(getSessionFilePathForUin(session.uin)).toMatch(new RegExp(`qq-session-${session.uin}\\.json$`))
    expect(getSessionFilePathForUin(session.uin, profile)).toContain(`qq-session-${session.uin}-qsign-linux-55173.json`)
    expect(raw('linux').sessionProfile).toBeUndefined()
    expect(raw()).toMatchObject({ sessionProfile: profile, uin: session.uin, guid: guid.toString('hex') })
    expect(Object.keys(raw()).sort()).toEqual(['enc', 'guid', 'nick', 'savedAt', 'sessionProfile', 'uid', 'uin'])
    expect(persistedToSessionInfo(loadSession(session.uin, profile)!, profile)).toMatchObject({ uin: session.uin, d2: session.d2, d2Key: session.d2Key, tgt: session.tgt })
    expect(loadSession(session.uin)?.sessionProfile).toBeUndefined()
    expect(listAvailableSessions(profile).filter(s => s.uin === session.uin)).toEqual([expect.objectContaining({ sessionProfile: profile, protocol: 'linux' })])
    expect(listAvailableSessions().filter(s => s.uin === session.uin)).toHaveLength(1)
    expect(listAvailableSessions('windows').filter(s => s.uin === session.uin)).toHaveLength(1)
  })

  it('deletes only the explicitly selected backend', () => {
    save('linux'); save()
    deleteSession(session.uin, profile)
    expect(loadSession(session.uin, profile)).toBeNull()
    expect(loadSession(session.uin)).not.toBeNull()
    save()
    deleteSession(session.uin)
    expect(loadSession(session.uin)).toBeNull()
    expect(loadSession(session.uin, profile)).not.toBeNull()
  })

  it('rejects copied or renamed Native credentials even after adding a QSign profile label', () => {
    save('linux')
    write(raw('linux'))
    expect(loadSession(session.uin, profile)).toBeNull()
    write({ ...raw('linux'), sessionProfile: profile })
    expect(loadSession(session.uin, profile)).toBeNull()
    save()
    write(raw(), 'linux')
    expect(loadSession(session.uin)).toBeNull()
    expect(listAvailableSessions().some(s => s.uin === session.uin)).toBe(false)
    const relabeled = raw()
    delete relabeled.sessionProfile
    write(relabeled, 'linux')
    expect(loadSession(session.uin)).toBeNull()
  })

  it.each(['uin', 'uid', 'guid', 'sessionProfile'] as const)('rejects credentials whose authenticated %s metadata was changed', field => {
    save()
    const data = raw()
    data[field] = field === 'uin' ? String(account + 1) : field === 'guid' ? '11'.repeat(16) : field === 'uid' ? 'u_other' : 'linux'
    write(data)
    expect(loadSession(session.uin, profile)).toBeNull()
    if (field !== 'guid' && field !== 'uid') expect(listAvailableSessions(profile).some(s => s.uin === session.uin)).toBe(false)
  })

  it('does not accept a ciphertext transplanted from another account', () => {
    save()
    const enc = raw().enc
    const other = { ...session, uin: String(++account) }
    save(profile, other)
    const file = getSessionFilePathForUin(other.uin, profile)
    const data = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...data, enc }))
    expect(loadSession(other.uin, profile)).toBeNull()
  })

  it('requires the profile when converting decrypted credentials', () => {
    save(); save('linux')
    expect(() => persistedToSessionInfo(loadSession(session.uin, profile)!)).toThrow('Session profile mismatch')
    expect(() => persistedToSessionInfo(loadSession(session.uin)!, profile)).toThrow('Invalid QSign restored session')
  })

  it.each(['0', '0001', '../1', '4294967296', '', '-1'])('rejects invalid QSign account %s without creating a file', uin => {
    expect(() => getSessionFilePathForUin(uin, profile)).toThrow()
    expect(() => save(profile, { ...session, uin })).toThrow()
    expect(loadSession(uin, profile)).toBeNull()
    expect(() => deleteSession(uin, profile)).not.toThrow()
  })

  it('rejects missing or malformed credential material before writing', () => {
    for (const change of [{ d2: Buffer.alloc(0) }, { d2Key: Buffer.alloc(15) }, { tgt: Buffer.alloc(0) }, { uid: '' }]) {
      expect(() => save(profile, { ...session, ...change })).toThrow('Invalid QSign session credentials')
    }
    expect(() => saveSession(session, Buffer.alloc(16), Buffer.alloc(16), Buffer.from('aa', 'hex'), '', profile)).toThrow()
    expect(existsSync(getSessionFilePathForUin(session.uin, profile))).toBe(false)
  })

  it('keeps list behavior metadata-only and rejects corrupted credentials on load', () => {
    save()
    write({ ...raw(), enc: 'invalid' })
    expect(listAvailableSessions(profile).some(s => s.uin === session.uin)).toBe(true)
    expect(loadSession(session.uin, profile)).toBeNull()
  })
})
