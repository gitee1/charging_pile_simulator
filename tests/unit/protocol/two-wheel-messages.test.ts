import { describe, expect, it } from 'vitest'

import {
  TwoWheelCommand,
  twoWheelAllPortStatusCodec,
  twoWheelCardStartCodec,
  twoWheelFaultCodec,
  twoWheelLoginCodec,
  twoWheelLocalStartCodec,
  twoWheelSettlementCodec,
  twoWheelPortStatusCodec,
} from '../../../src/core/protocol/two-wheel-messages'
import type { TwoWheelPortStatus } from '../../../src/core/protocol/two-wheel-messages'

describe('two-wheel message codecs', () => {
  it('round-trips the 45-byte A0 login body', () => {
    const message = { mainboardId: '1234567890123456', hardwareVersion: 'SH10HA01', softwareId: 'SIM10000', softwareVersion: 258, moduleId: '6543210987654321', simNumber: '13800138000000000000', signal: 31 }
    const body = twoWheelLoginCodec.encode(message)
    expect(body).toHaveLength(45)
    expect(twoWheelLoginCodec.decode(body)).toEqual(message)
  })

  it('round-trips dynamic port states and only active port telemetry in B1', () => {
    const message = { overallStatus: 0, inputVoltage: 220, temperature: 25, portCount: 2, portStates: [1, 0] as const, chargingPortCount: 1, ports: [{ portNo: 1, remainingMinutes: 30, remainingSeconds: 12, elapsedMinutes: 5, elapsedSeconds: 8, remainingEnergy: 120, chargedEnergy: 30, instantaneousPower: 1000 }] }
    const body = twoWheelAllPortStatusCodec.encode(message)
    expect(body).toHaveLength(21)
    expect(twoWheelAllPortStatusCodec.decode(body)).toEqual(message)
    const shortBody = twoWheelAllPortStatusCodec.encode({ ...message, ports: [] })
    expect(shortBody).toHaveLength(8)
    expect(twoWheelAllPortStatusCodec.decode(shortBody)).toEqual({ ...message, ports: [] })
  })

  it('supports a stopped multi-port report without telemetry', () => {
    const message = { overallStatus: 0, inputVoltage: 220, temperature: 25, portCount: 4, portStates: [0, 0, 3, 4] as const, chargingPortCount: 0, ports: [] }
    const body = twoWheelAllPortStatusCodec.encode(message)
    expect(body).toHaveLength(10)
    expect(twoWheelAllPortStatusCodec.decode(body)).toEqual(message)
  })

  it('round-trips the fixed B3 status body and signed temperature offset in C0', () => {
    const status = { portNo: 1, status: 1, orderNo: '2026091700010001', startTime: '260917120000', remainingMinutes: 45, remainingSeconds: 20, chargeType: 4, elapsedMinutes: 12, elapsedSeconds: 3, consumptionType: 3, remainingEnergy: 500, chargedEnergy: 100, instantaneousPower: 800, gear: 1, amount: 5, cardNo: 1234 } as const satisfies TwoWheelPortStatus
    expect(twoWheelPortStatusCodec.decode(twoWheelPortStatusCodec.encode(status))).toEqual(status)
    const fault = { portNo: 1, faultType: 0xaa, temperature: 80, voltage: 220 }
    expect(twoWheelFaultCodec.decode(twoWheelFaultCodec.encode(fault))).toEqual(fault)
    expect(() => twoWheelLocalStartCodec.encode({ ...status, chargeType: 2, consumptionType: 4, gear: 1 } as unknown as Parameters<typeof twoWheelLocalStartCodec.encode>[0])).toThrow()
  })

  it('uses the documented BCD and binary fields in settlement and card-start', () => {
    const card = { portNo: 2, cardNo: 0x01020304, amount: 10, reserved: 0 }
    expect(twoWheelCardStartCodec.encode(card)).toHaveLength(10)
    expect(twoWheelCardStartCodec.decode(twoWheelCardStartCodec.encode(card))).toEqual(card)
    const settlement = { uploadFlag: 1, portNo: 1, orderNo: '2026091700010001', startTime: '260917120000', endTime: '260917123000', remainingMinutes: 0, remainingSeconds: 0, chargeType: 4, elapsedMinutes: 30, elapsedSeconds: 0, consumptionType: 3, remainingEnergy: 0, chargedEnergy: 15, amount: 2, cardNo: 0x01020304, stopReason: 7, gear: 1, endPower: 0 }
    expect(twoWheelSettlementCodec.decode(twoWheelSettlementCodec.encode(settlement))).toEqual(settlement)
    expect(TwoWheelCommand.SETTLEMENT).toBe(0xbb)
  })
})
