import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { createGunCode, createTwoWheelPileCode } from '../../../src/core/protocol/message-types'
import {
  TwoWheelCommand,
  twoWheelAllPortStatusCodec,
  twoWheelCardBalanceCodec,
  twoWheelCardStartCodec,
  twoWheelCardBalanceResponseCodec,
  twoWheelLocalStartCodec,
  twoWheelLocalStartResponseCodec,
  twoWheelParametersCodec,
  twoWheelParametersResponseCodec,
  twoWheelParameterControlResponseCodec,
  twoWheelRemoteStartCodec,
  twoWheelRemoteStartResponseCodec,
  twoWheelRemoteStopCodec,
  twoWheelRemoteStopResponseCodec,
  twoWheelSettlementCodec,
  twoWheelSettlementResponseCodec,
  twoWheelPortStatusCodec,
  twoWheelIntervalCodec,
  twoWheelIntervalResponseCodec,
} from '../../../src/core/protocol/two-wheel-messages'
import { TwoWheelRuntime } from '../../../src/main/runtime/two-wheel-runtime'
import type { TwoWheelTransport } from '../../../src/main/network/two-wheel-tcp-client'

class FakeTwoWheelTransport extends EventEmitter implements TwoWheelTransport {
  readonly active: { command: number; data: Buffer }[] = []
  readonly responses: { command: number; data: Buffer; sessionId: Buffer }[] = []
  readonly heartbeatIntervals: number[] = []
  readonly state = 'online' as const

  async start(): Promise<void> { this.emit('online') }
  async stop(): Promise<void> {}
  async sendActive(command: number, data: Buffer): Promise<void> { this.active.push({ command, data: Buffer.from(data) }) }
  async sendResponse(command: number, data: Buffer, sessionId: Buffer): Promise<void> { this.responses.push({ command, data: Buffer.from(data), sessionId: Buffer.from(sessionId) }) }
  setHeartbeatIntervalSeconds(seconds: number): void { this.heartbeatIntervals.push(seconds) }
}

function runtime(transport: FakeTwoWheelTransport, now?: () => number) {
  return new TwoWheelRuntime({
    pileCode: createTwoWheelPileCode('1234567890123456'),
    gunCodes: [createGunCode('01'), createGunCode('02')],
    moduleId: '6543210987654321',
    hardwareVersion: 'V1.0.0',
    softwareId: 'SIM10000',
    softwareVersion: 100,
    simNumber: '13800138000000000000',
    transport,
    now,
    onRealtimeReported: vi.fn(),
  })
}

async function flushRuntime(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('TwoWheelRuntime', () => {
  it('sends local start and settlement frames for independent ports', async () => {
    const transport = new FakeTwoWheelTransport()
    let now = Date.parse('2026-09-17T08:00:00.000Z')
    const instance = runtime(transport, () => now)

    await instance.start()
    try {
      expect(await instance.localStart('01')).toBe(true)
      expect(instance.snapshot().guns[0]).toMatchObject({ portNo: 1, phase: 'charging', startSource: 'local' })
      const localStart = transport.active.find((entry) => entry.command === TwoWheelCommand.LOCAL_START)
      expect(localStart).toBeDefined()
      expect(twoWheelLocalStartCodec.decode(localStart!.data)).toMatchObject({ portNo: 1, status: 1, consumptionType: 4 })

      now += 1_800_000
      expect(await instance.setGear('01', 2)).toBe(true)
      transport.emit('frame', { command: TwoWheelCommand.ALL_PORT_STATUS_REQUEST, sessionId: Buffer.alloc(6), data: Buffer.from([0xfe]) })
      await flushRuntime()
      const shortStatus = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.ALL_PORT_STATUS)
      expect(shortStatus).toBeDefined()
      expect(twoWheelAllPortStatusCodec.decode(shortStatus!.data)).toMatchObject({ overallStatus: 0, chargingPortCount: 1, ports: [] })
      transport.emit('frame', { command: TwoWheelCommand.PORT_STATUS_REQUEST, sessionId: Buffer.alloc(6), data: Buffer.from([1]) })
      await flushRuntime()
      const statusResponse = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.PORT_STATUS)
      expect(statusResponse).toBeDefined()
      expect(twoWheelPortStatusCodec.decode(statusResponse!.data)).toMatchObject({ portNo: 1, chargedEnergy: 100, amount: 0 })

      expect(await instance.localStart('02')).toBe(true)
      expect(instance.snapshot().guns).toHaveLength(2)
      expect(await instance.localStop('01')).toBe(true)
      const settlement = [...transport.active].reverse().find((entry) => entry.command === TwoWheelCommand.SETTLEMENT)
      expect(settlement).toBeDefined()
      expect(twoWheelSettlementCodec.decode(settlement!.data)).toMatchObject({ portNo: 1, stopReason: 1, chargedEnergy: 100, amount: 0 })
    } finally {
      await instance.stop()
    }
  })

  it('keeps automotive-only controls outside the two-wheel runtime', async () => {
    const instance = runtime(new FakeTwoWheelTransport())

    await expect(instance.takeGun('01')).rejects.toThrow('两轮充电桩没有取枪操作')
    await expect(instance.plugIn('01')).rejects.toThrow('两轮充电桩没有插枪操作')
    await expect(instance.beginAuthorization('01', 'vin', 'LDC613P23A1234567')).rejects.toThrow('两轮充电桩不支持 VIN 启动')
  })

  it('handles online-card B6/D1/B7 and releases a remotely stopped port only after BC', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      const card = Buffer.from('01020304', 'hex')
      const cardNo = card.readUInt32LE(0)
      expect(await instance.beginAuthorization('01', 'card', card)).toBe(true)
      expect(twoWheelCardStartCodec.decode(transport.active.find((entry) => entry.command === TwoWheelCommand.CARD_START)!.data)).toMatchObject({ portNo: 1, cardNo, amount: 10 })
      expect(twoWheelCardBalanceCodec.decode(transport.active.find((entry) => entry.command === TwoWheelCommand.CARD_BALANCE)!.data)).toEqual({ controlType: 0, cardNo })

      const startSession = Buffer.from('010203040506', 'hex')
      transport.emit('frame', { command: TwoWheelCommand.CARD_BALANCE_RESPONSE, sessionId: Buffer.alloc(6), data: twoWheelCardBalanceResponseCodec.encode({ controlType: 0, cardNo, balance: 100 }) })
      transport.emit('frame', { command: TwoWheelCommand.REMOTE_START, sessionId: startSession, data: twoWheelRemoteStartCodec.encode({ portNo: 1, orderNo: '2026091700010001', chargeType: 0, consumptionType: 3, durationOrEnergy: 60, cardNo, cardBalance: 100 }) })
      await flushRuntime()
      const startResponse = transport.responses.find((entry) => entry.command === TwoWheelCommand.REMOTE_START_RESPONSE)
      expect(startResponse).toBeDefined()
      expect(startResponse?.sessionId).toEqual(startSession)
      expect(twoWheelRemoteStartResponseCodec.decode(startResponse!.data)).toEqual({ controlType: 0, portNo: 1 })
      expect(instance.snapshot().guns[0]).toMatchObject({ phase: 'charging', startSource: 'card' })

      const stopSession = Buffer.from('0a0b0c0d0e0f', 'hex')
      transport.emit('frame', { command: TwoWheelCommand.REMOTE_STOP, sessionId: stopSession, data: twoWheelRemoteStopCodec.encode({ portNo: 1 }) })
      await flushRuntime()
      const stopResponse = transport.responses.find((entry) => entry.command === TwoWheelCommand.REMOTE_STOP_RESPONSE)
      expect(stopResponse).toBeDefined()
      expect(stopResponse?.sessionId).toEqual(stopSession)
      expect(twoWheelRemoteStopResponseCodec.decode(stopResponse!.data)).toEqual({ controlType: 10, portNo: 1 })
      const settlement = [...transport.active].reverse().find((entry) => entry.command === TwoWheelCommand.SETTLEMENT)
      expect(settlement).toBeDefined()
      const settlementValue = twoWheelSettlementCodec.decode(settlement!.data)
      expect(instance.snapshot().guns[0]).toMatchObject({ phase: 'settlement-pending', orderNo: settlementValue.orderNo })
      expect(instance.listOrders()).toEqual([expect.objectContaining({ orderId: settlementValue.orderNo, status: 'pending' })])

      transport.emit('frame', { command: TwoWheelCommand.SETTLEMENT_RESPONSE, sessionId: Buffer.alloc(6), data: twoWheelSettlementResponseCodec.encode({ result: 0, portNo: 1 }) })
      await flushRuntime()
      expect(instance.snapshot().guns[0]).toMatchObject({ phase: 'idle' })
      expect(instance.listOrders()).toEqual([expect.objectContaining({ orderId: settlementValue.orderNo, status: 'confirmed' })])
    } finally {
      await instance.stop()
    }
  })

  it('accepts B5 and applies C3 parameters without registering an automotive scenario', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      expect(await instance.localStart('01')).toBe(true)
      transport.emit('frame', { command: TwoWheelCommand.LOCAL_START_RESPONSE, sessionId: Buffer.alloc(6), data: twoWheelLocalStartResponseCodec.encode({ result: 0, portNo: 1 }) })
      await flushRuntime()
      const parameters = {
        mode: 1,
        volume: 6,
        localCoinMinutes: 120,
        localCardMinutes: 180,
        cardFee: 20,
        cardRefund: 1,
        gearPower: [500, 1000, 1500, 2000, 2500],
        stageRatio: [100, 90, 80, 70, 60],
        fullStop: 1,
        floatPower: 100,
        floatSeconds: 1800,
        deductionSeconds: 300,
        password: 8888,
        temperatureProtection: 80,
        extendedGearPower: [3000, 3000, 3000],
        extendedStageRatio: [50, 50, 50],
      } as const
      transport.emit('frame', { command: TwoWheelCommand.SET_PARAMETERS, sessionId: Buffer.from('010203040506', 'hex'), data: twoWheelParametersCodec.encode(parameters) })
      await flushRuntime()
      const parameterResponse = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.SET_PARAMETERS_RESPONSE)
      expect(parameterResponse).toBeDefined()
      expect(parameterResponse?.sessionId).toEqual(Buffer.from('010203040506', 'hex'))
      expect(twoWheelParameterControlResponseCodec.decode(twoWheelParameterControlResponseCodec.encode(parameters))).toEqual(parameters)
      expect(instance.snapshot().guns[0]).toMatchObject({ instantaneousPower: 500 })
    } finally {
      await instance.stop()
    }
  })

  it.each([
    [1, 'mode'],
    [2, 'volume'],
    [3, 'localCoinMinutes'],
    [4, 'localCardMinutes'],
    [5, 'cardFee'],
    [6, 'cardRefund'],
    [7, 'gearPower'],
    [8, 'stageRatio'],
    [9, 'fullStop'],
    [10, 'floatPower'],
    [11, 'floatSeconds'],
    [12, 'deductionSeconds'],
    [13, 'temperatureProtection'],
  ] as const)('returns C4 error %i for invalid C3 %s', async (result, field) => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      const valid = {
        mode: 0,
        volume: 4,
        localCoinMinutes: 240,
        localCardMinutes: 240,
        cardFee: 10,
        cardRefund: 0,
        gearPower: [1000, 2000, 3000, 4000, 5000],
        stageRatio: [100, 100, 100, 100, 100],
        fullStop: 1,
        floatPower: 100,
        floatSeconds: 1800,
        deductionSeconds: 300,
        password: 8888,
        temperatureProtection: 0xff,
        extendedGearPower: [1000, 1000, 1000],
        extendedStageRatio: [100, 100, 100],
      } as const
      const body = twoWheelParametersCodec.encode(valid)
      switch (result) {
        case 1: body[0] = 3; break
        case 2: body[1] = 9; break
        case 3: body.writeUInt16LE(1000, 2); break
        case 4: body.writeUInt16LE(1000, 4); break
        case 5: body[6] = 251; break
        case 6: body[7] = 2; break
        case 7: body.writeUInt16LE(1000, 10); break
        case 8: body[18] = 99; break
        case 9: body[23] = 2; break
        case 10: body.writeUInt16LE(9, 24); break
        case 11: body.writeUInt16LE(119, 26); break
        case 12: body.writeUInt16LE(4, 28); break
        case 13: body[32] = 49; break
      }
      transport.emit('frame', { command: TwoWheelCommand.SET_PARAMETERS, sessionId: Buffer.from('010203040506', 'hex'), data: body })
      await flushRuntime()
      const response = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.SET_PARAMETERS_RESPONSE)
      expect(response).toBeDefined()
      expect(twoWheelParametersResponseCodec.decode(response!.data)).toEqual({ result })
      expect(field).toBeTruthy()
    } finally {
      await instance.stop()
    }
  })

  it('applies A6 heartbeat intervals and acknowledges them with A7', async () => {
    const transport = new FakeTwoWheelTransport()
    const instance = runtime(transport)
    await instance.start()
    try {
      const sessionId = Buffer.from('010203040506', 'hex')
      transport.emit('frame', { command: TwoWheelCommand.HEARTBEAT_INTERVAL, sessionId, data: twoWheelIntervalCodec.encode({ intervalSeconds: 37 }) })
      await flushRuntime()
      expect(transport.heartbeatIntervals).toEqual([37])
      const response = [...transport.responses].reverse().find((entry) => entry.command === TwoWheelCommand.HEARTBEAT_INTERVAL_RESPONSE)
      expect(response).toBeDefined()
      expect(response?.sessionId).toEqual(sessionId)
      expect(twoWheelIntervalResponseCodec.decode(response!.data)).toEqual({ result: 0 })
    } finally {
      await instance.stop()
    }
  })
})
