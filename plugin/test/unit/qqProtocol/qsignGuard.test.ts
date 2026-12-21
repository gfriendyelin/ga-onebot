import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasInstanceGuard } from '../../../src/qqProtocol/direct-lib/qsign/recovery'

const state = vi.hoisted(() => ({ owner: '42', selfFile: false, ancestor: true, sameFile: true, held: true, link: false }))
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  const stat = (file = true, same = true) => ({ isFile: () => file, isSymbolicLink: () => state.link, nlink: 1, dev: 7, ino: same ? 8 : 9 })
  return { ...fs,
    lstatSync: () => stat(),
    fstatSync: () => stat(state.selfFile),
    statSync: () => stat(true, state.sameFile),
    readFileSync(file: string) {
      if (file.endsWith('/fdinfo/3')) return state.held ? 'lock: 1: FLOCK ADVISORY WRITE 42 00:01:8 0 EOF' : 'flags: 02'
      if (file === '/proc/120/status') return 'PPid: 100\n'
      if (file === '/proc/100/status') return 'PPid: ' + (state.ancestor ? '42' : '1') + '\n'
      if (file === '/proc/1/status') return 'PPid: 0\n'
      throw new Error('Unexpected proc read')
    },
  }
})
beforeEach(() => {
  Object.assign(state, { owner: '42', selfFile: false, ancestor: true, sameFile: true, held: true, link: false })
  const original = process
  vi.stubGlobal('process', new Proxy(original, { get(target, key) {
    if (key === 'platform') return 'linux'
    if (key === 'pid') return 120
    if (key === 'env') return { GA_INSTANCE_LOCK_FD: '3', LLBOT_DATA_DIR: '/data', GA_INSTANCE_LOCK_OWNER_PID: state.owner }
    return Reflect.get(target, key)
  } }))
})
afterEach(() => vi.unstubAllGlobals())

describe('QSign instance lock proof through LLBot workers', () => {
  it('accepts a held inherited descriptor on the current process', () => { state.selfFile = true; expect(hasInstanceGuard()).toBe(true) })
  it('accepts a verified ancestor when fd 3 belongs to worker IPC', () => { expect(hasInstanceGuard()).toBe(true) })
  it('rejects a PID that is not an ancestor', () => { state.ancestor = false; expect(hasInstanceGuard()).toBe(false) })
  it('rejects PID reuse with another file', () => { state.sameFile = false; expect(hasInstanceGuard()).toBe(false) })
  it('rejects an ancestor that no longer holds a lock', () => { state.held = false; expect(hasInstanceGuard()).toBe(false) })
  it('rejects symlink substitution', () => { state.link = true; expect(hasInstanceGuard()).toBe(false) })
  it('rejects an invalid owner environment value', () => { state.owner = '42/../1'; expect(hasInstanceGuard()).toBe(false) })
})
