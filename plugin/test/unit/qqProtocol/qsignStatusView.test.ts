import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import QSignStatus from '../../../src/client/QSignStatus'
import type { SigningErrorCode, SigningStatus } from '../../../src/qqProtocol/direct-lib/signing/types'

describe('QSign read-only status view', () => {
  it.each<[SigningErrorCode, string]>([
    ['AUTH_REJECTED', 'QSIGN_API_KEY'], ['DEVICE_IN_USE', '旧容器'],
    ['RECOVERY_RECORD_PRESENT', '恢复记录'], ['LOCAL_STATE_ERROR', 'NAS ACL'],
    ['REMOTE_STATE_UNCERTAIN', '操作结果尚未确认'],
  ])('renders specific recovery guidance for %s', (code, advice) => {
    const status: SigningStatus = {
      provider: 'qsign', phase: 'error', channelPending: 0, recoveryRequired: true, restartRequired: false,
      lastError: { code, message: 'fixture-error', details: { endpoint: '/channel/session', httpStatus: 401 } },
      diagnostics: { apiKeyConfigured: false, deviceKnown: true, leaseHeld: false, directoryPresent: true, lockPresent: false, recoveryRecordPresent: true },
    }
    const html = renderToStaticMarkup(React.createElement(QSignStatus, { status }))
    for (const text of [advice, '本机只读检查', '为空', '/channel/session', 'HTTP 401']) expect(html).toContain(text)
    expect(html).not.toContain('<button')
  })
})
