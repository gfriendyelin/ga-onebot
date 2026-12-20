import { SigningError } from '../signing/types'
import type { RemoteIdentity, SignResult, ConnectionStamp } from '../signing/types'
import { limits } from './config'

export const keyCommands = new Set([
  'trpc.o3.ecdh_access.EcdhAccess.SsoEstablishShareKey',
  'trpc.o3.ecdh_access.EcdhAccess.SsoSecureAccess',
  'trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Establish',
  'trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Access',
])
export const reportCommand = 'trpc.o3.report.Report.SsoReport'
export const establishCommand = 'trpc.o3.ecdh_access.EcdhAccess.SsoEstablishShareKey'

export interface ChannelEvent {
  readonly id: number
  readonly command: string
  readonly body: Buffer
}

export function invalidResponse(): never {
  throw new SigningError('RESPONSE_INVALID', 'Invalid QSign response', 'operator-recovery')
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidResponse()
  return value as Record<string, unknown>
}

export function decodeHex(value: unknown, maximum = limits.bodyBytes): Buffer {
  if (typeof value !== 'string' || value.length > maximum * 2 || value.length % 2 || !/^[0-9a-fA-F]*$/.test(value)) return invalidResponse()
  return Buffer.from(value, 'hex')
}

export function validCommand(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,192}$/.test(value)
}

export function decodeEvents(value: unknown): ChannelEvent[] {
  if (!Array.isArray(value) || value.length > limits.channelPending) return invalidResponse()
  return value.map(item => {
    const event = object(item)
    if (typeof event.id !== 'number' || !Number.isSafeInteger(event.id) || event.id <= 0 || !validCommand(event.cmd)) return invalidResponse()
    return { id: event.id, command: event.cmd, body: decodeHex(event.data) }
  })
}

export function decodeBatch(value: unknown): ChannelEvent[] {
  const response = object(value)
  if (response.ok !== true) return invalidResponse()
  return decodeEvents(response.requests)
}

export function decodeSign(value: unknown): { result: SignResult; events: ChannelEvent[] } {
  const response = object(value)
  const signature = object(response.value)
  const result = { sign: decodeHex(signature.sign), token: decodeHex(signature.token), extra: decodeHex(signature.extra) }
  const events = decodeEvents(response.channel_requests)
  if (!result.sign.length && !result.token.length && !result.extra.length) {
    throw new SigningError('SIGN_FAILED', 'QSign returned an empty signature', 'operator-recovery')
  }
  return { result, events }
}

export function validateIdentity(value: RemoteIdentity): RemoteIdentity {
  if (!/^[0-9a-f]{32}$/.test(value.machineId) || /^0+$/.test(value.machineId) || value.qimei !== '' || !validUin(value.uin)) {
    throw new SigningError('CONFIG_INVALID', 'Invalid QSign device identity', 'new-attempt')
  }
  return Object.freeze({ machineId: value.machineId, uin: value.uin, qimei: '' })
}

export function validUin(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,9})$/.test(value) && Number(value) <= 0xffffffff
}

export function validateStamp(value: ConnectionStamp): ConnectionStamp {
  if (!Number.isSafeInteger(value.connectionEpoch) || value.connectionEpoch <= 0 || !Number.isSafeInteger(value.identityEpoch) || value.identityEpoch <= 0) {
    throw new SigningError('STALE_CONTEXT', 'Invalid QSign connection context', 'new-attempt')
  }
  return Object.freeze({ connectionEpoch: value.connectionEpoch, identityEpoch: value.identityEpoch })
}

export const sameStamp = (a: ConnectionStamp, b: ConnectionStamp) => a.connectionEpoch === b.connectionEpoch && a.identityEpoch === b.identityEpoch
