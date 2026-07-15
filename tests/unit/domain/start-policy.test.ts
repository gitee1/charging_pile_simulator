import { describe, expect, it } from 'vitest'

import {
  mapStartupFailureToStopReason,
  remoteStartFailure,
  STARTUP_STOP_REASON,
} from '../../../src/core/domain/start-policy'

describe('start policy mappings', () => {
  it('matches the V1.6 13.1 startup timeout table on PDF physical pages 42-44', () => {
    expect(STARTUP_STOP_REASON).toMatchObject({
      'bms-handshake-timeout': 0x59,
      'bms-identification-timeout': 0x5a,
      'bms-parameters-timeout': 0x5b,
      'bms-ready-timeout': 0x5c,
      'bms-status-timeout': 0x5d,
      'bms-demand-timeout': 0x5e,
      'bms-information-timeout': 0x5f,
    })
  })
  it.each([
    ['unplugged', 0x4b],
    ['device-fault', 0x4a],
    ['module-fault', 0x4f],
    ['emergency-stop', 0x50],
    ['already-charging', 0x65],
    ['bms-not-ready', 0x52],
    ['temperature', 0x53],
    ['battery-reversed', 0x54],
    ['electronic-lock', 0x55],
    ['contactor', 0x56],
    ['insulation', 0x57],
    ['bms-handshake-timeout', 0x59],
    ['bms-identification-timeout', 0x5a],
    ['bms-parameters-timeout', 0x5b],
    ['bms-ready-timeout', 0x5c],
    ['bms-status-timeout', 0x5d],
    ['bms-demand-timeout', 0x5e],
    ['bms-information-timeout', 0x5f],
    ['other', 0x65],
  ] as const)('maps %s to exact transaction stop reason %#', (failure, reason) => {
    expect(mapStartupFailureToStopReason(failure)).toBe(reason)
  })

  it.each([
    ['offline', 0x04, false],
    ['device-fault', 0x03, false],
    ['no-billing-model', 0x03, false],
    ['already-charging', 0x02, false],
    ['unplugged', 0x05, true],
  ] as const)(
    'maps remote %s to 0x33 reason %# and window eligibility',
    (failure, reason, canWaitForPlug) => {
      expect(remoteStartFailure(failure)).toEqual({
        failureReason: reason,
        canWaitForPlug,
        stopReason: mapStartupFailureToStopReason(failure),
      })
    },
  )
})
